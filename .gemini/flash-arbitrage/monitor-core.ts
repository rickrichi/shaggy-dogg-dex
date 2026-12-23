import {
  type Abi,
  type Address,
  decodeAbiParameters,
  encodeFunctionData,
  type Hex,
  parseAbi,
  type PublicClient,
  toEventSelector,
  zeroAddress,
} from "viem";

import {
  discoverProfitPoolOptions,
  profitPairKey,
  type ProfitPool,
} from "../../scripts/lib/profit-venues";
import { type ProfitCycle, type ProfitHop, profitQuoteCall } from "../../scripts/lib/profit-venues";
import { BASE_V2_VENUES, BASE_V3_VENUES, UNISWAP_V2 } from "../../src/config/contracts";
import {
  readSearchContracts,
  type RpcCoverage,
  type SearchCall,
} from "../../src/lib/amm/triangular-search";

import type { CycleSeed, CycleVenues } from "../../src/lib/amm/venue-cycles";

export interface MonitorRoute {
  id: string;
  asset: "USDC" | "WETH";
  tokens: Address[];
  pairs: string[];
}

/** Read only RPC settings; never load signer keys or mutate the owner's files. */
export function parseRpcSettings(
  contents: string
): Partial<Record<"BASE_RPC_HTTP" | "PRIVATE_BASE_RPC_HTTP" | "BASE_RPC_WS", string>> {
  const result: Partial<Record<"BASE_RPC_HTTP" | "PRIVATE_BASE_RPC_HTTP" | "BASE_RPC_WS", string>> =
    {};
  for (const line of contents.split(/\r?\n/)) {
    const match = line.match(
      /^\s*(?:export\s+)?(BASE_RPC_HTTP|PRIVATE_BASE_RPC_HTTP|BASE_RPC_WS)\s*=\s*(.*?)\s*$/
    );
    if (!match) continue;
    let value = match[2]!;
    if (value.startsWith('"') || value.startsWith("'")) {
      const quote = value[0]!;
      const end = value.indexOf(quote, 1);
      if (end < 0) continue;
      value = value.slice(1, end);
    } else value = value.replace(/\s+#.*$/, "");
    try {
      const url = new URL(value);
      const key = match[1] as keyof typeof result;
      if (
        key === "BASE_RPC_WS"
          ? ["ws:", "wss:"].includes(url.protocol)
          : ["http:", "https:"].includes(url.protocol)
      )
        result[key] = value;
    } catch {
      /* Ignore empty values and unresolved placeholders. */
    }
  }
  return result;
}
export interface Market {
  id: string;
  address: Address;
  pair: string;
  token0: Address;
  token1: Address;
  decimals0: number;
  decimals1: number;
  pool: ProfitPool;
}
export interface Spot {
  rate01: number | null;
  block: bigint;
  logIndex: number;
}
export interface MarketLog {
  address: Address;
  topics: Hex[];
  data: Hex;
  blockNumber: bigint;
  blockHash: Hex;
  logIndex: number;
  transactionHash?: Hex;
  removed?: boolean;
}
export const TOPICS = {
  swapV2: toEventSelector("Swap(address,uint256,uint256,uint256,uint256,address)"),
  swapV3: toEventSelector("Swap(address,address,int256,int256,uint160,uint128,int24)"),
  syncV2: toEventSelector("Sync(uint112,uint112)"),
  syncAero: toEventSelector("Sync(uint256,uint256)"),
  mintV3: toEventSelector("Mint(address,address,int24,int24,uint128,uint256,uint256)"),
  burnV3: toEventSelector("Burn(address,int24,int24,uint128,uint256,uint256)"),
  initializeV3: toEventSelector("Initialize(uint160,int24)"),
  psmSwap: toEventSelector("Swap(address,address,address,address,uint256,uint256,uint256)"),
};
const v3Factory = parseAbi(["function getPool(address,address,uint24) view returns (address)"]);
const clFactory = parseAbi(["function getPool(address,address,int24) view returns (address)"]);
const classicFactory = parseAbi(["function getPool(address,address,bool) view returns (address)"]);
const v2Factory = parseAbi(["function getPair(address,address) view returns (address)"]);
const identityAbi = parseAbi([
  "function token0() view returns(address)",
  "function token1() view returns(address)",
]);
const stateAbi = parseAbi([
  "function slot0() view returns(uint160)",
  "function getReserves() view returns(uint256,uint256)",
  "function previewSwapExactIn(address,address,uint256) view returns(uint256)",
  "function pocket() view returns(address)",
  "function balanceOf(address) view returns(uint256)",
]);
type Reader = Pick<PublicClient, "multicall">;

function locator(
  venues: CycleVenues,
  pool: ProfitPool,
  pair: readonly [Address, Address]
): SearchCall | Address {
  if (pool.kind === "PSM") return pool.address;
  if (pool.kind === "EXTRA") {
    const name = pool.route.venue;
    if (pool.route.fee === undefined) {
      const deployment =
        name === "Uniswap V2"
          ? UNISWAP_V2[8453]!
          : BASE_V2_VENUES[name as keyof typeof BASE_V2_VENUES];
      if (!deployment) throw new Error(`Unknown V2 venue ${name}`);
      return { address: deployment.factory, abi: v2Factory, functionName: "getPair", args: pair };
    }
    const deployment = BASE_V3_VENUES[name as keyof typeof BASE_V3_VENUES];
    if (!deployment) throw new Error(`Unknown V3 venue ${name}`);
    return {
      address: deployment.factory,
      abi: v3Factory,
      functionName: "getPool",
      args: [...pair, pool.route.fee],
    };
  }
  const p = pool.pool;
  if (p.venue === "AERO_CL") return p.address;
  if (p.venue === "UNISWAP") {
    if (!venues.uniswapV3Factory) throw new Error("Uniswap factory is required for monitoring");
    return {
      address: venues.uniswapV3Factory,
      abi: v3Factory,
      functionName: "getPool",
      args: [...pair, p.fee],
    };
  }
  if (p.venue === "AERODROME_CL") {
    if (!venues.aerodromeCl?.factory)
      throw new Error("Slipstream factory is required for monitoring");
    return {
      address: venues.aerodromeCl.factory,
      abi: clFactory,
      functionName: "getPool",
      args: [...pair, p.tickSpacing],
    };
  }
  return {
    address: venues.aerodromeFactory!,
    abi: classicFactory,
    functionName: "getPool",
    args: [...pair, p.stable],
  };
}

export async function discoverMonitorMarkets(
  client: Reader,
  venues: CycleVenues,
  pairs: Array<readonly [Address, Address]>,
  decimals: ReadonlyMap<string, number>,
  rpc: RpcCoverage
) {
  const options = await discoverProfitPoolOptions(client, venues, pairs, rpc, true);
  const calls: SearchCall[] = [];
  const plans: Array<{ pair: string; pool: ProfitPool; address?: Address; index?: number }> = [];
  for (const [key, pools] of options) {
    const pair = key.split("/") as [Address, Address];
    for (const pool of pools) {
      const where = locator(venues, pool, pair);
      if (typeof where === "string") plans.push({ pair: key, pool, address: where });
      else {
        plans.push({ pair: key, pool, index: calls.length });
        calls.push(where);
      }
    }
  }
  const addresses = await readSearchContracts(client, calls, rpc, 4);
  const located = plans.flatMap((p) => {
    const r = p.index === undefined ? undefined : addresses[p.index];
    const address =
      p.address ??
      (r?.status === "success" && typeof r.result === "string" ? (r.result as Address) : undefined);
    return address && address.toLowerCase() !== zeroAddress ? [{ ...p, address }] : [];
  });
  const tokenCalls: SearchCall[] = [];
  const indexed = located.map((p) => {
    if (p.pool.kind === "PSM") return { ...p, index0: -1 };
    const index0 = tokenCalls.length;
    for (const functionName of ["token0", "token1"])
      tokenCalls.push({ address: p.address, abi: identityAbi, functionName, args: [] });
    return { ...p, index0 };
  });
  const identities = await readSearchContracts(client, tokenCalls, rpc, 4);
  const markets: Market[] = [];
  const seen = new Set<string>();
  for (const p of indexed) {
    const pair = p.pair.split("/") as [Address, Address];
    const token0 = p.index0 < 0 ? pair[0] : (identities[p.index0]?.result as Address | undefined);
    const token1 =
      p.index0 < 0 ? pair[1] : (identities[p.index0 + 1]?.result as Address | undefined);
    if (!token0 || !token1 || profitPairKey(token0, token1) !== p.pair) continue;
    const id = `${p.address.toLowerCase()}:${p.pair}`;
    if (seen.has(id)) continue;
    seen.add(id);
    markets.push({
      id,
      address: p.address,
      pair: p.pair,
      token0,
      token1,
      decimals0: decimals.get(token0.toLowerCase()) ?? 18,
      decimals1: decimals.get(token1.toLowerCase()) ?? 18,
      pool: p.pool,
    });
  }
  // Only verified pool addresses may enter the hot quote path.
  const verified = new Map<string, ProfitPool[]>();
  for (const market of markets) {
    if (!verified.has(market.pair)) verified.set(market.pair, []);
    verified.get(market.pair)!.push(market.pool);
  }
  return { markets, options: verified };
}

function reserveRate(market: Market, r0: bigint, r1: bigint): number | null {
  if (r0 <= 0n || r1 <= 0n) return 0;
  if (
    market.pool.kind === "CORE" &&
    market.pool.pool.venue === "AERODROME" &&
    market.pool.pool.stable
  ) {
    const x = Number(r0) / 10 ** market.decimals0;
    const y = Number(r1) / 10 ** market.decimals1;
    const derivative = (y * (3 * x * x + y * y)) / (x * (x * x + 3 * y * y));
    return derivative * 10 ** (market.decimals1 - market.decimals0);
  }
  return Number(r1) / Number(r0);
}
export function isConcentrated(market: Market) {
  return market.pool.kind === "EXTRA"
    ? market.pool.route.fee !== undefined
    : market.pool.kind === "CORE" && market.pool.pool.venue !== "AERODROME";
}
export async function readSpotStates(
  client: Reader,
  markets: readonly Market[],
  block: bigint,
  rpc: RpcCoverage
) {
  const calls = markets.map(
    (market): SearchCall =>
      market.pool.kind === "PSM"
        ? {
            address: market.address,
            abi: stateAbi,
            functionName: "previewSwapExactIn",
            args: [market.token0, market.token1, 10n ** 21n],
          }
        : {
            address: market.address,
            abi: stateAbi,
            functionName: isConcentrated(market) ? "slot0" : "getReserves",
            args: [],
          }
  );
  const results = await readSearchContracts(client, calls, rpc, 4);
  const states = new Map<string, Spot>();
  results.forEach((r, i) => {
    const market = markets[i]!;
    let rate01: number | null = null;
    if (r.status === "success") {
      if (market.pool.kind === "PSM" && typeof r.result === "bigint")
        rate01 = Number(r.result) / 1e21;
      else if (isConcentrated(market) && typeof r.result === "bigint")
        rate01 = (Number(r.result) / 2 ** 96) ** 2;
      else if (Array.isArray(r.result))
        rate01 = reserveRate(market, r.result[0] as bigint, r.result[1] as bigint);
    }
    states.set(market.id, {
      rate01: rate01 !== null && Number.isFinite(rate01) && rate01 >= 0 ? rate01 : null,
      block,
      logIndex: Number.MAX_SAFE_INTEGER,
    });
  });
  return states;
}

export function applyMarketLog(
  market: Market,
  previous: Spot | undefined,
  log: MarketLog
): { state: Spot; changed: boolean; swap: boolean } {
  const original = previous ?? { rate01: null, block: 0n, logIndex: -1 };
  if (
    log.removed ||
    log.blockNumber < original.block ||
    (log.blockNumber === original.block && log.logIndex <= original.logIndex)
  )
    return { state: original, changed: false, swap: false };
  const topic = log.topics[0];
  let rate01 = original.rate01;
  const swap = topic === TOPICS.swapV2 || topic === TOPICS.swapV3 || topic === TOPICS.psmSwap;
  if (topic === TOPICS.swapV3) {
    const [, , sqrt] = decodeAbiParameters(
      [
        { type: "int256" },
        { type: "int256" },
        { type: "uint160" },
        { type: "uint128" },
        { type: "int24" },
      ],
      log.data
    );
    rate01 = (Number(sqrt) / 2 ** 96) ** 2;
  } else if (topic === TOPICS.initializeV3) {
    const [sqrt] = decodeAbiParameters([{ type: "uint160" }, { type: "int24" }], log.data);
    rate01 = (Number(sqrt) / 2 ** 96) ** 2;
  } else if (topic === TOPICS.syncV2 || topic === TOPICS.syncAero) {
    const [r0, r1] = decodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], log.data);
    rate01 = reserveRate(market, r0, r1);
  } else if (topic === TOPICS.psmSwap) rate01 = null; // Refresh the rate provider before screening.
  const changed =
    swap ||
    topic === TOPICS.syncV2 ||
    topic === TOPICS.syncAero ||
    topic === TOPICS.mintV3 ||
    topic === TOPICS.burnV3 ||
    topic === TOPICS.initializeV3;
  return { state: { rate01, block: log.blockNumber, logIndex: log.logIndex }, changed, swap };
}

