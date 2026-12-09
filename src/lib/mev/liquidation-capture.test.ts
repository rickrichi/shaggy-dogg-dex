import { describe, expect, it } from "vitest";

import {
  borrowerRiskPolicy,
  evaluateOpportunity,
  healthFactor,
  liquidationProfit,
  maxInclusionBid,
  requiredCollateral,
  requiredRepayment,
  seizedCollateral,
} from "./liquidation-capture";

// The manual's own worked examples and §3.2 unit tests.
describe("liquidation capture math", () => {
  it("computes the health factor (§1.2, §3.2)", () => {
    expect(healthFactor([{ valueUsd: 100_000, liquidationThreshold: 0.8 }], [80_000])).toBe(1);
    expect(healthFactor([{ valueUsd: 100_000, liquidationThreshold: 0.8 }], [82_000])).toBeCloseTo(
      0.97561,
      5
    );
    expect(healthFactor([{ valueUsd: 1, liquidationThreshold: 0.8 }], [])).toBe(Infinity);
    expect(
      healthFactor(
        [
          { valueUsd: 50_000, liquidationThreshold: 0.8 },
          { valueUsd: 50_000, liquidationThreshold: 0.7 },
        ],
        [40_000, 35_000]
      )
    ).toBeCloseTo(1, 10);
  });

  it("prices seized collateral and net profit (§1.4, §3.2)", () => {
    expect(seizedCollateral(10_000, 0.05)).toBeCloseTo(10_500, 9);
    expect(
      liquidationProfit({
        collateralRealizedUsd: 10_480,
        debtRepaidUsd: 10_000,
        flashFeeUsd: 10,
        gasUsd: 45,
        swapCostUsd: 80,
        otherCostsUsd: 5,
      })
    ).toBe(340);
  });

  it("bounds the inclusion bid (§1.6)", () => {
    expect(maxInclusionBid(500, 100, 150)).toBe(250);
    expect(maxInclusionBid(200, 100, 150)).toBe(0);
  });

  it("runs the unified decision engine (§3.1, §3.2)", () => {
    expect(
      evaluateOpportunity({
        healthFactor: 0.97,
        debtValueUsd: 10_000,
        liquidationBonus: 0.05,
        gasUsd: 40,
        flashFeeUsd: 10,
        swapCostUsd: 60,
        riskReserveUsd: 50,
      })
    ).toEqual({
      execute: true,
      grossSurplusUsd: 500,
      totalCostsUsd: 160,
      netProfitUsd: 340,
      reason: "Profitable under assumptions",
    });
    const thin = evaluateOpportunity(
      {
        healthFactor: 0.98,
        debtValueUsd: 1_000,
        liquidationBonus: 0.02,
        gasUsd: 40,
        flashFeeUsd: 10,
        swapCostUsd: 20,
        riskReserveUsd: 50,
      },
      100
    );
    expect(thin).toMatchObject({ execute: false, reason: "Insufficient margin" });
    expect(
      evaluateOpportunity({
        healthFactor: 1,
        debtValueUsd: 10_000,
        liquidationBonus: 0.05,
        gasUsd: 0,
        flashFeeUsd: 0,
        swapCostUsd: 0,
        riskReserveUsd: 0,
      })
    ).toEqual({ execute: false, reason: "Not liquidatable" });
  });

  it("sizes borrower protection (§2.3, §3.2)", () => {
    expect(requiredRepayment(100_000, 0.8, 82_000, 1.2)).toBeCloseTo(15_333.333333, 2);
    expect(requiredRepayment(100_000, 0.8, 10_000, 1.2)).toBe(0);
    expect(requiredCollateral(100_000, 0.8, 82_000, 1.2)).toBeCloseTo(23_000, 6);
    expect(() => requiredRepayment(1, 0.8, 1, 0)).toThrow(RangeError);
    expect(borrowerRiskPolicy(1.1)).toBe("EMERGENCY_REPAY_OR_ADD_COLLATERAL");
    expect(borrowerRiskPolicy(1.2)).toBe("EMERGENCY_REPAY_OR_ADD_COLLATERAL");
    expect(borrowerRiskPolicy(1.4)).toBe("ALERT_AND_PREPARE_REBALANCE");
    expect(borrowerRiskPolicy(2)).toBe("NORMAL_MONITORING");
  });
});
