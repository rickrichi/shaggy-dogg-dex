// server/src/bots/store.ts
// Local SQLite store for multi-bot telemetry salvaged from mega-trading-app:
// bot heartbeats, trading signals, normalized ensemble aggregation, risk limits, and alerts.
// Uses Node 22's built-in node:sqlite (DatabaseSync); no Supabase, Postgres, or Redis required.

import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

import {
  ALL_CIRCUIT_BREAKER_TYPES,
  defaultBreakerRow,
  evaluateShadowRisk,
  type CircuitBreakerRow,
  type CircuitBreakerState,
  type CircuitBreakerType,
  type MarketRegime,
  type ShadowRiskEvaluation,
  type TradeOutcomeRecord,
} from './risk-engine.js'

export type BotType = 'arbitrage' | 'stock_ml' | 'stock_rl' | 'custom'
export type BotRunStatus = 'running' | 'stopped' | 'error'
export type SignalAction = 'buy' | 'sell' | 'hold'
export type AlertSeverity = 'info' | 'warning' | 'error' | 'critical'
export type AggregationStrategy = 'weighted' | 'voting'
export type TradingMode = 'paper' | 'live'

export interface BotStatusRow {
  bot_id: string
  bot_type: BotType
  status: BotRunStatus
  last_signal_at: string | null
  last_heartbeat_at: string
  signals_generated_today: number
  errors_today: number
  metadata: Record<string, unknown>
  healthy: boolean
}

export interface BotSignalRow {
  id: string
  timestamp: string
  bot_id: string
  bot_type: BotType
  symbol: string
  action: SignalAction
  confidence: number
  signal_weight: number
  price: number | null
  size: number | null
  metadata: Record<string, unknown>
}

export interface BotAlertRow {
  id: string
  timestamp: string
  severity: AlertSeverity
  alert_type: string
  message: string
  bot_id: string | null
  symbol: string | null
  acknowledged: boolean
  acknowledged_at: string | null
  metadata: Record<string, unknown>
}

export interface BotRiskConfigRow {
  trading_mode: TradingMode
  signal_aggregation_strategy: AggregationStrategy
  min_signal_confidence: number
  max_position_size_pct: number
  max_daily_loss_pct: number
  max_total_exposure_pct: number
  weight_arbitrage: number
  weight_stock_ml: number
  weight_stock_rl: number
  weight_custom: number
  updated_at: string
}

export interface AggregatedSignal {
  symbol: string
  action: SignalAction
  confidence: number
  strategy: AggregationStrategy
  signal_count: number
  bots_contributing: number
  window_seconds: number
  reason?: string
}

const HEARTBEAT_TTL_MS = 5 * 60_000
const MAX_SIGNAL_ROWS = 2_000
const MAX_ALERT_ROWS = 500
const MAX_OUTCOME_ROWS = 2_000