/** Fee-free marginal rates are an optimistic screen; full size-dependent quotes decide. */
export function optimisticCycleRatio(
  route: MonitorRoute,
  byPair: ReadonlyMap<string, readonly Market[]>,
  states: ReadonlyMap<string, Spot>
) {
  let product = 1;
  for (let i = 0; i < route.tokens.length - 1; i++) {
    const from = route.tokens[i]!,
      to = route.tokens[i + 1]!;
    const markets = byPair.get(profitPairKey(from, to));
    if (!markets?.length) return null;
    let best = 0;
    for (const market of markets) {
      const rate = states.get(market.id)?.rate01;
      if (rate === undefined || rate === null) return Infinity; // Unknown state cannot justify filtering out a route.
      if (rate === 0) continue; // An uninitialized/empty pool cannot trade before its next state event.
      best = Math.max(best, from.toLowerCase() === market.token0.toLowerCase() ? rate : 1 / rate);
    }
    product *= best;
  }
  return product;
}

export interface DirtyRoute {
  id: string;
  firstSeen: number;
  latestSeen: number;
  block: bigint;
  hash: Hex;
  epoch: number;
  updates: number;
}

/** Full cached-pool search with bounded parallel quote batches and no factory reads. */
export async function quoteCachedCycles<T>(
  client: Reader,
  venues: CycleVenues,
  seeds: ReadonlyArray<CycleSeed<T>>,
  rpc: RpcCoverage,
  pools: ReadonlyMap<string, readonly ProfitPool[]>
) {
  interface State {
    hops: ProfitHop[];
    used: Set<string>;
  }
  let frontier = seeds.map((seed) => ({ seed, states: [] as State[] }));
  let quoteCalls = 0;
  const poolId = (pool: ProfitPool) =>
    pool.kind === "PSM"
      ? pool.address.toLowerCase()
      : pool.kind === "CORE"
        ? JSON.stringify(pool.pool)
        : `${pool.route.router.toLowerCase()}:${pool.route.fee ?? "v2"}`;
  for (let leg = 0; leg < 3; leg++) {
    const calls: SearchCall[] = [];
    const shared = new Map<string, number>();
    const plans = frontier.map(({ seed, states }) => {
      if (leg >= seed.tokens.length - 1) return [];
      const from = seed.tokens[leg]!,
        to = seed.tokens[leg + 1]!;
      return (pools.get(profitPairKey(from, to)) || []).flatMap((pool) => {
        const id = `${profitPairKey(from, to)}:${poolId(pool)}`;
        let input = leg === 0 ? seed.principal : 0n;
        let parent: State | undefined;
        for (const state of states)
          if (!state.used.has(id) && state.hops.at(-1)!.amountOut > input) {
            input = state.hops.at(-1)!.amountOut;
            parent = state;
          }
        if (input <= 0n) return [];
        const key = `${from.toLowerCase()}/${to.toLowerCase()}/${poolId(pool)}/${input}`;
        if (!shared.has(key)) {
          shared.set(key, calls.length);
          calls.push(profitQuoteCall(venues, pool, from, to, input));
        }
        return [{ pool, id, input, parent, from, to, index: shared.get(key)! }];
      });
    });
    quoteCalls += calls.length;
    const results = await readSearchContracts(client, calls, rpc, 8);
    frontier = frontier.map(({ seed, states }, i) => {
      if (leg >= seed.tokens.length - 1) return { seed, states };
      const next: State[] = [];
      for (const plan of plans[i]!) {
        const r = results[plan.index];
        if (r?.status !== "success") continue;
        let out: unknown;
        if (plan.pool.kind === "PSM") {
          out = r.result;
          if (typeof out !== "bigint" || out > (plan.pool.balances[plan.to.toLowerCase()] ?? 0n))
            continue;
        } else {
          if (!Array.isArray(r.result)) continue;
          const arrayResult =
            plan.pool.kind === "EXTRA"
              ? plan.pool.route.fee === undefined
              : plan.pool.pool.venue === "AERODROME";
          out = arrayResult ? r.result.at(-1) : r.result[0];
        }
        if (typeof out !== "bigint" || out <= 0n) continue;
        next.push({
          hops: [
            ...(plan.parent?.hops || []),
            { from: plan.from, to: plan.to, amountIn: plan.input, amountOut: out, pool: plan.pool },
          ],
          used: new Set([...(plan.parent?.used || []), plan.id]),
        });
      }
      return { seed, states: next };
    });
  }
  const cycles: Array<ProfitCycle<T>> = [];
  for (const { seed, states } of frontier) {
    let best: State | undefined;
    for (const state of states)
      if (
        state.hops.length === seed.tokens.length - 1 &&
        (!best || state.hops.at(-1)!.amountOut > best.hops.at(-1)!.amountOut)
      )
        best = state;
    if (best) cycles.push({ ...seed, hops: best.hops, amountOut: best.hops.at(-1)!.amountOut });
  }
  return { cycles, quoteCalls };
}

