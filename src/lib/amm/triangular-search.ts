import {
  type Abi,
  type Address,
  formatEther,
  formatUnits,
  parseEther,
  type PublicClient,
} from "viem";

import { UNISWAP_V3_QUOTER_V2_ABI } from "@/config/abis";

import {
  type BotQuoteVenues,
  encodeV3Path,
  type LiveBotQuotes,
  type TriangularCandidate,
  type V3Path,
} from "./bot-market-snapshot";
import { bufferedGasFee, MEASURED_GAS_UNITS } from "./gas-cost";
import { V3_FEE_TIERS } from "./uniswap-v3";

export interface TriangularSearchRow {
  candidate: TriangularCandidate;
  direction: "WETH_USDC_MID_WETH" | "WETH_MID_USDC_WETH";
  principal: bigint;
  path: V3Path;
  amounts: readonly [bigint, bigint, bigint, bigint];
  netAfterL2Wei: bigint;
}
export interface TriangularSearch {
  requestedMaxWeth: number;
  effectiveMaxWei: bigint;
  sizesWei: readonly bigint[];
  candidates: number;
  routesScreened: number;
  fullPathsVerified: number;
  quoteCalls: number;
  rpcRetries: number;
  rpcUnavailable: number;
  rows: readonly TriangularSearchRow[];
  quote: LiveBotQuotes | null;
}
type ReadClient = Pick<PublicClient, "multicall">;
export interface SearchCall {
  address: Address;
  abi: Abi;
  functionName: string;
  args: readonly unknown[];
}
/** Bound RPC concurrency: providers often reject a single large HTTP batch. */
/**
 * An RPC that caps eth_call gas (the site's relay allows 50M) rejects a whole multicall batch with
 * "out of gas" when its quotes cross many ticks. That is a capacity limit, not a missing pool:
 * each quote fits on its own, so the batch must be re-quoted one call at a time.
 */
