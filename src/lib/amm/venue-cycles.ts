// src/lib/amm/venue-cycles.ts
// Cycles across every venue the flash router can trade on a chain: Uniswap V3 fee tiers, Aero CL
// pools (the October 2026 deployment, on Base and Arbitrum), and on Base also legacy Aerodrome
// Slipstream (CL) tick spacings and Aerodrome's classic volatile and stable pools. Each hop picks
// the pool with the largest output at the exact amount it will execute, so the quoted chain is the
// executed chain. Consecutive Uniswap hops run as one exactInput path; every other hop is its own
// router step with a fixed input, set CYCLE_STEP_BUFFER_BPS below the previous hop's quote so a
// small adverse move between quote and inclusion does not revert the route.
import { type Abi, type Address, parseAbi, type PublicClient, zeroAddress } from "viem";

import {
  AERODROME_CL_QUOTER_ABI,
  AERODROME_ROUTER_ABI,
  UNISWAP_V3_QUOTER_V2_ABI,
} from "@/config/abis";

import { type AeroClVenue, type BotQuoteVenues } from "./bot-market-snapshot";
import { aerodromeClStep, aerodromeStep, type SwapStep, v3ExactInputStep } from "./flash-routes";
import { readSearchContracts, type RpcCoverage, type SearchCall } from "./triangular-search";
import { V3_FEE_TIERS } from "./uniswap-v3";

export type CyclePool =
  | { readonly venue: "UNISWAP"; readonly fee: number }
  | { readonly venue: "AERODROME_CL"; readonly tickSpacing: number }
  | { readonly venue: "AERO_CL"; readonly tickSpacing: number; readonly address: Address }
  | { readonly venue: "AERODROME"; readonly stable: boolean };

/**
 * The venues one chain offers the cycle search. Uniswap V3 is required; every other venue is
 * searched only when configured (legacy Aerodrome exists on Base only).
 */
export interface CycleVenues {
  readonly uniswapV3Quoter: Address;
  readonly uniswapV3Router: Address;
  readonly uniswapV3Factory?: Address | undefined;
  /** Legacy Aerodrome classic router and factory (volatile and stable pools). */
  readonly aerodromeRouter?: Address | undefined;
  readonly aerodromeFactory?: Address | undefined;
  readonly aerodromeCl?: BotQuoteVenues["aerodromeCl"];
  readonly aeroCl?: AeroClVenue | undefined;
}

export interface CycleHop {
  readonly from: Address;
  readonly to: Address;
  readonly pool: CyclePool;
  readonly amountIn: bigint;
  readonly amountOut: bigint;
}

export interface CycleSeed<T> {
  readonly tag: T;
  readonly principal: bigint;
  /** Start and end with the borrowed asset; two or three hops. */
  readonly tokens: readonly Address[];
}

export interface VenueCycle<T> {
  readonly tag: T;
  readonly principal: bigint;
  readonly tokens: readonly Address[];
  readonly hops: readonly CycleHop[];
  readonly amountOut: bigint;
}

export const CYCLE_STEP_BUFFER_BPS = 2n;
/** Quote batches in flight at once: the venue search makes several times the old call count. */
const SEARCH_PARALLEL = 8;
export const stepInput = (quoted: bigint) => (quoted * (10_000n - CYCLE_STEP_BUFFER_BPS)) / 10_000n;

const UNISWAP_FEES = V3_FEE_TIERS.map((t) => t.fee);
const lower = (a: Address) => a.toLowerCase();
const pairKey = (a: Address, b: Address) => [lower(a), lower(b)].sort().join("/");
const poolKey = (p: CyclePool) => {
  switch (p.venue) {
    case "UNISWAP":
      return `u${p.fee}`;
    case "AERODROME_CL":
      return `c${p.tickSpacing}`;
    case "AERO_CL":
      return `a${p.tickSpacing}`;
    case "AERODROME":
      return p.stable ? "s" : "v";
  }
};