/** Publicnode caps eth_getLogs at ten addresses. Every shard must succeed. */
export async function fetchLogShards<T>(
  addresses: readonly Address[],
  fetcher: (addresses: Address[]) => Promise<T[]>,
  parallel = 4
) {
  const logs: T[] = [];
  for (let offset = 0; offset < addresses.length; offset += 10 * parallel) {
    const requests = Array.from({ length: parallel }, (_, i) =>
      addresses.slice(offset + i * 10, offset + (i + 1) * 10)
    ).filter((group) => group.length);
    for (const group of await Promise.all(requests.map(fetcher))) logs.push(...group);
  }
  return logs;
}
export function candidateIsFresh(input: {
  eventBlock: bigint;
  quoteBlock: bigint;
  eventEpoch: number;
  currentEpoch: number;
  eventHash: Hex;
  canonicalEventHash: Hex;
  quoteHash: Hex;
  canonicalQuoteHash: Hex;
  nowUtcMs: number;
  quoteUtcMs: number;
  eventElapsedMs: number;
  maxQuoteAgeMs: number;
  maxEventAgeMs: number;
}) {
  return (
    input.quoteBlock >= input.eventBlock &&
    input.eventEpoch === input.currentEpoch &&
    input.eventHash === input.canonicalEventHash &&
    input.quoteHash === input.canonicalQuoteHash &&
    Math.abs(input.nowUtcMs - input.quoteUtcMs) <= input.maxQuoteAgeMs &&
    input.eventElapsedMs >= 0 &&
    input.eventElapsedMs <= input.maxEventAgeMs
  );
}

