import { type Address, formatUnits, type Hex, parseAbi, type PublicClient } from "viem";

import { UNISWAP_V3_QUOTER_V2_ABI } from "@/config/abis";
import { UNISWAP_V3 } from "@/config/contracts";

import { type BotQuoteVenues, encodeV3Path, type LiveBotQuotes } from "./bot-market-snapshot";
import { MEASURED_GAS_UNITS, screeningGasUsd } from "./gas-cost";
import { triangularRouteSymbols } from "./triangular-search";

type QuoteReader = Pick<PublicClient, "multicall" | "readContract">;
const poolAbi = parseAbi(["function ADDRESSES_PROVIDER() view returns (address)"]);
const providerAbi = parseAbi(["function getPriceOracle() view returns (address)"]);
const oracleAbi = parseAbi([
  "function BASE_CURRENCY_UNIT() view returns (uint256)",
  "function getAssetsPrices(address[]) view returns (uint256[])",
]);
const factoryAbi = parseAbi(["function getPool(address,address,uint24) view returns (address)"]);

/** Pin ALL calls, including multicall chunks and nested ranking stages, to one block. */
export function quoteClientAtBlock(client: QuoteReader, blockNumber: bigint): QuoteReader {
  return {
    multicall: ((options: Parameters<QuoteReader["multicall"]>[0]) =>
      client.multicall({ ...options, blockNumber })) as QuoteReader["multicall"],
    readContract: ((options: Parameters<QuoteReader["readContract"]>[0]) =>
      client.readContract({ ...options, blockNumber })) as QuoteReader["readContract"],
  };
}
export interface ForensicScanContext {
  client: QuoteReader;
  blockNumber: bigint;
  blockHash: Hex;
  blockTimestamp: bigint;
  oracle: Address;
  ethUsd: number;
  usdcUsd: number;
  gasPriceWei: bigint;
}
export async function fetchForensicScanContext(
  client: QuoteReader & {
    getBlock: () => Promise<{ number: bigint | null; hash: Hex | null; timestamp: bigint }>;
    getGasPrice: () => Promise<bigint>;
  },
  pool: Address,
  venues: Pick<BotQuoteVenues, "weth" | "usdc">
): Promise<ForensicScanContext> {
  const block = await client.getBlock();
  if (
    block.number === null ||
    !block.hash ||
    Math.abs(Date.now() / 1000 - Number(block.timestamp)) > 30
  )
    throw new Error("Fresh canonical Base block is unavailable.");
  const pinned = quoteClientAtBlock(client, block.number);
  const provider = await pinned.readContract({
    address: pool,
    abi: poolAbi,
    functionName: "ADDRESSES_PROVIDER",
  });
  const oracle = await pinned.readContract({
    address: provider,
    abi: providerAbi,
    functionName: "getPriceOracle",
  });
  const [unit, prices, gasPriceWei] = await Promise.all([
    pinned.readContract({ address: oracle, abi: oracleAbi, functionName: "BASE_CURRENCY_UNIT" }),
    pinned.readContract({
      address: oracle,
      abi: oracleAbi,
      functionName: "getAssetsPrices",
      args: [[venues.weth, venues.usdc]],
    }),
    client.getGasPrice(),
  ]);
  if (
    unit !== 100_000_000n ||
    prices.length !== 2 ||
    prices.some((p) => p <= 0n) ||
    gasPriceWei <= 0n
  )
    throw new Error("USD oracle or gas quote is unavailable.");
  return {
    client: pinned,
    blockNumber: block.number,
    blockHash: block.hash,
    blockTimestamp: block.timestamp,
    oracle,
    ethUsd: Number(prices[0]) / Number(unit),
    usdcUsd: Number(prices[1]) / Number(unit),
    gasPriceWei,
  };
}

export async function forensicPoolAddresses(
  client: QuoteReader,
  quote: LiveBotQuotes
): Promise<Array<Address | null>> {
  const { tokens, fees } = quote.triangularPath;
  const factory = UNISWAP_V3[8453]?.factory;
  if (!factory) return fees.map(() => null);
  try {
    const pools = await client.multicall({
      allowFailure: true,
      contracts: fees.map((fee, i) => ({
        address: factory,
        abi: factoryAbi,
        functionName: "getPool",
        args: [tokens[i], tokens[i + 1], fee],
      })),
    });
    return pools.map((p) =>
      p.status === "success" && typeof p.result === "string" && !/^0x0{40}$/.test(p.result)
        ? (p.result as Address)
        : null
    );
  } catch {
    return fees.map(() => null);
  }
}