function gasCapFailure(error: unknown) {
  let current = error;
  for (let depth = 0; current && typeof current === "object" && depth < 10; depth++) {
    const e = current as {
      shortMessage?: string;
      message?: string;
      details?: string;
      cause?: unknown;
      code?: number;
    };
    const text = `${e.shortMessage ?? ""} ${e.message ?? ""} ${e.details ?? ""}`;
    if (e.code === -32003 || /out of gas|gas required exceeds|gas exhausted/i.test(text))
      return true;
    current = e.cause;
  }
  return false;
}
function transportFailure(error: unknown) {
  if (gasCapFailure(error)) return true;
  let current = error;
  let transient = false;
  for (let depth = 0; current && typeof current === "object" && depth < 10; depth++) {
    const e = current as {
      name?: string;
      shortMessage?: string;
      message?: string;
      cause?: unknown;
      code?: number;
    };
    const message = e.shortMessage ?? e.message ?? "";
    if (/Reverted|ZeroData/.test(e.name ?? "") || /execution reverted/i.test(message)) return false;
    if (
      /HttpRequest|Timeout|Socket|LimitExceeded|ResourceNotFound|InternalRpc|UnknownRpc/.test(
        e.name ?? ""
      ) ||
      [429, -32005, -32016, -32603].includes(e.code ?? 0) ||
      /header not found|requested resource not found|rate limit|too many requests|quota|timed out|batch.*limit/i.test(
        message
      )
    )
      transient = true;
    current = e.cause;
  }
  return transient;
}
export async function readSearchContracts(
  client: ReadClient,
  contracts: readonly SearchCall[],
  rpc: { retries: number; unavailable: number },
  /** Batches of 12 calls in flight at once. */
  parallel = 2
) {
  const results: Array<{ status: string; result?: unknown }> = [];
  const chunk = 12;
  for (let offset = 0; offset < contracts.length; offset += chunk * parallel) {
    const groups = Array.from({ length: parallel }, (_, g) =>
      contracts.slice(offset + chunk * g, offset + chunk * (g + 1))
    ).filter((g) => g.length);
    const batches = await Promise.all(
      groups.map(async (group) => {
        const first = await client.multicall({
          allowFailure: true,
          batchSize: 8192,
          contracts: group,
        });
        // Batches the RPC refused for gas are re-quoted one call per request.
        const gasCapped = first
          .map((r, i) => ({ r, i }))
          .filter(({ r }) => r.status === "failure" && gasCapFailure(r.error));
        if (gasCapped.length) {
          rpc.retries += gasCapped.length;
          const singles = await Promise.all(
            gasCapped.map(({ i }) =>
              client.multicall({ allowFailure: true, batchSize: 8192, contracts: [group[i]!] })
            )
          );
          gasCapped.forEach(({ i }, j) => {
            first[i] = singles[j]![0]!;
          });
        }
        const retry = first
          .map((r, i) => ({ r, i }))
          .filter(
            ({ r }) =>
              r.status === "failure" && transportFailure(r.error) && !gasCapFailure(r.error)
          );
        if (retry.length) {
          rpc.retries += retry.length;
          const retried = await client.multicall({
            allowFailure: true,
            batchSize: 8192,
            contracts: retry.map(({ i }) => group[i]!),
          });
          retry.forEach(({ i }, j) => {
            first[i] = retried[j]!;
          });
        }
        rpc.unavailable += first.filter(
          (r) => r.status === "failure" && transportFailure(r.error)
        ).length;
        return first;
      })
    );
    for (const batch of batches) results.push(...batch);
  }
  return results;
}
const tiers = V3_FEE_TIERS.map((t) => t.fee);
const amountOut = (r: { status: string; result?: unknown } | undefined) => {
  const out = r?.status === "success" && Array.isArray(r.result) ? r.result[0] : undefined;
  return typeof out === "bigint" && out > 0n ? out : null;
};
export function triangularSearchSizes(maxWei: bigint) {
  return [...new Set([maxWei, maxWei / 2n, maxWei / 4n, maxWei / 8n].filter((x) => x > 0n))];
}
export interface CycleSeed<T> {
  readonly tag: T;
  readonly principal: bigint;
  readonly tokens: V3Path["tokens"];
}
export interface QuotedCycle<T> {
  readonly tag: T;
  readonly principal: bigint;
  readonly path: V3Path;
  readonly amounts: readonly [bigint, bigint, bigint, bigint];
}
export interface RpcCoverage {
  retries: number;
  unavailable: number;
}
/**
 * Shared engine for three-hop Uniswap V3 cycles. Per hop it keeps the fee tier with the largest
 * output at the actual intermediate amount (identical quote requests are shared), then quotes each
 * complete selected path again; only that full-path output is returned. Requires a block-pinned
 * client. Batches go through readSearchContracts, so RPC gas caps and transient failures are
 * re-quoted and anything still missing is counted in `rpc.unavailable`.
 */
