import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { type Address, parseEther, parseUnits } from "viem";
import { describe, expect, it, vi } from "vitest";

import { ProfitabilityForensicsPanel } from "@/components/arbitrage/ProfitabilityForensicsPanel";

import { AiArbitrageBotEngine, type BotConfig } from "./ai-arbitrage-bot";
import { MEASURED_GAS_UNITS, screeningGasUsd } from "./gas-cost";
import {
  buildProfitabilityReport,
  compareForensicSizes,
  fetchForensicScanContext,
  type ForensicScanContext,
  quoteClientAtBlock,
  recordForensicFullFee,
  recordForensicSimulation,
} from "./profitability-forensics";

import type { BotQuoteVenues, LiveBotQuotes } from "./bot-market-snapshot";

const weth: Address = "0x4200000000000000000000000000000000000006";
const usdc: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const usdt: Address = "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2";
const pool: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const venues: BotQuoteVenues = {
  weth,
  usdc,
  uniswapV3Quoter: pool,
  uniswapV3Router: pool,
  aerodromeRouter: pool,
  aerodromeFactory: pool,
  candidates: [{ symbol: "USDT", address: usdt, decimals: 6 }],
};
const path = { tokens: [weth, usdc, usdt, weth], fees: [500, 100, 500] } as const;
function fixture() {
  const quote: LiveBotQuotes = {
    quotedAtMs: Date.now(),
    intermediateAmounts: [
      parseEther("1"),
      parseUnits("3000", 6),
      parseUnits("2998", 6),
      parseEther("0.996"),
    ],
    diagnostics: {
      candidateCount: 8,
      rankedCandidates: ["USDT", "cbBTC", "AERO", "UNI"],
      fullyQuotedCandidates: ["USDT", "cbBTC", "AERO"],
      direction: "WETH_USDC_MID_WETH",
      referenceProbeUsdc: "2000",
      paths: [
        { path, amountOut: parseEther("0.996") },
        { path: { ...path, fees: [100, 100, 100] }, amountOut: null },
      ],
    },
    wethUsdcPrice: 3000,
    usdcMidRate: 2998 / 3000,
    midWethRate: 0.996 / 2998,
    midAsset: { symbol: "USDT", address: usdt, decimals: 6 },
    triangularPath: path,
    triangularTerminalWeth: 0.996,
    triangularTerminalWei: parseEther("0.996"),
    uniswapEthPrice: 3000,
    uniswapFeeTier: 500,
    uniswapFeeRate: 0.0005,
    aerodromeEthPrice: 3000,
    aerodromeFeeRate: 0.003,
    uniswapExecutionPrice: 2998,
    aerodromeExecutionPrice: 2997,
    tradeWeth: 1,
  };
  const context: ForensicScanContext = {
    client: { multicall: vi.fn(), readContract: vi.fn() },
    blockNumber: 123n,
    blockHash: `0x${"ab".repeat(32)}`,
    blockTimestamp: BigInt(Math.floor(Date.now() / 1000)),
    oracle: pool,
    ethUsd: 3000,
    usdcUsd: 0.98,
    gasPriceWei: 1_000_000n,
  };
  const gas = screeningGasUsd(MEASURED_GAS_UNITS.triangular, context.gasPriceWei, context.ethUsd);
  const report = buildProfitabilityReport(quote, context, venues, -12 - gas, 5, 20);
  return { quote, context, gas, report };
}