export class RouteQueue {
  private readonly pending = new Map<string, DirtyRoute>();
  constructor(private readonly capacity: number) {
    if (capacity < 1) throw new Error("Queue capacity must be positive");
  }
  enqueue(next: Omit<DirtyRoute, "updates" | "firstSeen">) {
    const old = this.pending.get(next.id);
    if (old && old.epoch === next.epoch && next.block < old.block) return false;
    const entry: DirtyRoute =
      old && old.epoch === next.epoch
        ? { ...next, firstSeen: old.firstSeen, updates: old.updates + 1 }
        : { ...next, firstSeen: next.latestSeen, updates: 1 };
    if (!old && this.pending.size >= this.capacity)
      throw new Error("Route queue capacity exceeded");
    this.pending.set(next.id, entry);
    return !!old;
  }
  take(limit: number, include: (job: DirtyRoute) => boolean = () => true) {
    const selected = [...this.pending.values()]
      .filter(include)
      .sort((a, b) => a.firstSeen - b.firstSeen)
      .slice(0, limit);
    selected.forEach((item) => this.pending.delete(item.id));
    return selected;
  }
  clear() {
    this.pending.clear();
  }
  get size() {
    return this.pending.size;
  }
}

export function takeRouteBatch(
  queue: RouteQueue,
  routes: ReadonlyMap<string, MonitorRoute>,
  limit: number,
  completedBatches: number
) {
  const preferTriangles = completedBatches % 5 === 4;
  const preferred = queue.take(
    limit,
    (job) => (routes.get(job.id)!.tokens.length === 4) === preferTriangles
  );
  return preferred.length ? preferred : queue.take(limit);
}

