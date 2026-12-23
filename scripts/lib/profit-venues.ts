/** Extended read-only search: existing CL venues plus real Base V2/V3 forks. */
import {
  type Abi,
  type Address,
  encodeFunctionData,
  parseAbi,
  type PublicClient,
  zeroAddress,
} from "viem";

import {
  AERODROME_CL_QUOTER_ABI,
  AERODROME_ROUTER_ABI,
  UNISWAP_V3_QUOTER_V2_ABI,
} from "../../src/config/abis";
import { BASE_V2_VENUES, BASE_V3_VENUES, UNISWAP_V2 } from "../../src/config/contracts";
import { routeQuoteCall, routeSwapCall, type SmartRoute } from "../../src/lib/amm/smart-routing";
import {
  readSearchContracts,
  type RpcCoverage,
  type SearchCall,
} from "../../src/lib/amm/triangular-search";
import {
  AERO_METAQUOTER_ABI,
  type CyclePool,
  type CycleSeed,
  type CycleVenues,
  discoverPools,
  poolLabel,
  venueCycleSteps,
} from "../../src/lib/amm/venue-cycles";

import type { Token } from "../../src/config/tokens";
import type { SwapStep } from "../../src/lib/amm/flash-routes";

type Reader = Pick<PublicClient, "multicall">;
export type ProfitPool =
  | { kind: "CORE"; pool: CyclePool }
  | { kind: "EXTRA"; route: SmartRoute }
  | { kind: "PSM"; address: Address; balances: Record<string, bigint> };
export interface ProfitHop {
  from: Address;
  to: Address;
  pool: ProfitPool;
  amountIn: bigint;
  amountOut: bigint;
}
export interface ProfitCycle<T> {
  tag: T;
  principal: bigint;
  tokens: readonly Address[];
  hops: ProfitHop[];
  amountOut: bigint;
}
export const profitPairKey = (a: Address, b: Address) =>
  [a.toLowerCase(), b.toLowerCase()].sort().join("/");
const pairKey = profitPairKey;
export const profitPoolLabel = (p: ProfitPool) =>
  p.kind === "PSM"
    ? "Spark PSM3"
    : p.kind === "CORE"
      ? poolLabel(p.pool)
      : `${p.route.venue}${p.route.fee === undefined ? "" : ` ${p.route.fee / 10000}%`}`;
const identity = (p: ProfitPool) =>
  p.kind === "PSM"
    ? p.address.toLowerCase()
    : p.kind === "CORE"
      ? JSON.stringify(p.pool)
      : `${p.route.router.toLowerCase()}:${p.route.fee ?? "V2"}`;

export function profitQuoteCall(
  venues: CycleVenues,
  pool: ProfitPool,
  from: Address,
  to: Address,
  amount: bigint
): SearchCall {
  if (pool.kind === "PSM")
    return {
      address: pool.address,
      abi: psmAbi,
      functionName: "previewSwapExactIn",
      args: [from, to, amount],
    };
  if (pool.kind === "EXTRA") return routeQuoteCall({ ...pool.route, path: [from, to] }, amount);
  const p = pool.pool;
  if (p.venue === "UNISWAP")
    return {
      address: venues.uniswapV3Quoter,
      abi: UNISWAP_V3_QUOTER_V2_ABI as Abi,
      functionName: "quoteExactInputSingle",
      args: [{ tokenIn: from, tokenOut: to, amountIn: amount, fee: p.fee, sqrtPriceLimitX96: 0n }],
    };
  if (p.venue === "AERODROME_CL")
    return {
      address: venues.aerodromeCl!.quoter,
      abi: AERODROME_CL_QUOTER_ABI as Abi,
      functionName: "quoteExactInputSingle",
      args: [
        {
          tokenIn: from,
          tokenOut: to,
          amountIn: amount,
          tickSpacing: p.tickSpacing,
          sqrtPriceLimitX96: 0n,
        },
      ],
    };
  if (p.venue === "AERO_CL")
    return {
      address: venues.aeroCl!.quoter,
      abi: AERO_METAQUOTER_ABI,
      functionName: "quoteExactInputSingleV3",
      args: [p.address, from, amount, 0n],
    };
  return {
    address: venues.aerodromeRouter!,
    abi: AERODROME_ROUTER_ABI as Abi,
    functionName: "getAmountsOut",
    args: [amount, [{ from, to, stable: p.stable, factory: venues.aerodromeFactory! }]],
  };
}
const factoryV2Abi = parseAbi(["function getPair(address,address) view returns (address)"]);
const factoryV3Abi = parseAbi(["function getPool(address,address,uint24) view returns (address)"]);
const PSM: Address = "0x1601843c5E9bC251A3272907010AFa41Fa18347E";
const psmAssets: Address[] = [
  "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  "0x820C137fa70C8691f0e44Dc420a5e53c168921Dc",
  "0x5875eEE11Cf8398102FdAd704C9E96607675467a",
];
const psmAbi = parseAbi([
  "function usdc() view returns (address)",
  "function usds() view returns (address)",
  "function susds() view returns (address)",
  "function pocket() view returns (address)",
  "function previewSwapExactIn(address,address,uint256) view returns (uint256)",
  "function swapExactIn(address,address,uint256,uint256,address,uint256) returns (uint256)",
]);
const balanceAbi = parseAbi(["function balanceOf(address) view returns (uint256)"]);