export interface ProfitabilityReport {
  version: 1;
  id: string;
  chainId: 8453;
  capturedAt: string;
  block: { number: string; hash: Hex; timestamp: string };
  route: string;
  inputWeth: string;
  outputWeth: string;
  quote: {
    principalWei: string;
    outputWei: string;
    quotedAtMs: number;
    quoter: Address;
    router: Address;
    encodedPath: Hex;
  };
  legs: Array<{
    tokenIn: Address;
    tokenOut: Address;
    amountIn: string;
    amountOut: string;
    feeTier: number;
    pool: Address | null;
  }>;
  valuation: { source: "AAVE_USD_ORACLE"; oracle: Address; ethUsd: number; usdcUsd: number };
  grossProfitAfterPoolFeesUsd: number;
  poolFeesUsd: null;
  priceImpactUsd: null;
  poolFeesAndImpactIncluded: true;
  poolFeesSubtractedAgainUsd: 0;
  gas: {
    source: "BUFFERED_L2_SCREENING" | "FULL_CALL_ESTIMATE";
    gasPriceWei: string;
    assumedGasUnits: string;
    l2ScreeningUsd: number;
    l1DataUsd: null;
    operatorUsd: null;
    complete: boolean;
    fullCallTotalWei: string | null;
    fullCallTotalUsd: number | null;
  };
  slippageBufferUsd: number;
  slippageDeductedFromQuotedProfit: false;
  flashLoanFeeUsd: 0;
  estimatedNetAfterKnownCostsUsd: number;
  estimatedNetAfterAllCostsUsd: number | null;
  engineEstimatedNetUsd: number | null;
  accountingDifferenceUsd: number | null;
  accountingConsistent: boolean | null;
  minimumProfitUsd: number;
  decision: "HELD" | "SCREENING_CANDIDATE";
  decisionReason: string;
  executionSimulation: {
    status: "NOT_RUN" | "PASSED" | "REVERTED";
    quotedOutputWei: string;
    simulatedOutputWei: string | null;
    outputDifferenceWei: string | null;
    simulatedNetAfterEstimatedFeesUsd: number | null;
  };
  realizedProfitUsd: null;
  coverage: {
    candidatesScreened: number;
    rankedCandidates: readonly string[];
    fullyQuotedCandidates: readonly string[];
    feeTierPathsAttempted: number;
    usablePaths: number;
    unavailablePaths: number;
    direction: string;
    referenceProbeUsdc: string;
    exhaustiveAcrossAllCandidates: boolean;
  };
  paths: Array<{
    tokens: readonly Address[];
    fees: readonly number[];
    outputWei: string | null;
    estimatedNetAfterKnownCostsUsd: number | null;
  }>;
  limitations: string[];
}

