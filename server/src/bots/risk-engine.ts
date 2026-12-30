// server/src/bots/risk-engine.ts
// Strictly advisory, shadow-only MEV risk monitoring, circuit-breaker state machine,
// and drawdown-constrained Fractional Kelly sizing.
//
// STRUCTURAL ISOLATION GUARANTEE:
// - Zero imports of wallet/signing, private keys, transaction submission, RPC writes,
//   child_process, or mev-authority configuration paths.
// - Pure deterministic computation only. Cannot execute transactions or override
//   mev-authority hard execution limits (dailyLossLimitWei, maxConsecutiveFailures,
//   maxBribeWei, minNetWei) or on-chain AtomicFlashArbitrageRouter safeguards.

export type CircuitBreakerType =
  | 'win_rate'
  | 'drawdown'
  | 'gas_cost'
  | 'consecutive_failures'
  | 'volatility_spike'
  | 'execution_failures'
  | 'anomalous_slippage'

export type CircuitBreakerState = 'closed' | 'open' | 'half_open'
export type RiskDataQuality = 'OK' | 'INSUFFICIENT_DATA' | 'STALE_DATA'
export type MarketRegime =
  | 'bull_low_vol'
  | 'bull_high_vol'
  | 'sideways'
  | 'bear_low_vol'
  | 'bear_high_vol'

export const ALL_CIRCUIT_BREAKER_TYPES: readonly CircuitBreakerType[] = [
  'win_rate',
  'drawdown',
  'gas_cost',
  'consecutive_failures',
  'volatility_spike',
  'execution_failures',
  'anomalous_slippage',
] as const

export const REGIME_MULTIPLIERS: Readonly<Record<MarketRegime, number>> = {
  bull_low_vol: 1.2,
  bull_high_vol: 1.0,
  sideways: 0.8,
  bear_low_vol: 0.6,
  bear_high_vol: 0.3,
}

// 99th-percentile Gaussian z-score for VaR drawdown approximation (matches Python intelligence.py)
export const DRAWDOWN_VAR_Z = 2.33

export interface CircuitBreakerThresholds {
  minWinRate: number // default 0.40
  maxDrawdownPct: number // default 0.15
  maxGasCostRatio: number // default 0.40
  maxConsecutiveFailures: number // default 5
  maxVolatilitySpike: number // default 3.0
  maxSlippageDeviationBps: number // default 50 bps
  maxFailureBurstRate: number // default 0.80 (over 15m window)
  winRateWindow: number // default 20
  failureBurstWindowMs: number // default 15 * 60_000
  recoveryTestTrades: number // default 3
  recoveryMinSuccessRate: number // default 0.67
  initialEquityReferenceUsd: number // baseline equity floor for drawdown calculation
}

export const DEFAULT_BREAKER_THRESHOLDS: CircuitBreakerThresholds = {
  minWinRate: 0.4,
  maxDrawdownPct: 0.15,
  maxGasCostRatio: 0.4,
  maxConsecutiveFailures: 5,
  maxVolatilitySpike: 3.0,
  maxSlippageDeviationBps: 50,
  maxFailureBurstRate: 0.8,
  winRateWindow: 20,
  failureBurstWindowMs: 15 * 60_000,
  recoveryTestTrades: 3,
  recoveryMinSuccessRate: 0.67,
  initialEquityReferenceUsd: 1_000,
}

export interface TradeOutcomeRecord {
  id: string
  timestamp: string
  timestamp_ms: number
  bot_id: string
  symbol: string
  attempted: boolean
  landed: boolean
  profit_usd: number
  gas_cost_usd: number
  actual_slippage_bps: number
  expected_slippage_bps: number
  metadata?: Record<string, unknown>
}

export interface CircuitBreakerRow {
  breaker_type: CircuitBreakerType
  state: CircuitBreakerState
  triggered_at: string | null
  trigger_reason: string | null
  trigger_value: number | null
  threshold_value: number | null
  recovery_attempts: number
  last_reset_at: string | null
  updated_at: string
}