export function poolLabel(pool: CyclePool): string {
  switch (pool.venue) {
    case "UNISWAP":
      return `Uniswap V3 ${pool.fee / 10_000}%`;
    case "AERODROME_CL":
      return `Aerodrome CL ts${pool.tickSpacing}`;
    case "AERO_CL":
      return `Aero CL ts${pool.tickSpacing}`;
    case "AERODROME":
      return pool.stable ? "Aerodrome stable" : "Aerodrome volatile";
  }
}

/** True when a hop from `prev` to `next` continues one Uniswap exactInput path (no new step). */
const continuesPath = (prev: CyclePool | undefined, next: CyclePool) =>
  prev?.venue === "UNISWAP" && next.venue === "UNISWAP";

// ── Pool discovery ────────────────────────────────────────────────────────────────────────────
const uniFactoryAbi = parseAbi(["function getPool(address,address,uint24) view returns (address)"]);
const clFactoryAbi = parseAbi(["function getPool(address,address,int24) view returns (address)"]);
const clQuoterFactoryAbi = parseAbi(["function factory() view returns (address)"]);
const classicFactoryAbi = parseAbi([
  "function getPool(address,address,bool) view returns (address)",
]);
export const AERO_METAQUOTER_ABI = parseAbi([
  "function quoteExactInputSingleV3(address pool, address tokenIn, uint256 amountIn, uint160 sqrtPriceLimitX96) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed)",
]);

const POOL_CACHE_MS = 10 * 60_000;
const poolCache = new Map<string, { at: number; pools: CyclePool[] }>();

/** Test hook: forget discovered pools. */
export function clearPoolCache() {
  poolCache.clear();
}

/**
 * Every pool that exists for each token pair, per venue. Pools are cached for ten minutes. A pair
 * whose discovery calls fail is not cached; its Uniswap and Aerodrome pools are then quoted blind,
 * and of its Aero pools (which are quoted by address) only those discovery found are kept.
 */
export async function discoverPools(
  client: Pick<PublicClient, "multicall">,
  venues: CycleVenues,
  pairs: ReadonlyArray<readonly [Address, Address]>,
  rpc: RpcCoverage,
  now = Date.now()
): Promise<Map<string, CyclePool[]>> {
  const out = new Map<string, CyclePool[]>();
  const cl = venues.aerodromeCl;
  const spacings = cl?.tickSpacings ?? [];
  const aero = venues.aeroCl;
  const classic = !!venues.aerodromeRouter && !!venues.aerodromeFactory;
  const blind = (): CyclePool[] => [
    ...UNISWAP_FEES.map((fee) => ({ venue: "UNISWAP" as const, fee })),
    ...spacings.map((tickSpacing) => ({ venue: "AERODROME_CL" as const, tickSpacing })),
    ...(classic
      ? [
          { venue: "AERODROME" as const, stable: false },
          { venue: "AERODROME" as const, stable: true },
        ]
      : []),
  ];
  const todo: Array<readonly [Address, Address]> = [];
  for (const [a, b] of pairs) {
    const key = pairKey(a, b);
    if (out.has(key)) continue;
    const hit = poolCache.get(key);
    if (hit && now - hit.at < POOL_CACHE_MS) out.set(key, hit.pools);
    else if (!todo.some(([x, y]) => pairKey(x, y) === key)) todo.push([a, b]);
  }
  if (!todo.length) return out;

  let clFactory = cl?.factory;
  if (cl && !clFactory) {
    const [r] = await readSearchContracts(
      client,
      [{ address: cl.quoter, abi: clQuoterFactoryAbi, functionName: "factory", args: [] }],
      rpc
    );
    clFactory = r?.status === "success" ? (r.result as Address) : undefined;
  }
  // Per pair: each candidate pool with the index of the call that checks it (null: quote blind),
  // then each Aero tick spacing with its getPool call.
  const calls: SearchCall[] = [];
  const ask = (call: SearchCall) => calls.push(call) - 1;
  const plans = todo.map(([a, b]) => ({
    known: blind().map((pool) => {
      if (pool.venue === "UNISWAP" && venues.uniswapV3Factory)
        return {
          pool,
          call: ask({
            address: venues.uniswapV3Factory,
            abi: uniFactoryAbi,
            functionName: "getPool",
            args: [a, b, pool.fee],
          }),
        };
      if (pool.venue === "AERODROME_CL" && clFactory)
        return {
          pool,
          call: ask({
            address: clFactory,
            abi: clFactoryAbi,
            functionName: "getPool",
            args: [a, b, pool.tickSpacing],
          }),
        };
      if (pool.venue === "AERODROME" && venues.aerodromeFactory)
        return {
          pool,
          call: ask({
            address: venues.aerodromeFactory,
            abi: classicFactoryAbi,
            functionName: "getPool",
            args: [a, b, pool.stable],
          }),
        };
      return { pool, call: null };
    }),
    aero: (aero?.tickSpacings ?? []).map((tickSpacing) => ({
      tickSpacing,
      call: ask({
        address: aero!.factory,
        abi: clFactoryAbi,
        functionName: "getPool",
        args: [a, b, tickSpacing],
      }),
    })),
  }));
  const results = calls.length
    ? await readSearchContracts(client, calls, rpc, SEARCH_PARALLEL)
    : [];
  const existing = (call: number): Address | null | "failed" => {
    const r = results[call];
    if (r?.status !== "success") return "failed";
    return typeof r.result === "string" && lower(r.result as Address) !== zeroAddress
      ? (r.result as Address)
      : null;
  };
  todo.forEach(([a, b], pair) => {
    const plan = plans[pair]!;
    let failed = false;
    const known: CyclePool[] = [];
    for (const { pool, call } of plan.known) {
      if (call === null) {
        known.push(pool);
        continue;
      }
      const found = existing(call);
      if (found === "failed") failed = true;
      else if (found) known.push(pool);
    }
    const aeroPools: CyclePool[] = [];
    for (const { tickSpacing, call } of plan.aero) {
      const found = existing(call);
      if (found === "failed") failed = true;
      else if (found) aeroPools.push({ venue: "AERO_CL", tickSpacing, address: found });
    }
    const pools = [...(failed ? blind() : known), ...aeroPools];
    const key = pairKey(a, b);
    if (!failed) poolCache.set(key, { at: now, pools });
    out.set(key, pools);
  });
  return out;
}