/** Independent bigint output-minus-input reconciliation; never reapply fee-inclusive swap fees. */
export function buildProfitabilityReport(
  quote: LiveBotQuotes,
  context: ForensicScanContext,
  venues: BotQuoteVenues,
  engineNetUsd: number | null,
  minimumProfitUsd: number,
  slippageBps: number,
  pools: Array<Address | null> = [],
  decision: { qualified: boolean; reason: string } = {
    qualified: false,
    reason: "Awaiting screening.",
  }
): ProfitabilityReport {
  if (
    ![context.ethUsd, context.usdcUsd, engineNetUsd ?? 0, minimumProfitUsd, slippageBps].every(
      Number.isFinite
    ) ||
    context.ethUsd <= 0 ||
    context.usdcUsd <= 0 ||
    slippageBps < 0 ||
    slippageBps > 10_000
  )
    throw new Error("Invalid forensic valuation or cost inputs.");
  const amounts = quote.intermediateAmounts;
  if (amounts[0] <= 0n || amounts[3] !== quote.triangularTerminalWei)
    throw new Error("Inconsistent quoted amounts.");
  const gross = Number(formatUnits(amounts[3] - amounts[0], 18)) * context.ethUsd;
  const gasUsd = screeningGasUsd(
    MEASURED_GAS_UNITS.triangular,
    context.gasPriceWei,
    context.ethUsd
  );
  const net = gross - gasUsd;
  const difference = engineNetUsd === null ? null : engineNetUsd - net;
  const consistent = difference === null ? null : Math.abs(difference) <= 0.000001;
  const names = triangularRouteSymbols(quote);
  const decimals: readonly [number, number, number, number] =
    quote.diagnostics.direction === "WETH_MID_USDC_WETH"
      ? [18, quote.midAsset.decimals, 6, 18]
      : [18, 6, quote.midAsset.decimals, 18];
  const pathQuotes = quote.diagnostics.paths;
  const usablePaths = pathQuotes.filter((p) => p.amountOut !== null && p.amountOut > 0n).length;
  return {
    version: 1,
    id: `tri-${quote.quotedAtMs}`,
    chainId: 8453,
    capturedAt: new Date().toISOString(),
    block: {
      number: String(context.blockNumber),
      hash: context.blockHash,
      timestamp: String(context.blockTimestamp),
    },
    route: names.join(" → "),
    inputWeth: formatUnits(amounts[0], 18),
    outputWeth: formatUnits(amounts[3], 18),
    quote: {
      principalWei: String(amounts[0]),
      outputWei: String(amounts[3]),
      quotedAtMs: quote.quotedAtMs,
      quoter: venues.uniswapV3Quoter,
      router: venues.uniswapV3Router,
      encodedPath: encodeV3Path(quote.triangularPath.tokens, quote.triangularPath.fees),
    },
    legs: ([0, 1, 2] as const).map((i) => {
      const next = (i + 1) as 1 | 2 | 3;
      return {
        tokenIn: quote.triangularPath.tokens[i],
        tokenOut: quote.triangularPath.tokens[next],
        amountIn: formatUnits(amounts[i], decimals[i]),
        amountOut: formatUnits(amounts[next], decimals[next]),
        feeTier: quote.triangularPath.fees[i],
        pool: pools[i] ?? null,
      };
    }),
    valuation: {
      source: "AAVE_USD_ORACLE",
      oracle: context.oracle,
      ethUsd: context.ethUsd,
      usdcUsd: context.usdcUsd,
    },
    grossProfitAfterPoolFeesUsd: gross,
    poolFeesUsd: null,
    priceImpactUsd: null,
    poolFeesAndImpactIncluded: true,
    poolFeesSubtractedAgainUsd: 0,
    gas: {
      source: "BUFFERED_L2_SCREENING",
      gasPriceWei: String(context.gasPriceWei),
      assumedGasUnits: String(MEASURED_GAS_UNITS.triangular),
      l2ScreeningUsd: gasUsd,
      l1DataUsd: null,
      operatorUsd: null,
      complete: false,
      fullCallTotalWei: null,
      fullCallTotalUsd: null,
    },
    slippageBufferUsd:
      (Number(formatUnits(amounts[3], 18)) * context.ethUsd * slippageBps) / 10_000,
    slippageDeductedFromQuotedProfit: false,
    flashLoanFeeUsd: 0,
    estimatedNetAfterKnownCostsUsd: net,
    estimatedNetAfterAllCostsUsd: null,
    engineEstimatedNetUsd: engineNetUsd,
    accountingDifferenceUsd: difference,
    accountingConsistent: consistent,
    minimumProfitUsd,
    decision: consistent && decision.qualified ? "SCREENING_CANDIDATE" : "HELD",
    decisionReason:
      consistent === false
        ? "Engine and independent accounting disagree; dispatch held."
        : decision.reason,
    executionSimulation: {
      status: "NOT_RUN",
      quotedOutputWei: String(amounts[3]),
      simulatedOutputWei: null,
      outputDifferenceWei: null,
      simulatedNetAfterEstimatedFeesUsd: null,
    },
    realizedProfitUsd: null,
    coverage: {
      candidatesScreened: quote.diagnostics.candidateCount,
      rankedCandidates: quote.diagnostics.rankedCandidates,
      fullyQuotedCandidates: quote.diagnostics.fullyQuotedCandidates,
      feeTierPathsAttempted: pathQuotes.length,
      usablePaths,
      unavailablePaths: pathQuotes.length - usablePaths,
      direction: quote.diagnostics.direction,
      referenceProbeUsdc: quote.diagnostics.referenceProbeUsdc,
      exhaustiveAcrossAllCandidates:
        quote.diagnostics.candidateCount === quote.diagnostics.fullyQuotedCandidates.length,
    },
    paths: pathQuotes.map((p) => ({
      tokens: p.path.tokens,
      fees: p.path.fees,
      outputWei: p.amountOut === null ? null : String(p.amountOut),
      estimatedNetAfterKnownCostsUsd:
        p.amountOut === null
          ? null
          : Number(formatUnits(p.amountOut - amounts[0], 18)) * context.ethUsd - gasUsd,
    })),
    limitations: [
      "Pool fees and price impact are already included in exact-input output and cannot be isolated as separate USD costs from these quotes.",
      "Gas is a buffered L2 screening estimate; L1 data and operator fees require the complete execution call. Total net profit is unknown until that check.",
      quote.diagnostics.referenceProbeUsdc === "none; size-matched"
        ? "All configured candidates and both directions are screened at several sizes. Each hop retains its largest quoted output, followed by full-path verification. Gas-varying fee-path alternatives are not exhaustively enumerated."
        : "Only the ranked top three candidates receive full fee-tier search, in one direction at one configured size. This is not a global optimum.",
      "Oracle values are the Aave protocol values at the recorded block; stablecoins are not assumed to equal one USD.",
      "Slippage buffer is an output tolerance, not an additional charge already paid. Simulation and realized profit are separate observations.",
    ],
  };
}