export interface ShadowKellyInput {
  edge: number
  variance: number
  sampleCount: number
  kellyFraction?: number
  maxDrawdownPct?: number
  regime?: MarketRegime
  hardMaxPositionPct: number
  hardMaxTotalExposurePct: number
  dataAgeMs?: number | null
  maxDataAgeMs?: number
  now?: Date
}

export interface ShadowKellyRecommendation {
  mode: 'shadow'
  executionAuthority: false
  cannotOverrideExecution: true
  timestamp: string
  dataQuality: RiskDataQuality
  rawFractionalKelly: number
  drawdownAdjustedKelly: number
  regimeMultiplier: number
  hardCapFraction: number
  recommendedFraction: number
  clampedByHardCap: boolean
  clampedByDrawdown: boolean
  explanation: string
}

export interface RiskObservabilityMetrics {
  sampleCount: number
  attemptedCount: number
  landedCount: number
  landingRate: number | null
  failureBurstCount: number
  failureBurstRate: number | null
  consecutiveFailures: number
  gasToProfitRatio: number | null
  totalProfitUsd: number
  totalGasUsd: number
  peakBalanceUsd: number
  currentBalanceUsd: number
  drawdownPct: number
  meanSlippageDeviationBps: number | null
  maxSlippageDeviationBps: number | null
  latestOutcomeAt: string | null
}

export interface ShadowRiskEvaluation {
  mode: 'shadow'
  executionAuthority: false
  cannotOverrideExecution: true
  timestamp: string
  dataQuality: RiskDataQuality
  advisoryTradingAllowed: boolean
  openBreakerCount: number
  halfOpenBreakerCount: number
  metrics: RiskObservabilityMetrics
  breakers: CircuitBreakerRow[]
  advisoryKelly: ShadowKellyRecommendation
  explanation: string
}

/**
 * Advisory Fractional Kelly sizing: f = clamp(fraction * (edge / variance), 0, 1).
 * Matches Python `app/intelligence.py::fractional_kelly` within 1e-9.
 */
export function computeFractionalKelly(edge: number, variance: number, fraction = 0.25): number {
  if (
    !Number.isFinite(edge) ||
    !Number.isFinite(variance) ||
    !Number.isFinite(fraction) ||
    edge <= 0 ||
    variance <= 0 ||
    fraction <= 0
  ) {
    return 0
  }
  const fullKelly = edge / variance
  return Math.max(0, Math.min(1, fraction * fullKelly))
}

/**
 * Advisory drawdown-constrained Fractional Kelly strictly clamped to `hardCapFraction`.
 * Matches Python `app/intelligence.py::kelly_with_drawdown` within 1e-9.
 */
export function computeKellyWithDrawdown(
  edge: number,
  variance: number,
  opts: {
    maxDrawdown?: number
    kellyFraction?: number
    hardCapFraction?: number
  } = {},
): number {
  const maxDrawdown = opts.maxDrawdown ?? 0.2
  const kellyFraction = opts.kellyFraction ?? 0.25
  const hardCapFraction = opts.hardCapFraction ?? 1.0
  if (
    !Number.isFinite(maxDrawdown) ||
    maxDrawdown <= 0 ||
    !Number.isFinite(hardCapFraction) ||
    hardCapFraction <= 0
  ) {
    return 0
  }
  const base = computeFractionalKelly(edge, variance, kellyFraction)
  if (base <= 0) return 0
  const volatility = Math.sqrt(variance)
  const expectedDd = DRAWDOWN_VAR_Z * volatility * base
  const adjusted = expectedDd > maxDrawdown ? base * (maxDrawdown / expectedDd) : base
  return Math.max(0, Math.min(hardCapFraction, adjusted))
}

/**
 * Regime classification helper matching Python `app/intelligence.py::classify_regime`
 * for cross-language fixture verification.
 */