const SCHEMA = `
CREATE TABLE IF NOT EXISTS bot_status (
  bot_id TEXT PRIMARY KEY,
  bot_type TEXT NOT NULL,
  status TEXT NOT NULL,
  last_signal_at TEXT,
  last_heartbeat_at TEXT NOT NULL,
  signals_generated_today INTEGER NOT NULL DEFAULT 0,
  signals_day TEXT NOT NULL,
  errors_today INTEGER NOT NULL DEFAULT 0,
  metadata_json TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS bot_signals (
  id TEXT PRIMARY KEY,
  timestamp TEXT NOT NULL,
  timestamp_ms INTEGER NOT NULL,
  bot_id TEXT NOT NULL,
  bot_type TEXT NOT NULL,
  symbol TEXT NOT NULL,
  action TEXT NOT NULL,
  confidence REAL NOT NULL,
  signal_weight REAL NOT NULL,
  price REAL,
  size REAL,
  metadata_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_bot_signals_symbol_ts ON bot_signals (symbol, timestamp_ms DESC);
CREATE INDEX IF NOT EXISTS idx_bot_signals_ts ON bot_signals (timestamp_ms DESC);
CREATE TABLE IF NOT EXISTS bot_alerts (
  id TEXT PRIMARY KEY,
  timestamp TEXT NOT NULL,
  timestamp_ms INTEGER NOT NULL,
  severity TEXT NOT NULL,
  alert_type TEXT NOT NULL,
  message TEXT NOT NULL,
  bot_id TEXT,
  symbol TEXT,
  acknowledged INTEGER NOT NULL DEFAULT 0,
  acknowledged_at TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_bot_alerts_unack ON bot_alerts (acknowledged, timestamp_ms DESC);
CREATE TABLE IF NOT EXISTS bot_risk_config (
  id TEXT PRIMARY KEY,
  trading_mode TEXT NOT NULL DEFAULT 'paper',
  signal_aggregation_strategy TEXT NOT NULL DEFAULT 'weighted',
  min_signal_confidence REAL NOT NULL DEFAULT 0.7,
  max_position_size_pct REAL NOT NULL DEFAULT 0.3,
  max_daily_loss_pct REAL NOT NULL DEFAULT 0.1,
  max_total_exposure_pct REAL NOT NULL DEFAULT 0.8,
  weight_arbitrage REAL NOT NULL DEFAULT 0.3,
  weight_stock_ml REAL NOT NULL DEFAULT 0.3,
  weight_stock_rl REAL NOT NULL DEFAULT 0.4,
  weight_custom REAL NOT NULL DEFAULT 0.25,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS bot_trade_outcomes (
  id TEXT PRIMARY KEY,
  timestamp TEXT NOT NULL,
  timestamp_ms INTEGER NOT NULL,
  bot_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  attempted INTEGER NOT NULL DEFAULT 1,
  landed INTEGER NOT NULL DEFAULT 0,
  profit_usd REAL NOT NULL DEFAULT 0,
  gas_cost_usd REAL NOT NULL DEFAULT 0,
  actual_slippage_bps REAL NOT NULL DEFAULT 0,
  expected_slippage_bps REAL NOT NULL DEFAULT 0,
  metadata_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_bot_trade_outcomes_ts ON bot_trade_outcomes (timestamp_ms DESC);
CREATE TABLE IF NOT EXISTS bot_circuit_breakers (
  breaker_type TEXT PRIMARY KEY,
  state TEXT NOT NULL DEFAULT 'closed',
  triggered_at TEXT,
  trigger_reason TEXT,
  trigger_value REAL,
  threshold_value REAL,
  recovery_attempts INTEGER NOT NULL DEFAULT 0,
  last_reset_at TEXT,
  updated_at TEXT NOT NULL
);
`

function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10)
}