/** Bounded adaptive grid, not an assumption that every market has a concave profit curve. */
export async function refineLoanSize<T extends { principal: bigint; edge: bigint }>(
  initial: readonly T[],
  lower: bigint,
  upper: bigint,
  evaluate: (amounts: readonly bigint[]) => Promise<readonly T[]>,
  rounds = 2
) {
  if (lower <= 0n || upper < lower) throw new Error("Invalid refinement bounds");
  const seen = new Map(
    initial
      .filter((r) => r.principal >= lower && r.principal <= upper)
      .map((r) => [r.principal.toString(), r])
  );
  let best = [...seen.values()].sort((a, b) => (a.edge > b.edge ? -1 : a.edge < b.edge ? 1 : 0))[0];
  if (!best || best.edge <= 0n)
    return { best: best ?? null, evaluations: [...seen.values()], refined: false };
  const expansion = [
    ...new Set(
      [2n, 4n, 8n, 16n, 32n, 64n].map((factor) =>
        best!.principal * factor > upper ? upper : best!.principal * factor
      )
    ),
  ].filter((amount) => !seen.has(amount.toString()));
  for (const r of expansion.length ? await evaluate(expansion) : []) {
    if (r.principal < lower || r.principal > upper)
      throw new Error("Refinement evaluator exceeded bounds");
    seen.set(r.principal.toString(), r);
    if (r.edge > best.edge) best = r;
  }
  for (let round = 0; round < rounds; round++) {
    const radius = best.principal / (round === 0 ? 1n : 4n);
    const amounts = new Set<bigint>();
    for (let k = -4n; k <= 4n; k++) {
      const proposal = best.principal + (k * radius) / 4n;
      const amount = proposal < lower ? lower : proposal > upper ? upper : proposal;
      if (!seen.has(amount.toString())) amounts.add(amount);
    }
    if (!amounts.size) break;
    for (const r of await evaluate([...amounts])) {
      if (r.principal < lower || r.principal > upper)
        throw new Error("Refinement evaluator exceeded bounds");
      seen.set(r.principal.toString(), r);
      if (r.edge > best.edge) best = r;
    }
  }
  return { best, evaluations: [...seen.values()], refined: true };
}