/** viem estimateTotalFee includes L2 execution, L1 data and applicable operator fees. */
export function recordForensicFullFee(
  report: ProfitabilityReport,
  feeWei: bigint
): ProfitabilityReport {
  if (feeWei < 0n) throw new Error("Invalid full-call fee estimate.");
  const feeUsd = Number(formatUnits(feeWei, 18)) * report.valuation.ethUsd;
  return {
    ...report,
    gas: {
      ...report.gas,
      source: "FULL_CALL_ESTIMATE",
      complete: true,
      fullCallTotalWei: String(feeWei),
      fullCallTotalUsd: feeUsd,
    },
    estimatedNetAfterAllCostsUsd: report.grossProfitAfterPoolFeesUsd - feeUsd,
  };
}

export function recordForensicSimulation(
  report: ProfitabilityReport,
  status: "PASSED" | "REVERTED",
  output?: bigint
): ProfitabilityReport {
  const quoted = BigInt(report.quote.outputWei);
  return {
    ...report,
    executionSimulation: {
      status,
      quotedOutputWei: String(quoted),
      simulatedOutputWei: output === undefined ? null : String(output),
      outputDifferenceWei: output === undefined ? null : String(output - quoted),
      simulatedNetAfterEstimatedFeesUsd:
        output === undefined || report.gas.fullCallTotalUsd === null
          ? null
          : Number(formatUnits(output - BigInt(report.quote.principalWei), 18)) *
              report.valuation.ethUsd -
            report.gas.fullCallTotalUsd,
    },
  };
}
export interface SizeComparison {
  inputWeth: string;
  outputWeth: string | null;
  estimatedNetAfterKnownCostsUsd: number | null;
}
/** Smaller amounts on the exact recorded path/block; diagnostic only and never used by dispatch. */
export async function compareForensicSizes(
  client: QuoteReader,
  report: ProfitabilityReport
): Promise<SizeComparison[]> {
  const pinned = quoteClientAtBlock(client, BigInt(report.block.number));
  const maximum = BigInt(report.quote.principalWei);
  const sizes = [...new Set([1n, 10n, 25n, 50n, 100n].map((p) => (maximum * p) / 100n))].filter(
    (s) => s > 0n
  );
  const result = await pinned.multicall({
    allowFailure: true,
    contracts: sizes.map((amount) => ({
      address: report.quote.quoter,
      abi: UNISWAP_V3_QUOTER_V2_ABI,
      functionName: "quoteExactInput",
      args: [report.quote.encodedPath, amount],
    })),
  });
  return sizes.map((amount, i) => {
    const r = result[i];
    const out =
      r?.status === "success" &&
      Array.isArray(r.result) &&
      typeof r.result[0] === "bigint" &&
      r.result[0] > 0n
        ? (r.result[0] as bigint)
        : null;
    return {
      inputWeth: formatUnits(amount, 18),
      outputWeth: out === null ? null : formatUnits(out, 18),
      estimatedNetAfterKnownCostsUsd:
        out === null
          ? null
          : Number(formatUnits(out - amount, 18)) * report.valuation.ethUsd -
            report.gas.l2ScreeningUsd,
    };
  });
}