export async function quoteThreeHopCycles<T>(
  client: ReadClient,
  quoter: Address,
  seeds: ReadonlyArray<CycleSeed<T>>,
  rpc: RpcCoverage
): Promise<{
  cycles: Array<QuotedCycle<T>>;
  /** Paths that survived per-hop selection but whose full-path quote failed. */
  unverified: Array<{ tag: T; principal: bigint; path: V3Path }>;
  quoteCalls: number;
}> {
  let states = seeds.map((seed) => ({ ...seed, amounts: [seed.principal], fees: [] as number[] }));
  let quoteCalls = 0;
  for (let leg = 0; leg < 3 && states.length; leg++) {
    const indices = new Map<string, number>();
    const calls: SearchCall[] = [];
    const byState = states.map((state) =>
      tiers.map((fee) => {
        const from = state.tokens[leg]!,
          to = state.tokens[leg + 1]!,
          input = state.amounts[leg]!;
        const key = `${from.toLowerCase()}/${to.toLowerCase()}/${input}/${fee}`;
        if (!indices.has(key)) {
          indices.set(key, calls.length);
          calls.push({
            address: quoter,
            abi: UNISWAP_V3_QUOTER_V2_ABI as Abi,
            functionName: "quoteExactInputSingle",
            args: [{ tokenIn: from, tokenOut: to, amountIn: input, fee, sqrtPriceLimitX96: 0n }],
          });
        }
        return indices.get(key)!;
      })
    );
    quoteCalls += calls.length;
    const results = await readSearchContracts(client, calls, rpc);
    const next: typeof states = [];
    states.forEach((state, i) => {
      let best: { out: bigint; fee: number } | null = null;
      byState[i]!.forEach((index, j) => {
        const out = amountOut(results[index]);
        if (out !== null && (!best || out > best.out)) best = { out, fee: tiers[j]! };
      });
      if (best) {
        const selected = best as { out: bigint; fee: number };
        next.push({
          ...state,
          amounts: [...state.amounts, selected.out],
          fees: [...state.fees, selected.fee],
        });
      }
    });
    states = next;
  }
  const paths = states.map((s) => ({
    tokens: s.tokens,
    fees: s.fees as unknown as V3Path["fees"],
  }));
  const full = states.length
    ? await readSearchContracts(
        client,
        paths.map((path, i) => ({
          address: quoter,
          abi: UNISWAP_V3_QUOTER_V2_ABI as Abi,
          functionName: "quoteExactInput",
          args: [encodeV3Path(path.tokens, path.fees), states[i]!.principal],
        })),
        rpc
      )
    : [];
  quoteCalls += paths.length;
  const cycles: Array<QuotedCycle<T>> = [];
  const unverified: Array<{ tag: T; principal: bigint; path: V3Path }> = [];
  states.forEach((state, i) => {
    const out = amountOut(full[i]);
    if (out === null) {
      unverified.push({ tag: state.tag, principal: state.principal, path: paths[i]! });
      return;
    }
    cycles.push({
      tag: state.tag,
      principal: state.principal,
      path: paths[i]!,
      amounts: [state.principal, state.amounts[1]!, state.amounts[2]!, out],
    });
  });
  return { cycles, unverified, quoteCalls };
}
/** Requires a block-pinned client. Each triangle uses three distinct pools. For monotone pool
 * outputs, retaining the largest intermediate output per hop maximizes terminal token output.
 * This avoids enumerating every fee combination. Complete paths are quoted again before ranking;
 * actual router fees and simulation remain mandatory at dispatch. Gas-varying alternatives are
 * not exhaustively enumerated by this screening search.
 */