export async function discoverProfitPoolOptions(
  client: Reader,
  venues: CycleVenues,
  pairs: Array<readonly [Address, Address]>,
  rpc: RpcCoverage,
  includePsm: boolean
) {
  const core = await discoverPools(client, venues, pairs, rpc);
  const found = new Map<string, ProfitPool[]>(
    [...core].map(([k, ps]) => [k, ps.map((pool) => ({ kind: "CORE", pool }))])
  );
  const calls: SearchCall[] = [];
  const plans: Array<{ pair: string; route: SmartRoute }> = [];
  for (const [from, to] of pairs) {
    for (const [name, d] of [
      ["Uniswap V2", UNISWAP_V2[8453]!],
      ...Object.entries(BASE_V2_VENUES),
    ] as const) {
      calls.push({
        address: d.factory,
        abi: factoryV2Abi,
        functionName: "getPair",
        args: [from, to],
      });
      plans.push({
        pair: pairKey(from, to),
        route: {
          venue: name as SmartRoute["venue"],
          router: d.router,
          path: [from, to],
          stable: [],
        },
      });
    }
    for (const [name, d] of Object.entries(BASE_V3_VENUES))
      for (const fee of d.fees) {
        calls.push({
          address: d.factory,
          abi: factoryV3Abi,
          functionName: "getPool",
          args: [from, to, fee],
        });
        plans.push({
          pair: pairKey(from, to),
          route: {
            venue: name as SmartRoute["venue"],
            router: d.router,
            path: [from, to],
            stable: [],
            fee,
          },
        });
      }
  }
  const results = await readSearchContracts(client, calls, rpc, 4);
  results.forEach((r, i) => {
    if (
      r.status === "success" &&
      typeof r.result === "string" &&
      r.result.toLowerCase() !== zeroAddress
    ) {
      const plan = plans[i]!;
      found.get(plan.pair)!.push({ kind: "EXTRA", route: plan.route });
    }
  });
  if (includePsm) {
    const identities = await readSearchContracts(
      client,
      ["usdc", "usds", "susds", "pocket"].map((functionName) => ({
        address: PSM,
        abi: psmAbi,
        functionName,
        args: [],
      })),
      rpc
    );
    if (
      !psmAssets.every(
        (a, i) =>
          identities[i]?.status === "success" &&
          String(identities[i]?.result).toLowerCase() === a.toLowerCase()
      ) ||
      identities[3]?.status !== "success"
    )
      throw new Error("Spark PSM3 token identities could not be verified");
    const balances = await readSearchContracts(
      client,
      psmAssets.map((address, i) => ({
        address,
        abi: balanceAbi,
        functionName: "balanceOf",
        args: [i === 0 ? identities[3]!.result : PSM],
      })),
      rpc
    );
    if (balances.some((r) => r.status !== "success" || typeof r.result !== "bigint"))
      throw new Error("Spark PSM3 available inventory could not be read");
    const byAsset = Object.fromEntries(
      psmAssets.map((a, i) => [a.toLowerCase(), balances[i]!.result as bigint])
    );
    for (const [a, b] of pairs)
      if (a.toLowerCase() in byAsset && b.toLowerCase() in byAsset)
        found.get(pairKey(a, b))!.push({ kind: "PSM", address: PSM, balances: byAsset });
  }
  return found;
}

