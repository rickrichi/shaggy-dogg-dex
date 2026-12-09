// Liquidation-capture math from the "Liquidation Capture: Technical Manual" (§1.2–1.6, 2.3, 3.1).
// Simplified USD models for reasoning about a candidate. The bots themselves use protocol-native
// balances, oracle prices and fork simulation; these figures are never a substitute for that.

export interface CollateralLeg {
  valueUsd: number;
  /** Liquidation threshold as a fraction, e.g. 0.8. */
  liquidationThreshold: number;
}

/** HF = Σ(Cᵢ·Pᵢ·LTᵢ) / Σ(Dⱼ·Qⱼ); Infinity with no debt (§1.2). */
export function healthFactor(collateral: CollateralLeg[], debtUsd: number[]): number {
  const weighted = collateral.reduce((sum, c) => sum + c.valueUsd * c.liquidationThreshold, 0);
  const debt = debtUsd.reduce((sum, d) => sum + d, 0);
  return debt <= 0 ? Infinity : weighted / debt;
}

/** Nominal collateral seized for a repayment R at bonus b: S = R·(1 + b) (§1.4). */
export const seizedCollateral = (repaidUsd: number, bonus: number) => repaidUsd * (1 + bonus);

export interface ProfitInputs {
  collateralRealizedUsd: number;
  debtRepaidUsd: number;
  flashFeeUsd: number;
  gasUsd: number;
  /** DEX slippage and trading fees. */
  swapCostUsd: number;
  otherCostsUsd?: number;
}

/** Π = S_realized − R − F − G − L − C (§1.4). */
export function liquidationProfit(p: ProfitInputs): number {
  return (
    p.collateralRealizedUsd -
    p.debtRepaidUsd -
    p.flashFeeUsd -
    p.gasUsd -
    p.swapCostUsd -
    (p.otherCostsUsd ?? 0)
  );
}

/**
 * Upper bound on extra inclusion cost: B_max = E[Π] − R_execution − Π_min (§1.6). A ceiling under
 * the stated assumptions, never a recommended bid; floored at 0.
 */
export const maxInclusionBid = (
  expectedProfitUsd: number,
  executionRiskReserveUsd: number,
  minProfitUsd: number
) => Math.max(0, expectedProfitUsd - executionRiskReserveUsd - minProfitUsd);

export interface Opportunity {
  healthFactor: number;
  debtValueUsd: number;
  /** Liquidation bonus as a fraction, e.g. 0.05. */
  liquidationBonus: number;
  gasUsd: number;
  flashFeeUsd: number;
  swapCostUsd: number;
  riskReserveUsd: number;
}

export type Evaluation =
  | { execute: false; reason: "Not liquidatable" }
  | {
      execute: boolean;
      grossSurplusUsd: number;
      totalCostsUsd: number;
      netProfitUsd: number;
      reason: "Profitable under assumptions" | "Insufficient margin";
    };

/** Unified decision engine (§3.1): assumes the full bonus on the whole debt is realized. */
export function evaluateOpportunity(o: Opportunity, minProfitUsd = 100): Evaluation {
  if (o.healthFactor >= 1) return { execute: false, reason: "Not liquidatable" };
  const grossSurplusUsd = o.debtValueUsd * o.liquidationBonus;
  const totalCostsUsd = o.gasUsd + o.flashFeeUsd + o.swapCostUsd + o.riskReserveUsd;
  const netProfitUsd = grossSurplusUsd - totalCostsUsd;
  const execute = netProfitUsd >= minProfitUsd;
  return {
    execute,
    grossSurplusUsd,
    totalCostsUsd,
    netProfitUsd,
    reason: execute ? "Profitable under assumptions" : "Insufficient margin",
  };
}

/**
 * Debt to repay so HF reaches the target with collateral unchanged: r = D − C·LT / HF_target,
 * clamped to [0, D] (§2.3).
 */
export function requiredRepayment(
  collateralUsd: number,
  liquidationThreshold: number,
  debtUsd: number,
  targetHealthFactor: number
): number {
  if (!(targetHealthFactor > 0)) throw new RangeError("Target HF must be positive");
  const supportedDebt = (collateralUsd * liquidationThreshold) / targetHealthFactor;
  return Math.min(Math.max(0, debtUsd - supportedDebt), debtUsd);
}

/** Collateral to add so HF reaches the target with debt unchanged: a = HF_target·D / LT − C (§2.3). */
export function requiredCollateral(
  collateralUsd: number,
  liquidationThreshold: number,
  debtUsd: number,
  targetHealthFactor: number
): number {
  if (!(targetHealthFactor > 0)) throw new RangeError("Target HF must be positive");
  if (!(liquidationThreshold > 0)) throw new RangeError("Liquidation threshold must be positive");
  return Math.max(0, (targetHealthFactor * debtUsd) / liquidationThreshold - collateralUsd);
}

export type BorrowerAction =
  | "EMERGENCY_REPAY_OR_ADD_COLLATERAL"
  | "ALERT_AND_PREPARE_REBALANCE"
  | "NORMAL_MONITORING";

/** Borrower-protection policy (§2.3): emergency at HF ≤ 1.20, alert at HF ≤ 1.50 by default. */
export function borrowerRiskPolicy(hf: number, warning = 1.5, emergency = 1.2): BorrowerAction {
  if (hf <= emergency) return "EMERGENCY_REPAY_OR_ADD_COLLATERAL";
  if (hf <= warning) return "ALERT_AND_PREPARE_REBALANCE";
  return "NORMAL_MONITORING";
}
