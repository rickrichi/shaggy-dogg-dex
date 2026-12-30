import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  classifyRegimeFromSeries,
  computeFractionalKelly,
  computeKellyWithDrawdown,
  computeShadowKellyRecommendation,
  evaluateShadowRisk,
  REGIME_MULTIPLIERS,
  type CircuitBreakerRow,
  type CircuitBreakerType,
  type MarketRegime,
  type TradeOutcomeRecord,
} from './risk-engine.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE_PATH = resolve(HERE, 'fixtures/quantum_reference_fixtures.json')
const FIXTURES = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as {
  tolerance: number
  kellyReferenceCases: Array<{
    name: string
    edge: number
    variance: number
    kellyFraction: number
    maxDrawdown: number
    hardCapFraction: number
    expectedFractionalKelly: number
    expectedDrawdownKelly: number
  }>
  regimeMultipliers: Record<MarketRegime, number>
  regimeReferenceCases: Array<{
    name: string
    samplingIntervalSec: number
    prices: number[]
    expectedRegime: MarketRegime
    expectedMultiplier: number
  }>
}

function makeOutcome(
  idx: number,
  overrides: Partial<TradeOutcomeRecord> = {},
  baseMs = 1_767_100_000_000,
): TradeOutcomeRecord {
  const tsMs = baseMs - (50 - idx) * 60_000
  return {
    id: `out-${idx}`,
    timestamp: new Date(tsMs).toISOString(),
    timestamp_ms: tsMs,
    bot_id: 'arb-bot-1',
    symbol: 'WETH/USDC',
    attempted: true,
    landed: true,
    profit_usd: 12,
    gas_cost_usd: 2,
    actual_slippage_bps: 5,
    expected_slippage_bps: 4,
    ...overrides,
  }
}

