import { describe, expect, it } from "vitest";

import {
  borrowerRiskPolicy,
  evaluateCandidate,
  evaluateOpportunity,
  healthFactor,
  liquidationProfit,
  maxInclusionBid,
  observePosition,
  positionHealth,
  requiredCollateral,
  requiredRepayment,
  riskDecision,
  seizedCollateral,
  simulateLiquidation,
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

// Ported from liquidation_capture_reference_project/tests (same fixture: 40 ETH @ $2,500, LT 0.80,
// 82,000 USDC debt, snapshot at block 100).
describe("reference pipeline", () => {
  const eth = { symbol: "ETH", amount: 40, priceUsd: 2500, liquidationThreshold: 0.8 };
  const usdc = (amount: number) => ({ symbol: "USDC", amount, priceUsd: 1 });
  const position = positionHealth([eth], [usdc(82_000)]);
  const fullCosts = { flashFeeUsd: 10, gasUsd: 45, swapCostUsd: 80, otherCostUsd: 5 };

  it("computes per-asset health (test_health_factor)", () => {
    expect(position.healthFactor).toBeCloseTo(80_000 / 82_000, 12);
    expect(position).toMatchObject({ weightedCollateralUsd: 80_000, debtUsd: 82_000 });
    expect(positionHealth([eth], []).healthFactor).toBe(Infinity);
  });

  it("gates candidates in the monitor (test_candidate, test_stale_rejected, test_protocol_flag_rejects)", () => {
    expect(observePosition(position, 1)).toEqual({
      status: "candidate",
      reason: "potential candidate",
    });
    expect(observePosition(position, 1, true, 0)).toEqual({
      status: "ineligible",
      reason: "stale or future snapshot",
    });
    expect(observePosition(position, -1).status).toBe("ineligible");
    expect(observePosition(position, 0, false)).toEqual({
      status: "ineligible",
      reason: "adapter eligibility rejected",
    });
    expect(observePosition(positionHealth([eth], [usdc(50_000)]), 0)).toEqual({
      status: "healthy",
      reason: "HF >= 1",
    });
    expect(observePosition(positionHealth([eth], []), 0)).toEqual({
      status: "healthy",
      reason: "no debt",
    });
  });

  it("simulates with a realization haircut (test_profit_math, test_haircut_reduces_value)", () => {
    const r = simulateLiquidation(position.debtUsd, {
      repayUsd: 10_000,
      bonusRate: 0.05,
      ...fullCosts,
    });
    expect(r).toMatchObject({
      assumptionsValid: true,
      nominalSeizedUsd: 10_500,
      totalCostsUsd: 140,
    });
    expect(r.estimatedNetUsd).toBeCloseTo(360, 9);
    const cut = simulateLiquidation(position.debtUsd, {
      repayUsd: 10_000,
      bonusRate: 0.05,
      realizationHaircut: 0.02,
    });
    expect(cut.realizedCollateralUsd).toBeLessThan(r.realizedCollateralUsd);
  });

  it("rejects invalid inputs (test_repay_over_debt_invalid)", () => {
    expect(
      simulateLiquidation(position.debtUsd, { repayUsd: 90_000, bonusRate: 0.05 }).assumptionsValid
    ).toBe(false);
    expect(
      simulateLiquidation(position.debtUsd, { repayUsd: 1_000, bonusRate: 1.5 }).assumptionsValid
    ).toBe(false);
    expect(
      simulateLiquidation(position.debtUsd, {
        repayUsd: 1_000,
        bonusRate: 0.05,
        realizationHaircut: 1,
      }).assumptionsValid
    ).toBe(false);
    expect(
      simulateLiquidation(position.debtUsd, { repayUsd: 1_000, bonusRate: 0.05, gasUsd: -1 })
        .assumptionsValid
    ).toBe(false);
    expect(
      riskDecision(simulateLiquidation(position.debtUsd, { repayUsd: 0, bonusRate: 0.05 })).reason
    ).toBe("invalid simulation inputs");
  });

  it("approves for paper evaluation only and enforces the repay cap (test_risk_approval_is_paper_only, test_repay_cap)", () => {
    const sim = simulateLiquidation(position.debtUsd, {
      repayUsd: 10_000,
      bonusRate: 0.05,
      ...fullCosts,
    });
    const ok = riskDecision(sim, 100, 50_000);
    expect(ok.approvedForPaperEvaluation).toBe(true);
    expect(ok.reason).toContain("not execution authorization");
    const big = simulateLiquidation(position.debtUsd, { repayUsd: 40_000, bonusRate: 0.05 });
    expect(riskDecision(big, 1, 30_000)).toEqual({
      approvedForPaperEvaluation: false,
      reason: "repay exceeds configured cap",
    });
    expect(riskDecision(sim, 1_000).reason).toBe("profit below threshold");
  });

  it("runs the whole service and skips simulation for non-candidates (test_pipeline, test_healthy_position_skips_simulation)", () => {
    const r = evaluateCandidate(position, 1, {
      repayUsd: 41_000,
      bonusRate: 0.05,
      flashFeeUsd: 10,
      gasUsd: 40,
      swapCostUsd: 50,
    });
    expect(r.simulation).not.toBeNull();
    expect(r.decision).not.toBeNull();
    const healthy = evaluateCandidate(positionHealth([eth], [usdc(50_000)]), 0, {
      repayUsd: 1_000,
      bonusRate: 0.05,
    });
    expect(healthy).toEqual({
      observation: { status: "healthy", reason: "HF >= 1" },
      simulation: null,
      decision: null,
    });
  });
});