export function classifyRegimeFromSeries(
  prices: readonly number[],
  samplingIntervalSec: number,
  trendThreshold = 0.005,
  dailyVolThreshold = 0.015,
): { regime: MarketRegime; multiplier: number; trend: number; dailyVolatility: number } {
  const n = prices.length
  if (n < 4) {
    return {
      regime: 'sideways',
      multiplier: REGIME_MULTIPLIERS.sideways,
      trend: 0,
      dailyVolatility: 0,
    }
  }
  const mid = Math.floor(n / 2)
  let firstSum = 0
  for (let i = 0; i < mid; i++) firstSum += prices[i]!
  let secondSum = 0
  for (let i = mid; i < n; i++) secondSum += prices[i]!
  const firstMean = firstSum / mid
  const secondMean = secondSum / (n - mid)
  const trend = firstMean > 0 ? (secondMean - firstMean) / firstMean : 0

  const returns: number[] = []
  for (let i = 1; i < n; i++) {
    const prev = prices[i - 1]!
    const curr = prices[i]!
    if (prev > 0 && curr > 0 && Number.isFinite(prev) && Number.isFinite(curr)) {
      returns.push(Math.log(curr / prev))
    }
  }
  let barVol = 0
  if (returns.length >= 2) {
    const mean = returns.reduce((a, b) => a + b, 0) / returns.length
    const sq = returns.reduce((acc, r) => acc + (r - mean) ** 2, 0)
    barVol = Math.sqrt(sq / (returns.length - 1))
  }
  const interval = Math.max(1, samplingIntervalSec)
  const dailyVolatility = barVol * Math.sqrt(86_400 / interval)
  const isHighVol = dailyVolatility > dailyVolThreshold
  const isBull = trend > trendThreshold

  let regime: MarketRegime
  if (Math.abs(trend) < trendThreshold) {
    regime = 'sideways'
  } else if (isBull) {
    regime = isHighVol ? 'bull_high_vol' : 'bull_low_vol'
  } else {
    regime = isHighVol ? 'bear_high_vol' : 'bear_low_vol'
  }

  return {
    regime,
    multiplier: REGIME_MULTIPLIERS[regime],
    trend,
    dailyVolatility,
  }
}

/**
 * Produce an advisory-only shadow Kelly recommendation with explicit timestamp,
 * data-quality status, hard-cap enforcement, and human-readable explanation.
 */