// ── Quoting ───────────────────────────────────────────────────────────────────────────────────
function quoteCall(
  venues: CycleVenues,
  pool: CyclePool,
  from: Address,
  to: Address,
  amountIn: bigint
): SearchCall | null {
  if (pool.venue === "UNISWAP")
    return {
      address: venues.uniswapV3Quoter,
      abi: UNISWAP_V3_QUOTER_V2_ABI as Abi,
      functionName: "quoteExactInputSingle",
      args: [{ tokenIn: from, tokenOut: to, amountIn, fee: pool.fee, sqrtPriceLimitX96: 0n }],
    };
  if (pool.venue === "AERODROME_CL")
    return venues.aerodromeCl
      ? {
          address: venues.aerodromeCl.quoter,
          abi: AERODROME_CL_QUOTER_ABI as Abi,
          functionName: "quoteExactInputSingle",
          args: [
            {
              tokenIn: from,
              tokenOut: to,
              amountIn,
              tickSpacing: pool.tickSpacing,
              sqrtPriceLimitX96: 0n,
            },
          ],
        }
      : null;
  if (pool.venue === "AERO_CL")
    return venues.aeroCl
      ? {
          address: venues.aeroCl.quoter,
          abi: AERO_METAQUOTER_ABI,
          functionName: "quoteExactInputSingleV3",
          args: [pool.address, from, amountIn, 0n],
        }
      : null;
  if (!venues.aerodromeRouter || !venues.aerodromeFactory) return null;
  return {
    address: venues.aerodromeRouter,
    abi: AERODROME_ROUTER_ABI as Abi,
    functionName: "getAmountsOut",
    args: [amountIn, [{ from, to, stable: pool.stable, factory: venues.aerodromeFactory }]],
  };
}

