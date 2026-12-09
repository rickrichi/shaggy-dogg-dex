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

// ── Reference-project pipeline: positions, monitor gate, simulator, risk engine ──────────────────
// Ported from the liquidation_capture_reference_project (models.py, monitor.py, simulator.py,
// risk.py, service.py). Paper evaluation only: approval is never execution authorization.

export interface CollateralAsset {
  symbol: string;
  amount: number;
  priceUsd: number;
  /** Fraction, e.g. 0.8. */
  liquidationThreshold: number;
}

export interface DebtAsset {
  symbol: string;
  amount: number;
  priceUsd: number;
}

export interface PositionHealth {
  weightedCollateralUsd: number;
  debtUsd: number;
  healthFactor: number;
}

/** Per-asset HF: Σ(amount·price·LT) / Σ(amount·price). */
export function positionHealth(collateral: CollateralAsset[], debt: DebtAsset[]): PositionHealth {
  const weightedCollateralUsd = collateral.reduce(
    (sum, c) => sum + c.amount * c.priceUsd * c.liquidationThreshold,
    0
  );
  const debtUsd = debt.reduce((sum, d) => sum + d.amount * d.priceUsd, 0);
  return {
    weightedCollateralUsd,
    debtUsd,
    healthFactor: debtUsd <= 0 ? Infinity : weightedCollateralUsd / debtUsd,
  };
}

export type CandidateStatus = "healthy" | "ineligible" | "candidate";

export interface Observation {
  status: CandidateStatus;
  reason: string;
}

/**
 * Monitor gate: a stale or future snapshot, no debt, HF ≥ 1 or a protocol eligibility rejection
 * never becomes a candidate (monitor.py).
 */
export function observePosition(
  health: PositionHealth,
  snapshotAgeBlocks: number,
  protocolEligible = true,
  maxSnapshotAgeBlocks = 3
): Observation {
  if (!(snapshotAgeBlocks >= 0) || snapshotAgeBlocks > maxSnapshotAgeBlocks)
    return { status: "ineligible", reason: "stale or future snapshot" };
  if (health.debtUsd <= 0) return { status: "healthy", reason: "no debt" };
  if (health.healthFactor >= 1) return { status: "healthy", reason: "HF >= 1" };
  if (!protocolEligible) return { status: "ineligible", reason: "adapter eligibility rejected" };
  return { status: "candidate", reason: "potential candidate" };
}

export interface SimulationInput {
  repayUsd: number;
  /** Fraction, 0–1. */
  bonusRate: number;
  /** Share of nominal seized value lost converting collateral, 0 ≤ h < 1. */
  realizationHaircut?: number;
  flashFeeUsd?: number;
  gasUsd?: number;
  swapCostUsd?: number;
  otherCostUsd?: number;
}

export interface SimulationResult {
  repayUsd: number;
  nominalSeizedUsd: number;
  realizedCollateralUsd: number;
  totalCostsUsd: number;
  estimatedNetUsd: number;
  assumptionsValid: boolean;
}

/** Haircut model: realized = R·(1 + b)·(1 − h); net = realized − R − costs (simulator.py). */
export function simulateLiquidation(debtUsd: number, inp: SimulationInput): SimulationResult {
  const haircut = inp.realizationHaircut ?? 0;
  const costs = [
    inp.flashFeeUsd ?? 0,
    inp.gasUsd ?? 0,
    inp.swapCostUsd ?? 0,
    inp.otherCostUsd ?? 0,
  ];
  const valid =
    inp.repayUsd > 0 &&
    inp.repayUsd <= debtUsd &&
    inp.bonusRate >= 0 &&
    inp.bonusRate <= 1 &&
    haircut >= 0 &&
    haircut < 1 &&
    costs.every((c) => c >= 0);
  const nominalSeizedUsd = valid ? inp.repayUsd * (1 + inp.bonusRate) : 0;
  const realizedCollateralUsd = nominalSeizedUsd * (1 - haircut);
  const totalCostsUsd = costs.reduce((a, b) => a + b, 0);
  return {
    repayUsd: inp.repayUsd,
    nominalSeizedUsd,
    realizedCollateralUsd,
    totalCostsUsd,
    estimatedNetUsd: realizedCollateralUsd - inp.repayUsd - totalCostsUsd,
    assumptionsValid: valid,
  };
}

export interface RiskDecision {
  approvedForPaperEvaluation: boolean;
  reason: string;
}

/** Offline risk gate: valid inputs, repay under the cap, net at or above the minimum (risk.py). */
export function riskDecision(
  sim: SimulationResult,
  minimumProfitUsd = 100,
  maxRepayUsd = 50_000
): RiskDecision {
  if (!sim.assumptionsValid)
    return { approvedForPaperEvaluation: false, reason: "invalid simulation inputs" };
  if (sim.repayUsd > maxRepayUsd)
    return { approvedForPaperEvaluation: false, reason: "repay exceeds configured cap" };
  if (sim.estimatedNetUsd < minimumProfitUsd)
    return { approvedForPaperEvaluation: false, reason: "profit below threshold" };
  return {
    approvedForPaperEvaluation: true,
    reason: "passes offline risk gates; not execution authorization",
  };
}

export interface CandidateEvaluation {
  observation: Observation;
  simulation: SimulationResult | null;
  decision: RiskDecision | null;
}

/** Monitor → simulate → risk; a non-candidate is never simulated (service.py). */
export function evaluateCandidate(
  health: PositionHealth,
  snapshotAgeBlocks: number,
  inp: SimulationInput,
  opts: {
    protocolEligible?: boolean;
    maxSnapshotAgeBlocks?: number;
    minimumProfitUsd?: number;
    maxRepayUsd?: number;
  } = {}
): CandidateEvaluation {
  const observation = observePosition(
    health,
    snapshotAgeBlocks,
    opts.protocolEligible ?? true,
    opts.maxSnapshotAgeBlocks ?? 3
  );
  if (observation.status !== "candidate") return { observation, simulation: null, decision: null };
  const simulation = simulateLiquidation(health.debtUsd, inp);
  return {
    observation,
    simulation,
    decision: riskDecision(simulation, opts.minimumProfitUsd ?? 100, opts.maxRepayUsd ?? 50_000),
  };
}