export async function searchTriangularCycles(
  client: ReadClient,
  venues: BotQuoteVenues,
  requestedMaxWeth: number,
  gasPriceWei: bigint,
  availableWei?: bigint
): Promise<TriangularSearch> {
  if (!Number.isFinite(requestedMaxWeth) || requestedMaxWeth <= 0)
    throw new Error("A positive maximum ETH amount is required.");
  const requestedWei = parseEther(String(requestedMaxWeth));
  const maxWei =
    availableWei !== undefined && availableWei < requestedWei ? availableWei : requestedWei;
  const sizesWei = triangularSearchSizes(maxWei);
  const seen = new Set<string>();
  const candidates = venues.candidates.filter((c) => {
    const key = c.address.toLowerCase();
    if (key === venues.weth.toLowerCase() || key === venues.usdc.toLowerCase() || seen.has(key))
      return false;
    seen.add(key);
    return true;
  });
  if (gasPriceWei < 0n) throw new Error("Invalid gas price.");
  const rpc = { retries: 0, unavailable: 0 };
  const quotedAtMs = Date.now();
  const seeds: Array<
    CycleSeed<{ candidate: TriangularCandidate; direction: TriangularSearchRow["direction"] }>
  > = sizesWei.flatMap((principal) =>
    candidates.flatMap((candidate) => [
      {
        tag: { candidate, direction: "WETH_USDC_MID_WETH" as const },
        principal,
        tokens: [venues.weth, venues.usdc, candidate.address, venues.weth] as V3Path["tokens"],
      },
      {
        tag: { candidate, direction: "WETH_MID_USDC_WETH" as const },
        principal,
        tokens: [venues.weth, candidate.address, venues.usdc, venues.weth] as V3Path["tokens"],
      },
    ])
  );
  const routesScreened = seeds.length;
  const { cycles, unverified, quoteCalls } = await quoteThreeHopCycles(
    client,
    venues.uniswapV3Quoter,
    seeds,
    rpc
  );
  const fee = bufferedGasFee(MEASURED_GAS_UNITS.triangular * gasPriceWei);
  const rows: TriangularSearchRow[] = cycles.map((c) => ({
    candidate: c.tag.candidate,
    direction: c.tag.direction,
    principal: c.principal,
    path: c.path,
    amounts: c.amounts,
    netAfterL2Wei: c.amounts[3] - c.principal - fee,
  }));
  rows.sort((a, b) =>
    a.netAfterL2Wei === b.netAfterL2Wei ? 0 : a.netAfterL2Wei > b.netAfterL2Wei ? -1 : 1
  );
  const winner = rows[0];
  let quote: LiveBotQuotes | null = null;
  if (winner) {
    const reverse = winner.direction === "WETH_MID_USDC_WETH";
    const decimals = reverse
      ? [18, winner.candidate.decimals, 6, 18]
      : [18, 6, winner.candidate.decimals, 18];
    const amounts = winner.amounts.map((a, i) => Number(formatUnits(a, decimals[i]!)));
    const legRates = [
      amounts[1]! / amounts[0]!,
      amounts[2]! / amounts[1]!,
      amounts[3]! / amounts[2]!,
    ] as const;
    const usdc = reverse ? amounts[2]! : amounts[1]!;
    const mid = reverse ? amounts[1]! : amounts[2]!;
    quote = {
      quotedAtMs,
      tradeWeth: Number(formatEther(winner.principal)),
      intermediateAmounts: winner.amounts,
      diagnostics: {
        candidateCount: candidates.length,
        rankedCandidates: candidates.map((c) => c.symbol),
        fullyQuotedCandidates: [...new Set(rows.map((r) => r.candidate.symbol))],
        direction: winner.direction,
        referenceProbeUsdc: "none; size-matched",
        paths: [
          ...rows
            .filter((r) => r.principal === winner.principal)
            .map((r) => ({ path: r.path, amountOut: r.amounts[3] as bigint | null })),
          ...unverified
            .filter((u) => u.principal === winner.principal)
            .map((u) => ({ path: u.path, amountOut: null })),
        ],
      },
      midAsset: winner.candidate,
      triangularPath: winner.path,
      triangularTerminalWeth: amounts[3]!,
      triangularTerminalWei: winner.amounts[3],
      legRates,
      wethUsdcPrice: usdc / amounts[0]!,
      usdcMidRate: mid / usdc,
      midWethRate: amounts[3]! / mid,
      uniswapEthPrice: 0,
      uniswapFeeTier: winner.path.fees[0],
      uniswapFeeRate: winner.path.fees[0] / 1000000,
      aerodromeEthPrice: 0,
      aerodromeFeeRate: 0,
      uniswapExecutionPrice: 0,
      aerodromeExecutionPrice: 0,
    };
  }
  return {
    requestedMaxWeth,
    effectiveMaxWei: maxWei > 0n ? maxWei : 0n,
    sizesWei,
    candidates: candidates.length,
    routesScreened,
    fullPathsVerified: rows.length,
    quoteCalls: quoteCalls + rpc.retries,
    rpcRetries: rpc.retries,
    rpcUnavailable: rpc.unavailable,
    rows,
    quote,
  };
}

export function triangularRouteSymbols(
  quote: LiveBotQuotes
): readonly [string, string, string, string] {
  return quote.diagnostics?.direction === "WETH_MID_USDC_WETH"
    ? ["WETH", quote.midAsset.symbol, "USDC", "WETH"]
    : ["WETH", "USDC", quote.midAsset.symbol, "WETH"];
}