describe("profitability forensics", () => {
  it("explains a $12 loss using exact fee-inclusive output and subtracts gas once", () => {
    const { report, gas } = fixture();
    expect(report.grossProfitAfterPoolFeesUsd).toBeCloseTo(-12, 12);
    expect(report.estimatedNetAfterKnownCostsUsd).toBeCloseTo(-12 - gas, 12);
    expect(report.poolFeesSubtractedAgainUsd).toBe(0);
    expect(report.poolFeesUsd).toBeNull();
    expect(report.priceImpactUsd).toBeNull();
    expect(report.accountingConsistent).toBe(true);
    expect(report.executionSimulation.status).toBe("NOT_RUN");
    expect(report.realizedProfitUsd).toBeNull();
    expect(report.estimatedNetAfterAllCostsUsd).toBeNull();
    expect(report.gas.l1DataUsd).toBeNull();
    expect(report.gas.operatorUsd).toBeNull();
    expect(report.slippageBufferUsd).toBeCloseTo(5.976);
    expect(report.slippageDeductedFromQuotedProfit).toBe(false);
  });
  it("detects double-applied fees or duplicated gas in an independent calculation", () => {
    const { quote, context, gas } = fixture();
    for (const extraCost of [27, gas]) {
      const report = buildProfitabilityReport(quote, context, venues, -12 - gas - extraCost, 5, 20);
      expect(report.accountingConsistent).toBe(false);
      expect(report.accountingDifferenceUsd).toBeCloseTo(-extraCost, 12);
    }
    const mismatch = buildProfitabilityReport(quote, context, venues, -40, 5, 20);
    expect(mismatch.decision).toBe("HELD");
    expect(mismatch.decisionReason).toContain("disagree");
  });
  it("retains six-decimal stablecoin leg amounts and exports every tried path without BigInt JSON failures", () => {
    const { report } = fixture();
    expect(report.legs[1]?.amountOut).toBe("2998");
    expect(report.legs[2]?.amountOut).toBe("0.996");
    expect(report.coverage.candidatesScreened).toBe(8);
    expect(report.coverage.exhaustiveAcrossAllCandidates).toBe(false);
    expect(report.coverage.usablePaths).toBe(1);
    expect(report.coverage.unavailablePaths).toBe(1);
    expect(JSON.parse(JSON.stringify(report)).quote.principalWei).toBe("1000000000000000000");
  });
  it("does not invent an engine comparison when a pre-screen guard prevented evaluation", () => {
    const { quote, context } = fixture();
    const report = buildProfitabilityReport(quote, context, venues, null, 5, 20);
    expect(report.accountingDifferenceUsd).toBeNull();
    expect(report.accountingConsistent).toBeNull();
    expect(report.decision).toBe("HELD");
  });
  it("replaces the screening fee with the full-call total without adding gas twice", () => {
    const { report } = fixture();
    const complete = recordForensicFullFee(report, parseEther("0.00001"));
    expect(complete.gas.complete).toBe(true);
    expect(complete.gas.fullCallTotalUsd).toBeCloseTo(0.03);
    expect(complete.estimatedNetAfterAllCostsUsd).toBeCloseTo(-12.03);
    const simulated = recordForensicSimulation(complete, "PASSED", parseEther("0.997"));
    expect(simulated.executionSimulation.simulatedNetAfterEstimatedFeesUsd).toBeCloseTo(-9.03);
    expect(simulated.realizedProfitUsd).toBeNull();
  });
  it("records actual simulation output separately from the quote and realized profit", () => {
    const { report } = fixture();
    const simulated = recordForensicSimulation(report, "PASSED", parseEther("0.997"));
    expect(simulated.executionSimulation.simulatedOutputWei).toBe(String(parseEther("0.997")));
    expect(simulated.executionSimulation.outputDifferenceWei).toBe(String(parseEther("0.001")));
    expect(simulated.realizedProfitUsd).toBeNull();
    expect(report.executionSimulation.status).toBe("NOT_RUN");
  });
  it("pins all nested and chunked quote calls and premium reads to a recorded block", async () => {
    const client = {
      multicall: vi.fn().mockResolvedValue([]),
      readContract: vi.fn().mockResolvedValue(5n),
    };
    const pinned = quoteClientAtBlock(client, 123n);
    await pinned.multicall({ contracts: [], blockNumber: 999n });
    await pinned.readContract({ address: pool, abi: [], functionName: "test", blockNumber: 999n });
    expect(client.multicall.mock.calls[0]?.[0].blockNumber).toBe(123n);
    expect(client.readContract.mock.calls[0]?.[0].blockNumber).toBe(123n);
  });
  it("obtains both non-pegged oracle valuations at the same block and rejects a stale head", async () => {
    const client = {
      multicall: vi.fn(),
      getBlock: vi.fn().mockResolvedValue({
        number: 123n,
        hash: `0x${"ab".repeat(32)}`,
        timestamp: BigInt(Math.floor(Date.now() / 1000)),
      }),
      getGasPrice: vi.fn().mockResolvedValue(1_000_000n),
      readContract: vi
        .fn()
        .mockResolvedValueOnce(pool)
        .mockResolvedValueOnce(pool)
        .mockResolvedValueOnce(100_000_000n)
        .mockResolvedValueOnce([3000_00000000n, 98_000000n]),
    };
    const context = await fetchForensicScanContext(client, pool, venues);
    expect(context.ethUsd).toBe(3000);
    expect(context.usdcUsd).toBe(0.98);
    expect(client.readContract.mock.calls.every((call) => call[0].blockNumber === 123n)).toBe(true);
    client.getBlock.mockResolvedValue({
      number: 123n,
      hash: `0x${"ab".repeat(32)}`,
      timestamp: 1n,
    });
    await expect(fetchForensicScanContext(client, pool, venues)).rejects.toThrow("Fresh canonical");
  });
  it("compares only smaller sizes at the same block without altering dispatch size", async () => {
    const { report } = fixture();
    const client = {
      multicall: vi
        .fn()
        .mockResolvedValue([
          { status: "success", result: [parseEther("0.0099")] },
          { status: "failure" },
          { status: "success", result: [parseEther("0.2499")] },
          { status: "success", result: [parseEther("0.4998")] },
          { status: "success", result: [parseEther("0.996")] },
        ]),
      readContract: vi.fn(),
    };
    const rows = await compareForensicSizes(client, report);
    expect(rows.map((r) => r.inputWeth)).toEqual(["0.01", "0.1", "0.25", "0.5", "1"]);
    expect(rows[1]?.outputWeth).toBeNull();
    expect(rows[3]?.estimatedNetAfterKnownCostsUsd).toBeGreaterThan(
      rows[4]?.estimatedNetAfterKnownCostsUsd ?? 0
    );
    expect(client.multicall.mock.calls[0]?.[0].blockNumber).toBe(123n);
    expect(report.inputWeth).toBe("1");
  });
});