/** Maximum-output state per ending pool. DEX pools are not reused; inputs are exact. */
export async function quoteProfitCycles<T>(
  client: Reader,
  venues: CycleVenues,
  seeds: ReadonlyArray<CycleSeed<T>>,
  rpc: RpcCoverage,
  includePsm = false,
  cachedPools?: ReadonlyMap<string, readonly ProfitPool[]>
) {
  const uniquePairs = new Map<string, readonly [Address, Address]>();
  for (const s of seeds)
    for (let i = 0; i < s.tokens.length - 1; i++)
      uniquePairs.set(pairKey(s.tokens[i]!, s.tokens[i + 1]!), [s.tokens[i]!, s.tokens[i + 1]!]);
  const pools =
    cachedPools ??
    (await discoverProfitPoolOptions(client, venues, [...uniquePairs.values()], rpc, includePsm));
  const byPair = [...pools].map(([pair, options]) => ({
    pair,
    pools: options.map(profitPoolLabel),
  }));
  interface State {
    hops: ProfitHop[];
    used: Set<string>;
  }
  let frontier = seeds.map((seed) => ({ seed, states: [] as State[] }));
  let quoteCalls = 0;
  for (let leg = 0; leg < 3; leg++) {
    const calls: SearchCall[] = [];
    const shared = new Map<string, number>();
    const plans = frontier.map(({ seed, states }) => {
      if (leg >= seed.tokens.length - 1) return [];
      const from = seed.tokens[leg]!,
        to = seed.tokens[leg + 1]!;
      return (pools.get(pairKey(from, to)) || []).flatMap((pool) => {
        const id = `${pairKey(from, to)}:${identity(pool)}`;
        let input = leg === 0 ? seed.principal : 0n;
        let parent: State | undefined;
        for (const state of states)
          if (!state.used.has(id) && state.hops.at(-1)!.amountOut > input) {
            input = state.hops.at(-1)!.amountOut;
            parent = state;
          }
        if (input <= 0n) return [];
        const key = `${from.toLowerCase()}/${to.toLowerCase()}/${identity(pool)}/${input}`;
        if (!shared.has(key)) {
          shared.set(key, calls.length);
          calls.push(profitQuoteCall(venues, pool, from, to, input));
        }
        return [{ pool, from, to, input, parent, id, index: shared.get(key)! }];
      });
    });
    quoteCalls += calls.length;
    const results = await readSearchContracts(client, calls, rpc, 4);
    frontier = frontier.map(({ seed, states }, i) => {
      if (leg >= seed.tokens.length - 1) return { seed, states };
      const next: State[] = [];
      for (const p of plans[i]!) {
        const r = results[p.index];
        if (r?.status !== "success") continue;
        if (p.pool.kind === "PSM") {
          const out = r.result;
          if (
            typeof out === "bigint" &&
            out > 0n &&
            out <= (p.pool.balances[p.to.toLowerCase()] ?? 0n)
          )
            next.push({
              hops: [
                ...(p.parent?.hops || []),
                { from: p.from, to: p.to, pool: p.pool, amountIn: p.input, amountOut: out },
              ],
              used: new Set([...(p.parent?.used || []), p.id]),
            });
          continue;
        }
        if (!Array.isArray(r.result)) continue;
        const arrayOutput =
          p.pool.kind === "EXTRA"
            ? p.pool.route.fee === undefined
            : p.pool.pool.venue === "AERODROME";
        const out = arrayOutput ? r.result.at(-1) : r.result[0];
        if (typeof out !== "bigint" || out <= 0n) continue;
        next.push({
          hops: [
            ...(p.parent?.hops || []),
            { from: p.from, to: p.to, pool: p.pool, amountIn: p.input, amountOut: out },
          ],
          used: new Set([...(p.parent?.used || []), p.id]),
        });
      }
      return { seed, states: next };
    });
  }
  const cycles: Array<ProfitCycle<T>> = [];
  for (const { seed, states } of frontier) {
    const best = states
      .filter((s) => s.hops.length === seed.tokens.length - 1)
      .sort((a, b) => (a.hops.at(-1)!.amountOut > b.hops.at(-1)!.amountOut ? -1 : 1))[0];
    if (best) cycles.push({ ...seed, hops: best.hops, amountOut: best.hops.at(-1)!.amountOut });
  }
  return {
    cycles,
    quoteCalls,
    poolsByPair: pools.size,
    poolOptions: byPair.reduce((n, p) => n + p.pools.length, 0),
    byPair,
  };
}

export function profitCycleSteps(
  venues: CycleVenues,
  hops: readonly ProfitHop[],
  minimumOutput: bigint,
  self: Address,
  deadline: bigint
): SwapStep[] {
  return hops.map((h, i) => {
    const minimum = hops[i + 1]?.amountIn ?? minimumOutput;
    if (h.pool.kind === "PSM")
      return {
        target: h.pool.address,
        tokenIn: h.from,
        amountIn: h.amountIn,
        callData: encodeFunctionData({
          abi: psmAbi,
          functionName: "swapExactIn",
          args: [h.from, h.to, h.amountIn, minimum, self, 0n],
        }),
      };
    if (h.pool.kind === "CORE")
      return venueCycleSteps(venues, [{ ...h, pool: h.pool.pool }], minimum, self, deadline)[0]!;
    const token = (address: Address): Token => ({
      kind: "erc20",
      symbol: "",
      name: "",
      chainId: 8453,
      address,
      decimals: 18,
    });
    const call = routeSwapCall(
      { ...h.pool.route, path: [h.from, h.to] },
      token(h.from),
      token(h.to),
      h.amountIn,
      minimum > 0n ? minimum : 1n,
      self,
      deadline
    );
    return {
      target: call.address,
      tokenIn: h.from,
      amountIn: h.amountIn,
      callData: encodeFunctionData({
        abi: call.abi,
        functionName: call.functionName,
        args: call.args,
      }),
    };
  });
}