function quotedOut(pool: CyclePool, r: { status: string; result?: unknown } | undefined) {
  if (r?.status !== "success" || !Array.isArray(r.result)) return null;
  const values = r.result as readonly unknown[];
  const out = pool.venue === "AERODROME" ? values.at(-1) : values[0];
  return typeof out === "bigint" && out > 0n ? out : null;
}

interface State<T> {
  readonly seed: CycleSeed<T>;
  readonly hops: CycleHop[];
  readonly used: Set<string>;
}

/**
 * Quotes every seed's cycle at one block (pass a block-pinned client). Every pool is quoted at the
 * amount it would actually receive, and identical requests are shared across seeds. A pool is
 * never used twice in one cycle.
 *
 * The search is exact and quotes each pool once per seed and hop. Outputs rise with inputs, and
 * the input a pool receives depends only on the previous hop's output and whether that hop ended
 * on Uniswap (a Uniswap hop feeding another passes its full output; any other boundary keeps
 * CYCLE_STEP_BUFFER_BPS). So for each pool of the next hop it quotes only from the previous state
 * that gives that pool the largest input, skipping a state that already used the pool. Cycles are
 * two-hop round trips or three-hop cycles over three different pairs; other shapes are skipped.
 */
export async function quoteVenueCycles<T>(
  client: Pick<PublicClient, "multicall">,
  venues: CycleVenues,
  seeds: ReadonlyArray<CycleSeed<T>>,
  rpc: RpcCoverage
): Promise<{ cycles: Array<VenueCycle<T>>; quoteCalls: number; poolsByPair: number }> {
  const valid = seeds.filter((s) => {
    if (s.principal <= 0n || lower(s.tokens[0]!) !== lower(s.tokens.at(-1)!)) return false;
    if (s.tokens.length === 3) return lower(s.tokens[0]!) !== lower(s.tokens[1]!);
    if (s.tokens.length !== 4) return false;
    const pairs = [0, 1, 2].map((i) => pairKey(s.tokens[i]!, s.tokens[i + 1]!));
    return new Set(pairs).size === 3 && pairs.every((k) => k.split("/")[0] !== k.split("/")[1]);
  });
  const pairs: Array<readonly [Address, Address]> = [];
  for (const seed of valid)
    for (let i = 0; i + 1 < seed.tokens.length; i++)
      pairs.push([seed.tokens[i]!, seed.tokens[i + 1]!]);
  const pools = await discoverPools(client, venues, pairs, rpc);
  const poolsFor = (a: Address, b: Address) => pools.get(pairKey(a, b)) ?? [];

  // Per seed, the states after the last quoted hop: at most one per pool that hop can end on.
  let frontier = valid.map((seed) => ({ seed, states: [] as Array<State<T>> }));
  let quoteCalls = 0;
  const maxHops = Math.max(0, ...valid.map((s) => s.tokens.length - 1));
  for (let leg = 0; leg < maxHops; leg++) {
    const indices = new Map<string, number>();
    const calls: SearchCall[] = [];
    const planned = frontier.map(({ seed, states }) => {
      if (leg >= seed.tokens.length - 1) return [];
      const from = seed.tokens[leg]!,
        to = seed.tokens[leg + 1]!;
      const pair = pairKey(from, to);
      return poolsFor(from, to).flatMap((pool) => {
        const id = `${pair}:${poolKey(pool)}`;
        // The parent giving this pool the largest input (the principal on the first hop).
        let parent: State<T> | null = null;
        let amountIn = leg === 0 ? seed.principal : 0n;
        if (leg > 0)
          for (const state of states) {
            if (state.used.has(id)) continue;
            const last = state.hops.at(-1)!;
            const input = continuesPath(last.pool, pool)
              ? last.amountOut
              : stepInput(last.amountOut);
            if (input > amountIn) {
              amountIn = input;
              parent = state;
            }
          }
        if (amountIn <= 0n) return [];
        const call = quoteCall(venues, pool, from, to, amountIn);
        if (!call) return [];
        const key = `${lower(from)}/${lower(to)}/${poolKey(pool)}/${amountIn}`;
        if (!indices.has(key)) {
          indices.set(key, calls.length);
          calls.push(call);
        }
        return [{ pool, amountIn, parent, from, to, id, index: indices.get(key)! }];
      });
    });
    quoteCalls += calls.length;
    const results = calls.length
      ? await readSearchContracts(client, calls, rpc, SEARCH_PARALLEL)
      : [];
    frontier = frontier.map(({ seed, states }, i) => {
      if (leg >= seed.tokens.length - 1) return { seed, states };
      const next: Array<State<T>> = [];
      for (const o of planned[i]!) {
        const out = quotedOut(o.pool, results[o.index]);
        if (out === null) continue;
        next.push({
          seed,
          hops: [
            ...(o.parent?.hops ?? []),
            { from: o.from, to: o.to, pool: o.pool, amountIn: o.amountIn, amountOut: out },
          ],
          used: new Set([...(o.parent?.used ?? []), o.id]),
        });
      }
      return { seed, states: next };
    });
  }
  const cycles: Array<VenueCycle<T>> = [];
  for (const { seed, states } of frontier) {
    let best: State<T> | null = null;
    for (const state of states) {
      if (state.hops.length !== seed.tokens.length - 1) continue;
      if (!best || state.hops.at(-1)!.amountOut > best.hops.at(-1)!.amountOut) best = state;
    }
    if (best)
      cycles.push({
        tag: seed.tag,
        principal: seed.principal,
        tokens: seed.tokens,
        hops: best.hops,
        amountOut: best.hops.at(-1)!.amountOut,
      });
  }
  return { cycles, quoteCalls, poolsByPair: pools.size };
}