export function computeShadowKellyRecommendation(
  input: ShadowKellyInput,
): ShadowKellyRecommendation {
  const now = input.now ?? new Date()
  const timestamp = now.toISOString()
  const kellyFraction = input.kellyFraction ?? 0.25
  const maxDrawdown = input.maxDrawdownPct ?? 0.15
  const regime = input.regime ?? 'sideways'
  const regimeMultiplier = REGIME_MULTIPLIERS[regime]
  const hardCapFraction = Math.max(
    0,
    Math.min(1, input.hardMaxPositionPct, input.hardMaxTotalExposurePct),
  )

  const maxAgeMs = input.maxDataAgeMs ?? 60 * 60_000
  if (input.dataAgeMs != null && input.dataAgeMs > maxAgeMs) {
    return {
      mode: 'shadow',
      executionAuthority: false,
      cannotOverrideExecution: true,
      timestamp,
      dataQuality: 'STALE_DATA',
      rawFractionalKelly: 0,
      drawdownAdjustedKelly: 0,
      regimeMultiplier,
      hardCapFraction,
      recommendedFraction: 0,
      clampedByHardCap: false,
      clampedByDrawdown: false,
      explanation: `Shadow Kelly withheld: outcome telemetry is stale (${Math.round(input.dataAgeMs / 1000)}s old > ${Math.round(maxAgeMs / 1000)}s limit). Advisory only.`,
    }
  }

  if (
    input.sampleCount < 10 ||
    !Number.isFinite(input.edge) ||
    !Number.isFinite(input.variance)
  ) {
    return {
      mode: 'shadow',
      executionAuthority: false,
      cannotOverrideExecution: true,
      timestamp,
      dataQuality: 'INSUFFICIENT_DATA',
      rawFractionalKelly: 0,
      drawdownAdjustedKelly: 0,
      regimeMultiplier,
      hardCapFraction,
      recommendedFraction: 0,
      clampedByHardCap: false,
      clampedByDrawdown: false,
      explanation: `Shadow Kelly withheld: need at least 10 valid outcome samples (have ${input.sampleCount}). Advisory only; existing hard caps remain authoritative.`,
    }
  }

  const rawFractionalKelly = computeFractionalKelly(input.edge, input.variance, kellyFraction)
  const drawdownAdjustedKelly = computeKellyWithDrawdown(input.edge, input.variance, {
    maxDrawdown,
    kellyFraction,
    hardCapFraction: 1.0,
  })
  const clampedByDrawdown = drawdownAdjustedKelly < rawFractionalKelly - 1e-12

  // Regime-scaled advisory size strictly clamped to hard cap (can NEVER exceed hard cap).
  const regimeScaled = drawdownAdjustedKelly * regimeMultiplier
  const recommendedFraction = Math.max(0, Math.min(hardCapFraction, regimeScaled))
  const clampedByHardCap = regimeScaled > hardCapFraction + 1e-12

  const parts: string[] = [
    `Shadow advisory ${(recommendedFraction * 100).toFixed(2)}% of reference capital`,
    `(raw ${(kellyFraction * 100).toFixed(0)}%-Kelly ${(rawFractionalKelly * 100).toFixed(2)}%, regime ${regime} ×${regimeMultiplier.toFixed(1)})`,
  ]
  if (input.edge <= 0) {
    parts.push('non-positive realized edge → 0% advisory allocation')
  }
  if (clampedByDrawdown) {
    parts.push(`drawdown-constrained to ${(maxDrawdown * 100).toFixed(1)}% VaR limit`)
  }
  if (clampedByHardCap) {
    parts.push(`clamped to hard risk cap ${(hardCapFraction * 100).toFixed(1)}%`)
  }
  parts.push('Advisory only — does not alter mev-authority bribes or execution sizing.')

  return {
    mode: 'shadow',
    executionAuthority: false,
    cannotOverrideExecution: true,
    timestamp,
    dataQuality: 'OK',
    rawFractionalKelly,
    drawdownAdjustedKelly,
    regimeMultiplier,
    hardCapFraction,
    recommendedFraction,
    clampedByHardCap,
    clampedByDrawdown,
    explanation: parts.join('; '),
  }
}

export function defaultBreakerRow(type: CircuitBreakerType, now = new Date()): CircuitBreakerRow {
  return {
    breaker_type: type,
    state: 'closed',
    triggered_at: null,
    trigger_reason: null,
    trigger_value: null,
    threshold_value: null,
    recovery_attempts: 0,
    last_reset_at: null,
    updated_at: now.toISOString(),
  }
}

/**
 * Compute all 6 observable MEV risk metrics and evaluate all 7 shadow circuit breakers
 * against chronological trade outcomes.
 */