describe("live quote accounting regressions", () => {
  const config: BotConfig = {
    minNetProfitUsd: 5,
    maxSlippageBps: 20,
    maxGasCeilingGwei: 0.05,
    strategies: { triangular: true, crossDex: false, flashLoan: false },
    tradeCapitalEth: 1,
    flashBorrowUsdc: 1000,
    vipTier: 3,
  };
  it("values the exact WETH delta with an independent USD price and does not simulate a rejected estimate", () => {
    const { quote, gas } = fixture();
    const result = AiArbitrageBotEngine.evaluateMarketOpportunity(config, {
      wethUsdcPrice: 2900,
      usdcMidRate: 1,
      midWethRate: 1 / 2900,
      valuationEthUsd: 3000,
      usdcUsd: 0.98,
      triangularQuote: { principal: parseEther("1"), amountOut: quote.triangularTerminalWei },
      triangularFeesIncluded: true,
      uniswapEthPrice: 3000,
      aerodromeEthPrice: 3000,
      currentGasGwei: 0.001,
      timestamp: Date.now(),
      gasCostUsd: { triangular: gas, crossDex: 0, flashLoan: 0 },
    });
    expect(result.projectedNetProfitUsd).toBeCloseTo(-12 - gas, 12);
    expect(result.simulationStatus).toBe("NOT_RUN");
    expect(result.qualified).toBe(false);
  });
  it("values USDC-denominated flash profit and premium without assuming a one-dollar peg", () => {
    const result = AiArbitrageBotEngine.evaluateMarketOpportunity(
      { ...config, strategies: { triangular: false, crossDex: false, flashLoan: true } },
      {
        wethUsdcPrice: 3000,
        usdcMidRate: 1,
        midWethRate: 1 / 3000,
        valuationEthUsd: 3000,
        usdcUsd: 0.98,
        uniswapEthPrice: 3000,
        aerodromeEthPrice: 3000,
        currentGasGwei: 0.001,
        timestamp: Date.now(),
        gasCostUsd: { triangular: 0, crossDex: 0, flashLoan: 2 },
        flashQuote: {
          asset: "USDC",
          principal: parseUnits("1000", 6),
          amountOut: parseUnits("1100", 6),
          premium: parseUnits("4", 6),
        },
      }
    );
    expect(result.breakdown?.grossProfitUsd).toBeCloseTo(98);
    expect(result.breakdown?.flashLoanFeeUsd).toBeCloseTo(3.92);
    expect(result.projectedNetProfitUsd).toBeCloseTo(92.08);
  });
});

describe("profitability diagnostics panel", () => {
  it("shows missing total fees and unrun simulation rather than claiming settled profit", async () => {
    const { report } = fixture();
    const compare = vi
      .fn()
      .mockResolvedValue([
        { inputWeth: "0.5", outputWeth: "0.4998", estimatedNetAfterKnownCostsUsd: -0.6 },
      ]);
    render(<ProfitabilityForensicsPanel reports={[report]} onCompareSizes={compare} />);
    expect(screen.getByText("Profitability Forensics")).toBeInTheDocument();
    expect(screen.getByText(/Unknown · L1 data and operator fees/)).toBeInTheDocument();
    expect(screen.getByText("Not run / Not measured")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Compare smaller sizes (read only)" }));
    await waitFor(() => expect(compare).toHaveBeenCalledWith(report));
    expect(await screen.findByText(/Trading size is unchanged/)).toBeInTheDocument();
  });
});

it("labels reverse-cycle tokens and decimals in the forensic report", () => {
  const { quote, context } = fixture();
  const btc = "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf" as Address;
  const reversePath = { tokens: [weth, btc, usdc, weth], fees: [100, 500, 100] } as const;
  const reversed: LiveBotQuotes = {
    ...quote,
    midAsset: { symbol: "cbBTC", address: btc, decimals: 8 },
    triangularPath: reversePath,
    triangularTerminalWei: parseEther("0.251"),
    intermediateAmounts: [
      parseEther("0.25"),
      parseUnits("0.01", 8),
      parseUnits("501", 6),
      parseEther("0.251"),
    ],
    diagnostics: {
      ...quote.diagnostics,
      direction: "WETH_MID_USDC_WETH",
      referenceProbeUsdc: "none; size-matched",
      paths: [{ path: reversePath, amountOut: parseEther("0.251") }],
    },
  };
  const report = buildProfitabilityReport(reversed, context, venues, null, 0.1, 50);
  expect(report.route).toBe("WETH → cbBTC → USDC → WETH");
  expect(report.legs[0]?.amountOut).toBe("0.01");
  expect(report.legs[1]?.amountIn).toBe("0.01");
  expect(report.legs[1]?.amountOut).toBe("501");
});