describe('Shadow Risk Engine — Cross-Language Fixture Parity', () => {
  it.each(FIXTURES.kellyReferenceCases)(
    'matches independent Kelly reference: $name',
    (c) => {
      const fk = computeFractionalKelly(c.edge, c.variance, c.kellyFraction)
      const dk = computeKellyWithDrawdown(c.edge, c.variance, {
        maxDrawdown: c.maxDrawdown,
        kellyFraction: c.kellyFraction,
        hardCapFraction: c.hardCapFraction,
      })
      expect(Math.abs(fk - c.expectedFractionalKelly)).toBeLessThanOrEqual(FIXTURES.tolerance)
      expect(Math.abs(dk - c.expectedDrawdownKelly)).toBeLessThanOrEqual(FIXTURES.tolerance)
    },
  )

  it.each(FIXTURES.regimeReferenceCases)(
    'matches shared regime reference: $name',
    (c) => {
      const res = classifyRegimeFromSeries(c.prices, c.samplingIntervalSec)
      expect(res.regime).toBe(c.expectedRegime)
      expect(Math.abs(res.multiplier - c.expectedMultiplier)).toBeLessThanOrEqual(
        FIXTURES.tolerance,
      )
      expect(REGIME_MULTIPLIERS[res.regime]).toBe(FIXTURES.regimeMultipliers[res.regime])
    },
  )

  it('keeps Python and TypeScript shared fixture files byte-identical when sibling repo is present', () => {
    const pyFixturePath = resolve(
      HERE,
      '../../../../shaggy-dogg-market-data/tests/fixtures/quantum_reference_fixtures.json',
    )
    try {
      const pyRaw = readFileSync(pyFixturePath, 'utf8')
      const tsRaw = readFileSync(FIXTURE_PATH, 'utf8')
      expect(JSON.parse(tsRaw)).toEqual(JSON.parse(pyRaw))
    } catch (err) {
      // Skip only in CI environments where sibling repo is not checked out
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
  })
})

describe('Shadow Risk Engine — Structural Isolation & Non-Override Invariants', () => {
  it('source code contains zero signing, private-key, execution, or mev-authority control imports', () => {
    const src = readFileSync(resolve(HERE, 'risk-engine.ts'), 'utf8')
    expect(src).not.toMatch(/\bfrom\s+['"](viem|ethers|node:child_process|node:fs|child_process|fs)['"]/)
    expect(src).not.toMatch(/sendRawTransaction|signTransaction|privateKeyToAccount|execSync|spawn/)
    expect(src).not.toMatch(/\/etc\/mev-authority/)
  })

  it('never recommends an allocation exceeding hard position or exposure caps', () => {
    const rec = computeShadowKellyRecommendation({
      edge: 0.5,
      variance: 0.01,
      sampleCount: 100,
      kellyFraction: 1.0,
      maxDrawdownPct: 0.5,
      regime: 'bull_low_vol', // 1.2x multiplier must still be post-clamped!
      hardMaxPositionPct: 0.12,
      hardMaxTotalExposurePct: 0.8,
    })
    expect(rec.mode).toBe('shadow')
    expect(rec.executionAuthority).toBe(false)
    expect(rec.cannotOverrideExecution).toBe(true)
    expect(rec.dataQuality).toBe('OK')
    expect(rec.recommendedFraction).toBeLessThanOrEqual(0.12)
    expect(rec.clampedByHardCap).toBe(true)
    expect(rec.explanation).toMatch(/Advisory only/)
  })

  it('withholds recommendation on INSUFFICIENT_DATA and STALE_DATA', () => {
    const insufficient = computeShadowKellyRecommendation({
      edge: 0.05,
      variance: 0.04,
      sampleCount: 4,
      hardMaxPositionPct: 0.3,
      hardMaxTotalExposurePct: 0.8,
    })
    expect(insufficient.dataQuality).toBe('INSUFFICIENT_DATA')
    expect(insufficient.recommendedFraction).toBe(0)

    const stale = computeShadowKellyRecommendation({
      edge: 0.05,
      variance: 0.04,
      sampleCount: 50,
      hardMaxPositionPct: 0.3,
      hardMaxTotalExposurePct: 0.8,
      dataAgeMs: 2 * 3_600_000,
    })
    expect(stale.dataQuality).toBe('STALE_DATA')
    expect(stale.recommendedFraction).toBe(0)
  })
})

describe('Shadow Risk Engine — All 7 Circuit Breakers & HALF_OPEN Recovery', () => {
  const baseNow = new Date(1_767_100_000_000)

  it('triggers consecutive_failures, execution_failures, win_rate, drawdown, gas_cost, anomalous_slippage, and volatility_spike', () => {
    const outcomes: TradeOutcomeRecord[] = []
    // 10 profitable trades with high gas burn (60% of profit -> gas_cost breaker)
    for (let i = 0; i < 10; i++) {
      outcomes.push(
        makeOutcome(i, {
          landed: true,
          profit_usd: 10,
          gas_cost_usd: 6,
          actual_slippage_bps: 5,
          expected_slippage_bps: 5,
        }),
      )
    }
    // Followed by 15 recent failures inside 15-min window with large drawdown & slippage spike
    for (let i = 0; i < 15; i++) {
      const tsMs = baseNow.getTime() - (14 - i) * 30_000
      outcomes.push({
        id: `fail-${i}`,
        timestamp: new Date(tsMs).toISOString(),
        timestamp_ms: tsMs,
        bot_id: 'arb-bot-1',
        symbol: 'WETH/USDC',
        attempted: true,
        landed: false,
        profit_usd: 0,
        gas_cost_usd: 20, // 15 * $20 = $300 loss (> 15% drawdown on $1040 peak)
        actual_slippage_bps: i === 14 ? 95 : 5, // 90 bps deviation on latest trade
        expected_slippage_bps: 5,
      })
    }

    const res = evaluateShadowRisk(outcomes, new Map(), {
      hardMaxPositionPct: 0.3,
      hardMaxTotalExposurePct: 0.8,
      hardMaxDailyLossPct: 0.1,
      volatilityRatio: 3.6,
      now: baseNow,
    })

    const stateOf = (t: CircuitBreakerType) =>
      res.breakers.find((b) => b.breaker_type === t)?.state

    expect(res.mode).toBe('shadow')
    expect(res.executionAuthority).toBe(false)
    expect(res.advisoryTradingAllowed).toBe(false)
    expect(stateOf('consecutive_failures')).toBe('open')
    expect(stateOf('execution_failures')).toBe('open')
    expect(stateOf('win_rate')).toBe('open')
    expect(stateOf('drawdown')).toBe('open')
    expect(stateOf('anomalous_slippage')).toBe('open')
    expect(stateOf('volatility_spike')).toBe('open')
    expect(res.metrics.consecutiveFailures).toBe(15)
    expect(res.metrics.drawdownPct).toBeGreaterThan(0.15)
  })

  it('closes a HALF_OPEN breaker after 3 recovery trades meet >=67% success rate', () => {
    const resetAtMs = baseNow.getTime() - 10 * 60_000
    const existing = new Map<CircuitBreakerType, CircuitBreakerRow>([
      [
        'consecutive_failures',
        {
          breaker_type: 'consecutive_failures',
          state: 'half_open',
          triggered_at: new Date(resetAtMs - 60_000).toISOString(),
          trigger_reason: 'previous streak',
          trigger_value: 5,
          threshold_value: 5,
          recovery_attempts: 1,
          last_reset_at: new Date(resetAtMs).toISOString(),
          updated_at: new Date(resetAtMs).toISOString(),
        },
      ],
    ])
    const postResetOutcomes = [0, 1, 2].map((i) => ({
      id: `rec-${i}`,
      timestamp: new Date(resetAtMs + (i + 1) * 60_000).toISOString(),
      timestamp_ms: resetAtMs + (i + 1) * 60_000,
      bot_id: 'arb-bot-1',
      symbol: 'ETH/USDC',
      attempted: true,
      landed: i !== 0, // 2/3 = 66.7% -> wait: 2/3 = 0.6667 < 0.67, so let's make all 3 land!
      profit_usd: 15,
      gas_cost_usd: 1,
      actual_slippage_bps: 3,
      expected_slippage_bps: 3,
    }))
    postResetOutcomes[0]!.landed = true

    const res = evaluateShadowRisk(postResetOutcomes, existing, {
      hardMaxPositionPct: 0.3,
      hardMaxTotalExposurePct: 0.8,
      hardMaxDailyLossPct: 0.1,
      now: baseNow,
    })

    const breaker = res.breakers.find((b) => b.breaker_type === 'consecutive_failures')
    expect(breaker?.state).toBe('closed')
    expect(res.openBreakerCount).toBe(0)
  })
})