export function evaluateShadowRisk(
  outcomesChronological: readonly TradeOutcomeRecord[],
  existingBreakers: ReadonlyMap<CircuitBreakerType, CircuitBreakerRow>,
  opts: {
    thresholds?: Partial<CircuitBreakerThresholds>
    hardMaxPositionPct: number
    hardMaxTotalExposurePct: number
    hardMaxDailyLossPct: number
    volatilityRatio?: number | null
    regime?: MarketRegime
    now?: Date
  },
): ShadowRiskEvaluation {
  const now = opts.now ?? new Date()
  const nowMs = now.getTime()
  const nowIso = now.toISOString()
  const cfg: CircuitBreakerThresholds = {
    ...DEFAULT_BREAKER_THRESHOLDS,
    ...opts.thresholds,
  }

  const outcomes = [...outcomesChronological].sort((a, b) => a.timestamp_ms - b.timestamp_ms)
  const sampleCount = outcomes.length
  const latestOutcome = outcomes.length > 0 ? outcomes[outcomes.length - 1]! : null
  const latestAgeMs = latestOutcome ? Math.max(0, nowMs - latestOutcome.timestamp_ms) : null

  const attemptedCount = outcomes.filter((o) => o.attempted).length
  const landedCount = outcomes.filter((o) => o.landed).length

  // Rolling win/landing rate over last `winRateWindow` attempted trades
  const attempted = outcomes.filter((o) => o.attempted)
  const recentWinWindow = attempted.slice(-cfg.winRateWindow)
  const landingRate =
    recentWinWindow.length > 0
      ? recentWinWindow.filter((o) => o.landed).length / recentWinWindow.length
      : null

  // Failure burst in trailing 15-minute window
  const burstCutoff = nowMs - cfg.failureBurstWindowMs
  const burstTrades = attempted.filter((o) => o.timestamp_ms >= burstCutoff)
  const failureBurstCount = burstTrades.filter((o) => !o.landed).length
  const failureBurstRate =
    burstTrades.length > 0 ? failureBurstCount / burstTrades.length : null

  // Consecutive trailing failures
  let consecutiveFailures = 0
  for (let i = attempted.length - 1; i >= 0; i--) {
    if (!attempted[i]!.landed) {
      consecutiveFailures++
    } else {
      break
    }
  }

  // Cumulative PnL, peak-to-trough drawdown, and gas-to-profit ratio
  let currentBalance = 0
  let peakBalance = 0
  let totalProfitUsd = 0
  let totalGasUsd = 0
  const netReturns: number[] = []
  const slippageDevs: number[] = []

  for (const o of outcomes) {
    totalProfitUsd += o.profit_usd
    totalGasUsd += o.gas_cost_usd
    const net = o.profit_usd - o.gas_cost_usd
    currentBalance += net
    if (currentBalance > peakBalance) peakBalance = currentBalance
    netReturns.push(net / cfg.initialEquityReferenceUsd)
    slippageDevs.push(o.actual_slippage_bps - o.expected_slippage_bps)
  }

  const equityBasis = Math.max(cfg.initialEquityReferenceUsd, cfg.initialEquityReferenceUsd + peakBalance)
  const drawdownAbs = Math.max(0, peakBalance - currentBalance)
  const drawdownPct = equityBasis > 0 ? drawdownAbs / equityBasis : 0

  // Gas-to-profit ratio over last 10 landed profitable trades
  const recentProfitable = outcomes
    .slice(-10)
    .filter((o) => o.landed && o.profit_usd > 0)
  const recentGrossProfit = recentProfitable.reduce((acc, o) => acc + o.profit_usd, 0)
  const recentGas = recentProfitable.reduce((acc, o) => acc + o.gas_cost_usd, 0)
  const gasToProfitRatio = recentGrossProfit > 0 ? recentGas / recentGrossProfit : null

  const meanSlippageDeviationBps =
    slippageDevs.length > 0
      ? slippageDevs.reduce((a, b) => a + b, 0) / slippageDevs.length
      : null
  const maxSlippageDeviationBps =
    slippageDevs.length > 0 ? Math.max(...slippageDevs.map((v) => Math.abs(v))) : null

  // Clone or initialize all 7 breakers
  const breakers = new Map<CircuitBreakerType, CircuitBreakerRow>()
  for (const type of ALL_CIRCUIT_BREAKER_TYPES) {
    const prev = existingBreakers.get(type)
    breakers.set(type, prev ? { ...prev } : defaultBreakerRow(type, now))
  }

  const trigger = (
    type: CircuitBreakerType,
    reason: string,
    value: number,
    threshold: number,
  ) => {
    const cur = breakers.get(type)!
    cur.state = 'open'
    cur.triggered_at = cur.triggered_at ?? nowIso
    cur.trigger_reason = reason
    cur.trigger_value = value
    cur.threshold_value = threshold
    cur.updated_at = nowIso
  }

  // Evaluate each breaker
  if (recentWinWindow.length >= cfg.winRateWindow && landingRate !== null && landingRate < cfg.minWinRate) {
    trigger(
      'win_rate',
      `Landing rate ${(landingRate * 100).toFixed(1)}% fell below ${(cfg.minWinRate * 100).toFixed(1)}% over last ${cfg.winRateWindow} attempts`,
      landingRate,
      cfg.minWinRate,
    )
  }

  if (drawdownPct > cfg.maxDrawdownPct) {
    trigger(
      'drawdown',
      `Peak-to-trough drawdown ${(drawdownPct * 100).toFixed(2)}% exceeded ${(cfg.maxDrawdownPct * 100).toFixed(1)}% threshold`,
      drawdownPct,
      cfg.maxDrawdownPct,
    )
  }

  if (recentProfitable.length >= 5 && gasToProfitRatio !== null && gasToProfitRatio > cfg.maxGasCostRatio) {
    trigger(
      'gas_cost',
      `Gas-to-profit ratio ${(gasToProfitRatio * 100).toFixed(1)}% exceeded ${(cfg.maxGasCostRatio * 100).toFixed(1)}% ceiling`,
      gasToProfitRatio,
      cfg.maxGasCostRatio,
    )
  }

  if (consecutiveFailures >= cfg.maxConsecutiveFailures) {
    trigger(
      'consecutive_failures',
      `${consecutiveFailures} consecutive non-landed attempts reached threshold ${cfg.maxConsecutiveFailures}`,
      consecutiveFailures,
      cfg.maxConsecutiveFailures,
    )
  }

  if (
    opts.volatilityRatio != null &&
    Number.isFinite(opts.volatilityRatio) &&
    opts.volatilityRatio > cfg.maxVolatilitySpike
  ) {
    trigger(
      'volatility_spike',
      `Volatility spike ${opts.volatilityRatio.toFixed(2)}x exceeded ${cfg.maxVolatilitySpike.toFixed(1)}x threshold`,
      opts.volatilityRatio,
      cfg.maxVolatilitySpike,
    )
  }

  if (
    burstTrades.length >= 5 &&
    failureBurstRate !== null &&
    failureBurstRate > cfg.maxFailureBurstRate
  ) {
    trigger(
      'execution_failures',
      `15-minute failure burst ${(failureBurstRate * 100).toFixed(1)}% (${failureBurstCount}/${burstTrades.length}) exceeded ${(cfg.maxFailureBurstRate * 100).toFixed(0)}%`,
      failureBurstRate,
      cfg.maxFailureBurstRate,
    )
  }

  if (
    latestOutcome &&
    Math.abs(latestOutcome.actual_slippage_bps - latestOutcome.expected_slippage_bps) >
      cfg.maxSlippageDeviationBps
  ) {
    const dev = Math.abs(latestOutcome.actual_slippage_bps - latestOutcome.expected_slippage_bps)
    trigger(
      'anomalous_slippage',
      `Observed slippage deviation ${dev.toFixed(1)} bps exceeded ${cfg.maxSlippageDeviationBps.toFixed(1)} bps limit`,
      dev,
      cfg.maxSlippageDeviationBps,
    )
  }

  // Evaluate HALF_OPEN recovery using the most recent `recoveryTestTrades` outcomes after `last_reset_at`
  for (const b of breakers.values()) {
    if (b.state !== 'half_open') continue
    const resetMs = b.last_reset_at ? Date.parse(b.last_reset_at) : 0
    const postReset = attempted.filter((o) => o.timestamp_ms > resetMs)
    if (postReset.length >= cfg.recoveryTestTrades) {
      const sample = postReset.slice(-cfg.recoveryTestTrades)
      const rate = sample.filter((o) => o.landed).length / sample.length
      if (rate >= cfg.recoveryMinSuccessRate) {
        b.state = 'closed'
        b.trigger_reason = null
        b.trigger_value = null
        b.triggered_at = null
        b.updated_at = nowIso
      } else {
        b.state = 'open'
        b.triggered_at = nowIso
        b.trigger_reason = `Half-open recovery test failed (${(rate * 100).toFixed(0)}% < ${(cfg.recoveryMinSuccessRate * 100).toFixed(0)}%)`
        b.trigger_value = rate
        b.threshold_value = cfg.recoveryMinSuccessRate
        b.updated_at = nowIso
      }
    }
  }

  // Compute empirical edge & variance from netReturns for Shadow Kelly advisory
  let meanReturn = 0
  let varianceReturn = 0
  if (netReturns.length >= 2) {
    meanReturn = netReturns.reduce((a, b) => a + b, 0) / netReturns.length
    const sq = netReturns.reduce((acc, r) => acc + (r - meanReturn) ** 2, 0)
    varianceReturn = sq / (netReturns.length - 1)
  }

  const advisoryKelly = computeShadowKellyRecommendation({
    edge: meanReturn,
    variance: varianceReturn,
    sampleCount,
    kellyFraction: 0.25,
    maxDrawdownPct: Math.min(cfg.maxDrawdownPct, opts.hardMaxDailyLossPct),
    regime: opts.regime ?? 'sideways',
    hardMaxPositionPct: opts.hardMaxPositionPct,
    hardMaxTotalExposurePct: opts.hardMaxTotalExposurePct,
    dataAgeMs: latestAgeMs,
    now,
  })

  const breakerList = ALL_CIRCUIT_BREAKER_TYPES.map((t) => breakers.get(t)!)
  const openBreakers = breakerList.filter((b) => b.state === 'open')
  const halfOpenBreakers = breakerList.filter((b) => b.state === 'half_open')
  const dataQuality: RiskDataQuality =
    sampleCount === 0
      ? 'INSUFFICIENT_DATA'
      : latestAgeMs !== null && latestAgeMs > 60 * 60_000
        ? 'STALE_DATA'
        : sampleCount < 10
          ? 'INSUFFICIENT_DATA'
          : 'OK'

  const explanation =
    openBreakers.length > 0
      ? `Shadow monitor flagged ${openBreakers.length} OPEN breaker(s): ${openBreakers.map((b) => b.breaker_type).join(', ')}. Advisory only — live mev-authority hard guards remain authoritative.`
      : halfOpenBreakers.length > 0
        ? `Shadow monitor tracking ${halfOpenBreakers.length} HALF_OPEN recovery breaker(s). Advisory only.`
        : dataQuality === 'OK'
          ? `All 7 shadow circuit breakers CLOSED across ${sampleCount} recorded outcomes. Advisory only.`
          : `Shadow risk monitor active (${dataQuality}: ${sampleCount} outcomes recorded). Advisory only — live mev-authority hard guards remain authoritative.`

  return {
    mode: 'shadow',
    executionAuthority: false,
    cannotOverrideExecution: true,
    timestamp: nowIso,
    dataQuality,
    advisoryTradingAllowed: openBreakers.length === 0,
    openBreakerCount: openBreakers.length,
    halfOpenBreakerCount: halfOpenBreakers.length,
    metrics: {
      sampleCount,
      attemptedCount,
      landedCount,
      landingRate,
      failureBurstCount,
      failureBurstRate,
      consecutiveFailures,
      gasToProfitRatio,
      totalProfitUsd,
      totalGasUsd,
      peakBalanceUsd: peakBalance,
      currentBalanceUsd: currentBalance,
      drawdownPct,
      meanSlippageDeviationBps,
      maxSlippageDeviationBps,
      latestOutcomeAt: latestOutcome?.timestamp ?? null,
    },
    breakers: breakerList,
    advisoryKelly,
    explanation,
  }
}