function parseMeta(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

export class BotTelemetryStore {
  constructor(private readonly db: DatabaseSync) {
    this.db.exec(SCHEMA)
    this.db
      .prepare(
        `INSERT OR IGNORE INTO bot_risk_config (
          id, trading_mode, signal_aggregation_strategy, min_signal_confidence,
          max_position_size_pct, max_daily_loss_pct, max_total_exposure_pct,
          weight_arbitrage, weight_stock_ml, weight_stock_rl, weight_custom, updated_at
        ) VALUES ('default', 'paper', 'weighted', 0.7, 0.3, 0.1, 0.8, 0.3, 0.3, 0.4, 0.25, ?)`,
      )
      .run(new Date().toISOString())
  }

  getRiskConfig(): BotRiskConfigRow {
    const row = this.db
      .prepare(`SELECT * FROM bot_risk_config WHERE id = 'default'`)
      .get() as (BotRiskConfigRow & { id: string }) | undefined
    if (!row) throw new Error('bot_risk_config default row missing')
    const { id: _id, ...config } = row
    void _id
    return config
  }

  updateRiskConfig(
    input: Omit<BotRiskConfigRow, 'updated_at'>,
    now = new Date(),
  ): BotRiskConfigRow {
    this.db
      .prepare(
        `UPDATE bot_risk_config SET
          trading_mode = ?,
          signal_aggregation_strategy = ?,
          min_signal_confidence = ?,
          max_position_size_pct = ?,
          max_daily_loss_pct = ?,
          max_total_exposure_pct = ?,
          weight_arbitrage = ?,
          weight_stock_ml = ?,
          weight_stock_rl = ?,
          weight_custom = ?,
          updated_at = ?
         WHERE id = 'default'`,
      )
      .run(
        input.trading_mode,
        input.signal_aggregation_strategy,
        input.min_signal_confidence,
        input.max_position_size_pct,
        input.max_daily_loss_pct,
        input.max_total_exposure_pct,
        input.weight_arbitrage,
        input.weight_stock_ml,
        input.weight_stock_rl,
        input.weight_custom,
        now.toISOString(),
      )
    return this.getRiskConfig()
  }

  weightFor(botType: BotType): number {
    const config = this.getRiskConfig()
    switch (botType) {
      case 'arbitrage':
        return config.weight_arbitrage
      case 'stock_ml':
        return config.weight_stock_ml
      case 'stock_rl':
        return config.weight_stock_rl
      case 'custom':
        return config.weight_custom
    }
  }

  recordHeartbeat(
    input: {
      botId: string
      botType: BotType
      status: BotRunStatus
      errorsToday?: number | undefined
      metadata?: Record<string, unknown> | undefined
    },
    now = new Date(),
  ): BotStatusRow {
    const ts = now.toISOString()
    const day = utcDay(now)
    const existing = this.db
      .prepare('SELECT signals_generated_today, signals_day, errors_today, last_signal_at FROM bot_status WHERE bot_id = ?')
      .get(input.botId) as
      | { signals_generated_today: number; signals_day: string; errors_today: number; last_signal_at: string | null }
      | undefined
    const signalsToday = existing && existing.signals_day === day ? existing.signals_generated_today : 0
    const errorsToday =
      input.errorsToday !== undefined
        ? input.errorsToday
        : existing && existing.signals_day === day
          ? existing.errors_today
          : 0
    const metaJson = JSON.stringify(input.metadata ?? {})
    this.db
      .prepare(
        `INSERT INTO bot_status (
          bot_id, bot_type, status, last_signal_at, last_heartbeat_at,
          signals_generated_today, signals_day, errors_today, metadata_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (bot_id) DO UPDATE SET
          bot_type = excluded.bot_type,
          status = excluded.status,
          last_heartbeat_at = excluded.last_heartbeat_at,
          signals_generated_today = excluded.signals_generated_today,
          signals_day = excluded.signals_day,
          errors_today = excluded.errors_today,
          metadata_json = excluded.metadata_json`,
      )
      .run(
        input.botId,
        input.botType,
        input.status,
        existing?.last_signal_at ?? null,
        ts,
        signalsToday,
        day,
        errorsToday,
        metaJson,
      )
    return this.listBots(now).find((b) => b.bot_id === input.botId)!
  }

  listBots(now = new Date()): BotStatusRow[] {
    const day = utcDay(now)
    const rows = this.db
      .prepare('SELECT * FROM bot_status ORDER BY last_heartbeat_at DESC, bot_id ASC')
      .all() as Array<{
      bot_id: string
      bot_type: BotType
      status: BotRunStatus
      last_signal_at: string | null
      last_heartbeat_at: string
      signals_generated_today: number
      signals_day: string
      errors_today: number
      metadata_json: string
    }>
    return rows.map((row) => {
      const ageMs = now.getTime() - Date.parse(row.last_heartbeat_at)
      const sameDay = row.signals_day === day
      return {
        bot_id: row.bot_id,
        bot_type: row.bot_type,
        status: row.status,
        last_signal_at: row.last_signal_at,
        last_heartbeat_at: row.last_heartbeat_at,
        signals_generated_today: sameDay ? row.signals_generated_today : 0,
        errors_today: sameDay ? row.errors_today : 0,
        metadata: parseMeta(row.metadata_json),
        healthy: row.status === 'running' && ageMs >= -60_000 && ageMs < HEARTBEAT_TTL_MS,
      }
    })
  }

  recordSignal(
    input: {
      botId: string
      botType: BotType
      symbol: string
      action: SignalAction
      confidence: number
      price?: number | null | undefined
      size?: number | null | undefined
      metadata?: Record<string, unknown> | undefined
    },
    now = new Date(),
  ): BotSignalRow {
    const id = randomUUID()
    const ts = now.toISOString()
    const tsMs = now.getTime()
    const day = utcDay(now)
    const symbol = input.symbol.trim().toUpperCase()
    const weight = this.weightFor(input.botType)
    const meta = input.metadata ?? {}
    const metaJson = JSON.stringify(meta)

    this.db
      .prepare(
        `INSERT INTO bot_signals (
          id, timestamp, timestamp_ms, bot_id, bot_type, symbol, action,
          confidence, signal_weight, price, size, metadata_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        ts,
        tsMs,
        input.botId,
        input.botType,
        symbol,
        input.action,
        input.confidence,
        weight,
        input.price ?? null,
        input.size ?? null,
        metaJson,
      )

    const existing = this.db
      .prepare('SELECT signals_generated_today, signals_day, errors_today FROM bot_status WHERE bot_id = ?')
      .get(input.botId) as { signals_generated_today: number; signals_day: string; errors_today: number } | undefined
    const nextSignals = existing && existing.signals_day === day ? existing.signals_generated_today + 1 : 1
    const errorsToday = existing && existing.signals_day === day ? existing.errors_today : 0

    this.db
      .prepare(
        `INSERT INTO bot_status (
          bot_id, bot_type, status, last_signal_at, last_heartbeat_at,
          signals_generated_today, signals_day, errors_today, metadata_json
        ) VALUES (?, ?, 'running', ?, ?, ?, ?, ?, '{}')
        ON CONFLICT (bot_id) DO UPDATE SET
          bot_type = excluded.bot_type,
          status = 'running',
          last_signal_at = excluded.last_signal_at,
          last_heartbeat_at = excluded.last_heartbeat_at,
          signals_generated_today = excluded.signals_generated_today,
          signals_day = excluded.signals_day,
          errors_today = excluded.errors_today`,
      )
      .run(input.botId, input.botType, ts, ts, nextSignals, day, errorsToday)

    // Keep SQLite storage bounded.
    this.db
      .prepare(
        `DELETE FROM bot_signals WHERE id NOT IN (
          SELECT id FROM bot_signals ORDER BY timestamp_ms DESC LIMIT ?
        )`,
      )
      .run(MAX_SIGNAL_ROWS)

    return {
      id,
      timestamp: ts,
      bot_id: input.botId,
      bot_type: input.botType,
      symbol,
      action: input.action,
      confidence: input.confidence,
      signal_weight: weight,
      price: input.price ?? null,
      size: input.size ?? null,
      metadata: meta,
    }
  }

  listSignals(limit = 50): BotSignalRow[] {
    const safeLimit = Math.min(200, Math.max(1, Math.trunc(limit)))
    const rows = this.db
      .prepare('SELECT * FROM bot_signals ORDER BY timestamp_ms DESC LIMIT ?')
      .all(safeLimit) as Array<{
      id: string
      timestamp: string
      bot_id: string
      bot_type: BotType
      symbol: string
      action: SignalAction
      confidence: number
      signal_weight: number
      price: number | null
      size: number | null
      metadata_json: string
    }>
    return rows.map((row) => ({
      id: row.id,
      timestamp: row.timestamp,
      bot_id: row.bot_id,
      bot_type: row.bot_type,
      symbol: row.symbol,
      action: row.action,
      confidence: row.confidence,
      signal_weight: row.signal_weight,
      price: row.price,
      size: row.size,
      metadata: parseMeta(row.metadata_json),
    }))
  }

  /**
   * Aggregates recent signals for a symbol using only the latest signal per bot_id inside the
   * window, normalizing weights so a high-frequency bot cannot outvote quieter bots by spamming.
   */
  aggregateSignals(symbolInput: string, windowSeconds = 300, now = new Date()): AggregatedSignal {
    const symbol = symbolInput.trim().toUpperCase()
    const config = this.getRiskConfig()
    const cutoffMs = now.getTime() - windowSeconds * 1000
    const rows = this.db
      .prepare(
        `SELECT bot_id, bot_type, action, confidence, signal_weight, timestamp_ms
         FROM bot_signals
         WHERE symbol = ? AND timestamp_ms >= ?
         ORDER BY timestamp_ms DESC`,
      )
      .all(symbol, cutoffMs) as Array<{
      bot_id: string
      bot_type: BotType
      action: SignalAction
      confidence: number
      signal_weight: number
      timestamp_ms: number
    }>

    if (rows.length === 0) {
      return {
        symbol,
        action: 'hold',
        confidence: 0,
        strategy: config.signal_aggregation_strategy,
        signal_count: 0,
        bots_contributing: 0,
        window_seconds: windowSeconds,
        reason: 'no_signals',
      }
    }

    // Deduplicate to each bot's latest signal inside the window.
    const latestByBot = new Map<string, (typeof rows)[number]>()
    for (const row of rows) {
      if (!latestByBot.has(row.bot_id)) latestByBot.set(row.bot_id, row)
    }
    const latest = [...latestByBot.values()]

    let action: SignalAction = 'hold'
    let confidence = 0

    if (config.signal_aggregation_strategy === 'weighted') {
      const totalWeight = latest.reduce((sum, s) => sum + Math.max(0, s.signal_weight), 0)
      if (totalWeight > 0) {
        const buyScore =
          latest
            .filter((s) => s.action === 'buy')
            .reduce((sum, s) => sum + s.confidence * Math.max(0, s.signal_weight), 0) / totalWeight
        const sellScore =
          latest
            .filter((s) => s.action === 'sell')
            .reduce((sum, s) => sum + s.confidence * Math.max(0, s.signal_weight), 0) / totalWeight

        if (buyScore > sellScore && buyScore >= config.min_signal_confidence) {
          action = 'buy'
          confidence = buyScore
        } else if (sellScore > buyScore && sellScore >= config.min_signal_confidence) {
          action = 'sell'
          confidence = sellScore
        } else {
          action = 'hold'
          confidence = Math.max(buyScore, sellScore)
        }
      }
    } else {
      const counts: Record<SignalAction, number> = { buy: 0, sell: 0, hold: 0 }
      for (const s of latest) counts[s.action] += 1
      const ordered: SignalAction[] = ['buy', 'sell', 'hold']
      ordered.sort((a, b) => counts[b] - counts[a])
      const winner = ordered[0]!
      const second = ordered[1]!
      const ratio = counts[winner] / latest.length
      if (counts[winner] > counts[second] && winner !== 'hold' && ratio >= config.min_signal_confidence) {
        action = winner
        confidence = ratio
      } else {
        action = 'hold'
        confidence = ratio
      }
    }

    return {
      symbol,
      action,
      confidence: Number(confidence.toFixed(4)),
      strategy: config.signal_aggregation_strategy,
      signal_count: rows.length,
      bots_contributing: latest.length,
      window_seconds: windowSeconds,
    }
  }

  recordAlert(
    input: {
      severity: AlertSeverity
      alertType: string
      message: string
      botId?: string | null | undefined
      symbol?: string | null | undefined
      metadata?: Record<string, unknown> | undefined
    },
    now = new Date(),
  ): BotAlertRow {
    const id = randomUUID()
    const ts = now.toISOString()
    const tsMs = now.getTime()
    const symbol = input.symbol ? input.symbol.trim().toUpperCase() : null
    const meta = input.metadata ?? {}
    this.db
      .prepare(
        `INSERT INTO bot_alerts (
          id, timestamp, timestamp_ms, severity, alert_type, message,
          bot_id, symbol, acknowledged, acknowledged_at, metadata_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?)`,
      )
      .run(
        id,
        ts,
        tsMs,
        input.severity,
        input.alertType.trim(),
        input.message.trim(),
        input.botId ?? null,
        symbol,
        JSON.stringify(meta),
      )

    this.db
      .prepare(
        `DELETE FROM bot_alerts WHERE id NOT IN (
          SELECT id FROM bot_alerts ORDER BY acknowledged ASC, timestamp_ms DESC LIMIT ?
        )`,
      )
      .run(MAX_ALERT_ROWS)

    return {
      id,
      timestamp: ts,
      severity: input.severity,
      alert_type: input.alertType.trim(),
      message: input.message.trim(),
      bot_id: input.botId ?? null,
      symbol,
      acknowledged: false,
      acknowledged_at: null,
      metadata: meta,
    }
  }

  listAlerts(limit = 50, includeAcknowledged = false): BotAlertRow[] {
    const safeLimit = Math.min(200, Math.max(1, Math.trunc(limit)))
    const rows = this.db
      .prepare(
        includeAcknowledged
          ? 'SELECT * FROM bot_alerts ORDER BY acknowledged ASC, timestamp_ms DESC LIMIT ?'
          : 'SELECT * FROM bot_alerts WHERE acknowledged = 0 ORDER BY timestamp_ms DESC LIMIT ?',
      )
      .all(safeLimit) as Array<{
      id: string
      timestamp: string
      severity: AlertSeverity
      alert_type: string
      message: string
      bot_id: string | null
      symbol: string | null
      acknowledged: number
      acknowledged_at: string | null
      metadata_json: string
    }>
    return rows.map((row) => ({
      id: row.id,
      timestamp: row.timestamp,
      severity: row.severity,
      alert_type: row.alert_type,
      message: row.message,
      bot_id: row.bot_id,
      symbol: row.symbol,
      acknowledged: row.acknowledged === 1,
      acknowledged_at: row.acknowledged_at,
      metadata: parseMeta(row.metadata_json),
    }))
  }

  acknowledgeAlert(id: string, now = new Date()): boolean {
    const res = this.db
      .prepare('UPDATE bot_alerts SET acknowledged = 1, acknowledged_at = ? WHERE id = ? AND acknowledged = 0')
      .run(now.toISOString(), id)
    return Number(res.changes) > 0
  }

  overview(now = new Date()) {
    const bots = this.listBots(now)
    const signals = this.listSignals(30)
    const alerts = this.listAlerts(30, false)
    const risk_config = this.getRiskConfig()
    const symbols = [...new Set(signals.map((s) => s.symbol))].slice(0, 12)
    const aggregates = symbols.map((sym) => this.aggregateSignals(sym, 300, now))
    return {
      bots,
      signals,
      alerts,
      aggregates,
      risk_config,
    }
  }

  // ── Shadow Risk Monitoring & Circuit Breakers (Advisory Only) ──────────────

  private loadBreakerMap(now = new Date()): Map<CircuitBreakerType, CircuitBreakerRow> {
    const rows = this.db.prepare('SELECT * FROM bot_circuit_breakers').all() as Array<{
      breaker_type: CircuitBreakerType
      state: CircuitBreakerState
      triggered_at: string | null
      trigger_reason: string | null
      trigger_value: number | null
      threshold_value: number | null
      recovery_attempts: number
      last_reset_at: string | null
      updated_at: string
    }>
    const map = new Map<CircuitBreakerType, CircuitBreakerRow>()
    for (const type of ALL_CIRCUIT_BREAKER_TYPES) {
      map.set(type, defaultBreakerRow(type, now))
    }
    for (const row of rows) {
      if (ALL_CIRCUIT_BREAKER_TYPES.includes(row.breaker_type)) {
        map.set(row.breaker_type, row)
      }
    }
    return map
  }

  private saveBreakerRows(rows: readonly CircuitBreakerRow[]): void {
    const stmt = this.db.prepare(
      `INSERT INTO bot_circuit_breakers (
        breaker_type, state, triggered_at, trigger_reason, trigger_value,
        threshold_value, recovery_attempts, last_reset_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(breaker_type) DO UPDATE SET
        state = excluded.state,
        triggered_at = excluded.triggered_at,
        trigger_reason = excluded.trigger_reason,
        trigger_value = excluded.trigger_value,
        threshold_value = excluded.threshold_value,
        recovery_attempts = excluded.recovery_attempts,
        last_reset_at = excluded.last_reset_at,
        updated_at = excluded.updated_at`,
    )
    for (const row of rows) {
      stmt.run(
        row.breaker_type,
        row.state,
        row.triggered_at,
        row.trigger_reason,
        row.trigger_value,
        row.threshold_value,
        row.recovery_attempts,
        row.last_reset_at,
        row.updated_at,
      )
    }
  }

  listTradeOutcomes(limit = 500): TradeOutcomeRecord[] {
    const safeLimit = Math.min(MAX_OUTCOME_ROWS, Math.max(1, Math.trunc(limit)))
    const rows = this.db
      .prepare('SELECT * FROM bot_trade_outcomes ORDER BY timestamp_ms DESC LIMIT ?')
      .all(safeLimit) as Array<{
      id: string
      timestamp: string
      timestamp_ms: number
      bot_id: string
      symbol: string
      attempted: number
      landed: number
      profit_usd: number
      gas_cost_usd: number
      actual_slippage_bps: number
      expected_slippage_bps: number
      metadata_json: string
    }>
    return rows.reverse().map((row) => ({
      id: row.id,
      timestamp: row.timestamp,
      timestamp_ms: row.timestamp_ms,
      bot_id: row.bot_id,
      symbol: row.symbol,
      attempted: row.attempted === 1,
      landed: row.landed === 1,
      profit_usd: row.profit_usd,
      gas_cost_usd: row.gas_cost_usd,
      actual_slippage_bps: row.actual_slippage_bps,
      expected_slippage_bps: row.expected_slippage_bps,
      metadata: parseMeta(row.metadata_json),
    }))
  }

  recordTradeOutcome(
    input: {
      botId: string
      symbol: string
      attempted?: boolean | undefined
      landed: boolean
      profitUsd: number
      gasCostUsd: number
      actualSlippageBps?: number | undefined
      expectedSlippageBps?: number | undefined
      volatilityRatio?: number | null | undefined
      regime?: MarketRegime | undefined
      metadata?: Record<string, unknown> | undefined
    },
    now = new Date(),
  ): { outcome: TradeOutcomeRecord; riskMonitor: ShadowRiskEvaluation } {
    const id = randomUUID()
    const ts = now.toISOString()
    const tsMs = now.getTime()
    const symbol = input.symbol.trim().toUpperCase()
    const attempted = input.attempted ?? true
    const actualSlip = input.actualSlippageBps ?? 0
    const expectedSlip = input.expectedSlippageBps ?? 0
    const meta = input.metadata ?? {}

    this.db
      .prepare(
        `INSERT INTO bot_trade_outcomes (
          id, timestamp, timestamp_ms, bot_id, symbol, attempted, landed,
          profit_usd, gas_cost_usd, actual_slippage_bps, expected_slippage_bps, metadata_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        ts,
        tsMs,
        input.botId.trim(),
        symbol,
        attempted ? 1 : 0,
        input.landed ? 1 : 0,
        input.profitUsd,
        input.gasCostUsd,
        actualSlip,
        expectedSlip,
        JSON.stringify(meta),
      )

    this.db
      .prepare(
        `DELETE FROM bot_trade_outcomes WHERE id NOT IN (
          SELECT id FROM bot_trade_outcomes ORDER BY timestamp_ms DESC LIMIT ?
        )`,
      )
      .run(MAX_OUTCOME_ROWS)

    const outcome: TradeOutcomeRecord = {
      id,
      timestamp: ts,
      timestamp_ms: tsMs,
      bot_id: input.botId.trim(),
      symbol,
      attempted,
      landed: input.landed,
      profit_usd: input.profitUsd,
      gas_cost_usd: input.gasCostUsd,
      actual_slippage_bps: actualSlip,
      expected_slippage_bps: expectedSlip,
      metadata: meta,
    }

    const riskMonitor = this.evaluateRiskMonitor({
      volatilityRatio: input.volatilityRatio ?? null,
      regime: input.regime ?? 'sideways',
      now,
    })

    return { outcome, riskMonitor }
  }

  evaluateRiskMonitor(
    opts: { volatilityRatio?: number | null; regime?: MarketRegime; now?: Date } = {},
  ): ShadowRiskEvaluation {
    const now = opts.now ?? new Date()
    const cfg = this.getRiskConfig()
    const outcomes = this.listTradeOutcomes(500)
    const existing = this.loadBreakerMap(now)
    const evaluation = evaluateShadowRisk(outcomes, existing, {
      hardMaxPositionPct: cfg.max_position_size_pct,
      hardMaxTotalExposurePct: cfg.max_total_exposure_pct,
      hardMaxDailyLossPct: cfg.max_daily_loss_pct,
      volatilityRatio: opts.volatilityRatio ?? null,
      regime: opts.regime ?? 'sideways',
      now,
    })
    this.saveBreakerRows(evaluation.breakers)
    return evaluation
  }

  resetCircuitBreaker(
    breakerType: CircuitBreakerType,
    targetState: 'half_open' | 'closed' = 'half_open',
    now = new Date(),
  ): CircuitBreakerRow {
    const map = this.loadBreakerMap(now)
    const cur = map.get(breakerType) ?? defaultBreakerRow(breakerType, now)
    const nowIso = now.toISOString()
    const updated: CircuitBreakerRow = {
      ...cur,
      state: targetState,
      recovery_attempts: cur.recovery_attempts + 1,
      last_reset_at: nowIso,
      updated_at: nowIso,
      ...(targetState === 'closed'
        ? { triggered_at: null, trigger_reason: null, trigger_value: null }
        : {}),
    }
    this.saveBreakerRows([updated])
    return updated
  }
}
