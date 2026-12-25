// src/lib/amm/ai-arbitrage-bot.test.ts
import { parseUnits } from "viem";
import { describe, expect, it } from "vitest";

import {
  AiArbitrageBotEngine,
  type BotConfig,
  type MarketSnapshot,
  recordArbitrageSubmission,
} from "./ai-arbitrage-bot";

describe("AiArbitrageBotEngine - Anti-Loss & Auto-Pilot Rules", () => {
  const defaultConfig: BotConfig = {
    minNetProfitUsd: 50.0,
    maxSlippageBps: 20, // 0.2%
    maxGasCeilingGwei: 0.05,
    strategies: {
      triangular: true,
      crossDex: true,
      flashLoan: true,
    },
    tradeCapitalEth: 5.0,
    flashBorrowUsdc: 100_000,
    vipTier: 3, // Gold VIP (50% fee discount)
  };

  const baseMarket: MarketSnapshot = {
    wethUsdcPrice: 3450.0,
    usdcMidRate: 1.002,
    midWethRate: 1 / 3445.0,
    uniswapEthPrice: 3450.0,
    aerodromeEthPrice: 3452.0,
    currentGasGwei: 0.005,
    timestamp: 1790853000000,
  };

  it.each([
    {
      asset: "USDC" as const,
      decimals: 6,
      amount: "10000",
      output: "10100",
      premium: "4",
      price: 1,
    },
    {
      asset: "WETH" as const,
      decimals: 18,
      amount: "2",
      output: "2.05",
      premium: "0.001",
      price: 2000,
    },
  ])(
    "screens the quoted $asset size, output and premium in USD",
    ({ asset, decimals, amount, output, premium, price }) => {
      const flashOnly = {
        ...defaultConfig,
        strategies: { triangular: false, crossDex: false, flashLoan: true },
      };
      const evaluation = AiArbitrageBotEngine.evaluateMarketOpportunity(flashOnly, {
        ...baseMarket,
        wethUsdcPrice: 2000,
        gasCostUsd: { triangular: 0, crossDex: 0, flashLoan: 2 },
        flashQuote: {
          asset,
          principal: parseUnits(amount, decimals),
          amountOut: parseUnits(output, decimals),
          premium: parseUnits(premium, decimals),
        },
      });
      expect(evaluation.qualified).toBe(true);
      expect(evaluation.executionPlan?.inputAsset).toBe(asset);
      expect(evaluation.executionPlan?.inputAmount).toBe(
        `${Number(amount).toLocaleString()} ${asset}`
      );
      expect(evaluation.breakdown?.grossProfitUsd).toBeCloseTo(100);
      expect(evaluation.breakdown?.flashLoanFeeUsd).toBeCloseTo(Number(premium) * price);
      expect(evaluation.projectedNetProfitUsd).toBeCloseTo(100 - Number(premium) * price - 2);
      expect(
        AiArbitrageBotEngine.evaluateMarketOpportunity(flashOnly, {
          ...baseMarket,
          flashQuote: null,
        })
      ).toMatchObject({
        qualified: false,
        summary: "No current flash route quote",
      });
    }
  );

  it("counts projected profit only after the wallet returns a transaction hash", () => {
    const initial = {
      scansCount: 6,
      opportunitiesDetected: 2,
      submittedTransactions: 0,
      projectedProfitUsd: 0,
    };
    expect(recordArbitrageSubmission(initial, undefined, 20)).toBe(initial);
    expect(recordArbitrageSubmission(initial, "0x1234", 20)).toEqual({
      ...initial,
      submittedTransactions: 1,
      projectedProfitUsd: 20,
    });
  });

  it("strictly rejects execution when Base gas price exceeds safety ceiling", () => {
    const highGasMarket: MarketSnapshot = {
      ...baseMarket,
      currentGasGwei: 0.12, // Exceeds ceiling 0.05
    };

    const evaluation = AiArbitrageBotEngine.evaluateMarketOpportunity(defaultConfig, highGasMarket);

    expect(evaluation.qualified).toBe(false);
    expect(evaluation.disqualificationReason).toContain("exceeds max ceiling");
  });

  it("strictly rejects execution when net profit is negative or zero (Anti-Loss Rule)", () => {
    // Highly unfavorable rates where fees eat up the whole margin
    const negativeMarket: MarketSnapshot = {
      ...baseMarket,
      usdcMidRate: 0.999, // Inverted
      midWethRate: 1 / 3460.0, // Inverted
      aerodromeEthPrice: 3450.0, // Zero spread
    };

    const evaluation = AiArbitrageBotEngine.evaluateMarketOpportunity(
      defaultConfig,
      negativeMarket
    );

    expect(evaluation.qualified).toBe(false);
    expect(evaluation.disqualificationReason).toContain("Anti-Loss Guard prevented transaction");
  });

  it("rejects execution when net profit is positive but below user target threshold", () => {
    const modestMarket: MarketSnapshot = {
      ...baseMarket,
      aerodromeEthPrice: 3485.0, // Yields ~$71 net profit, which is positive but below $500 target
    };

    const evaluation = AiArbitrageBotEngine.evaluateMarketOpportunity(
      { ...defaultConfig, minNetProfitUsd: 500.0 }, // Target $500
      modestMarket
    );

    expect(evaluation.qualified).toBe(false);
    expect(evaluation.disqualificationReason).toContain("below your minimum target");
  });

  it("qualifies opportunity for auto-execution when profit clears threshold and all anti-loss gates", () => {
    const wideSpreadMarket: MarketSnapshot = {
      ...baseMarket,
      uniswapEthPrice: 3400.0,
      aerodromeEthPrice: 3550.0, // Large $150 spread!
    };

    const evaluation = AiArbitrageBotEngine.evaluateMarketOpportunity(
      defaultConfig,
      wideSpreadMarket
    );

    expect(evaluation.qualified).toBe(true);
    expect(evaluation.projectedNetProfitUsd).toBeGreaterThan(defaultConfig.minNetProfitUsd);
    expect(evaluation.executionPlan).toBeDefined();
    expect(evaluation.simulationStatus).toBe("NOT_RUN");
    expect(evaluation.confidenceScore).toBeGreaterThanOrEqual(95);
  });
});