export async function freshPsmOptions(
  client: Reader,
  options: ReadonlyMap<string, readonly ProfitPool[]>,
  rpc: RpcCoverage
) {
  const psm = [...options.values()]
    .flat()
    .find((p): p is Extract<ProfitPool, { kind: "PSM" }> => p.kind === "PSM");
  if (!psm) return options;
  const [pocket] = await readSearchContracts(
    client,
    [{ address: psm.address, abi: stateAbi, functionName: "pocket", args: [] }],
    rpc
  );
  if (pocket?.status !== "success" || typeof pocket.result !== "string")
    throw new Error("PSM custodian unavailable");
  const assets = Object.keys(psm.balances) as Address[];
  const balances = await readSearchContracts(
    client,
    assets.map((address) => ({
      address,
      abi: stateAbi,
      functionName: "balanceOf",
      args: [
        address.toLowerCase() === "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"
          ? pocket.result
          : psm.address,
      ],
    })),
    rpc
  );
  if (balances.some((r) => r.status !== "success" || typeof r.result !== "bigint"))
    throw new Error("PSM inventory unavailable");
  const inventory = Object.fromEntries(
    assets.map((a, i) => [a.toLowerCase(), balances[i]!.result as bigint])
  );
  return new Map(
    [...options].map(([key, pools]) => [
      key,
      pools.map((pool) => (pool.kind === "PSM" ? { ...pool, balances: inventory } : pool)),
    ])
  );
}

export function encodeRead(abi: Abi, functionName: string, args: readonly unknown[]) {
  return encodeFunctionData({ abi, functionName, args });
}