// ── Execution ─────────────────────────────────────────────────────────────────────────────────
/**
 * Router steps for a quoted cycle, every step paying `self` (the flash router). Consecutive
 * Uniswap hops are one exactInput path. Each intermediate step's minimum is exactly the input the
 * next step spends; the last step's minimum is `minimumOutput`.
 */
export function venueCycleSteps(
  venues: CycleVenues,
  hops: readonly CycleHop[],
  minimumOutput: bigint,
  self: Address,
  deadline: bigint
): SwapStep[] {
  if (!hops.length) throw new Error("Empty cycle");
  const groups: CycleHop[][] = [];
  for (const hop of hops) {
    const last = groups.at(-1);
    if (last && continuesPath(last.at(-1)!.pool, hop.pool)) last.push(hop);
    else groups.push([hop]);
  }
  return groups.map((group, g) => {
    const first = group[0]!;
    const nextGroup = groups[g + 1];
    const minimumOut = nextGroup ? nextGroup[0]!.amountIn : minimumOutput;
    const pool = first.pool;
    if (pool.venue === "UNISWAP")
      return v3ExactInputStep(
        venues.uniswapV3Router,
        [first.from, ...group.map((h) => h.to)],
        group.map((h) => (h.pool as { fee: number }).fee),
        first.amountIn,
        minimumOut,
        self
      );
    if (pool.venue === "AERODROME_CL") {
      if (!venues.aerodromeCl) throw new Error("Aerodrome CL leg needs the CL router");
      return aerodromeClStep(
        venues.aerodromeCl.router,
        first.from,
        first.to,
        pool.tickSpacing,
        first.amountIn,
        minimumOut,
        self,
        deadline
      );
    }
    if (pool.venue === "AERO_CL") {
      if (!venues.aeroCl) throw new Error("Aero CL leg needs the Aero router");
      // The router finds the pool by tokens and tick spacing: the same pool the factory reported.
      return aerodromeClStep(
        venues.aeroCl.router,
        first.from,
        first.to,
        pool.tickSpacing,
        first.amountIn,
        minimumOut,
        self,
        deadline
      );
    }
    const { aerodromeRouter, aerodromeFactory } = venues;
    if (!aerodromeRouter || !aerodromeFactory)
      throw new Error("Aerodrome leg needs the Aerodrome router and factory");
    return aerodromeStep(
      { aerodromeRouter, aerodromeFactory },
      first.from,
      first.to,
      first.amountIn,
      minimumOut,
      self,
      deadline,
      pool.stable
    );
  });
}