it("uses the selected reverse-cycle principal and route instead of the maximum capital model", () => {
  const config: BotConfig = {
    minNetProfitUsd: 0.1,
    maxSlippageBps: 50,
    maxGasCeilingGwei: 0.01,
    strategies: { triangular: true, crossDex: false, flashLoan: false },
    tradeCapitalEth: 1,
    flashBorrowUsdc: 0,
    vipTier: 0,
  };
  const market: MarketSnapshot = {
    wethUsdcPrice: 0,
    usdcMidRate: 0,
    midWethRate: 0,
    uniswapEthPrice: 0,
    aerodromeEthPrice: 0,
    valuationEthUsd: 2000,
    currentGasGwei: 0.006,
    timestamp: Date.now(),
    gasCostUsd: { triangular: 0.01, crossDex: 0, flashLoan: 0 },
    triangularQuote: {
      principal: parseUnits("0.25", 18),
      amountOut: parseUnits("0.251", 18),
      route: "WETH->cbBTC->USDC->WETH",
    },
  };
  const result = AiArbitrageBotEngine.evaluateMarketOpportunity(config, market);
  expect(result.qualified).toBe(true);
  expect(result.projectedNetProfitUsd).toBeCloseTo(1.99);
  expect(result.executionPlan?.inputAmount).toBe("0.25 ETH");
  expect(result.summary).toContain("WETH ➔ cbBTC ➔ USDC ➔ WETH");

  // Funded by a flash loan: Aave's fee comes off the profit and the flash router runs the trade.
  const borrowed = AiArbitrageBotEngine.evaluateMarketOpportunity(config, {
    ...market,
    triangularQuote: { ...market.triangularQuote!, premium: parseUnits("0.000125", 18) },
  });
  expect(borrowed.projectedNetProfitUsd).toBeCloseTo(1.74);
  expect(borrowed.breakdown?.flashLoanFeeUsd).toBeCloseTo(0.25);
  expect(borrowed.executionPlan?.action).toBe("executeGenericArbitrage");
  expect(borrowed.summary).toContain("(0.25 WETH borrowed)");
});

it.each([NaN, Infinity, -1])("holds an invalid profit target %s", (minNetProfitUsd) => {
  const config: BotConfig = {
    minNetProfitUsd,
    maxSlippageBps: 50,
    maxGasCeilingGwei: 0.01,
    strategies: { triangular: true, crossDex: false, flashLoan: false },
    tradeCapitalEth: 1,
    flashBorrowUsdc: 0,
    vipTier: 0,
  };
  const market: MarketSnapshot = {
    wethUsdcPrice: 2000,
    usdcMidRate: 1,
    midWethRate: 0.001,
    uniswapEthPrice: 0,
    aerodromeEthPrice: 0,
    currentGasGwei: 0.006,
    timestamp: Date.now(),
  };
  expect(AiArbitrageBotEngine.evaluateMarketOpportunity(config, market).qualified).toBe(false);
});
