import { z } from 'zod'

import type { DatabaseSync } from 'node:sqlite'

export const DEFAULT_SCANNER_OWNER = '0x9dC0a2E92cC1f08050D2c5F560A45229CcF47C98'.toLowerCase()
const uint = z.string().regex(/^\d{1,78}$/)
const signed = z.string().regex(/^-?\d{1,78}$/)
const iso = z.iso.datetime()
const label = z.string().min(1).max(160)
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/)
const engineRoute = {
  path: z.array(label).min(3).max(4).optional(),
  venues: z.array(label).min(2).max(3).optional(),
  loanAsset: label.optional(), loanAmount: uint.optional(),
  loanDecimals: z.number().int().min(0).max(36).optional(), estimatedBidUsdc: uint.optional(),
  estimatedSlackUsdc: uint.optional(),
}

export const RouteSchema = z.object({
  pair: label, buyVenue: label, sellVenue: label, borrowUsdc: uint,
  grossUsdc: signed, estimatedGasUsdc: uint, estimatedNetUsdc: signed,
  ...engineRoute,
}).strict()
export const TradeSchema = z.object({
  hash: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  status: z.enum(['submitted', 'success', 'reverted', 'unresolved']),
  submittedAt: iso, settledAt: iso.nullable(),
  pair: label, buyVenue: label, sellVenue: label, borrowUsdc: uint, expectedNetUsdc: signed,
  profitUsdc: signed.nullable(), executionFeeWei: uint.nullable(), l1FeeWei: uint.nullable(),
  gasCostUsdcEstimate: uint.nullable(), blockNumber: uint.nullable(),
  ...engineRoute,
}).strict()
export const SnapshotSchema = z.object({
  version: z.literal(1), runId: z.uuid(), sequence: z.number().int().nonnegative().safe(),
  sentAt: iso, startedAt: iso, source: z.enum(['arb-scanner.mjs', 'arb-engine.mjs']),
  mode: z.enum(['watch', 'live']), router: address,
  status: z.enum(['starting', 'scanning', 'reconnecting', 'stopped']),
  lastScanAt: iso.nullable(), lastBlock: uint.nullable(),
  markets: z.array(z.object({symbol: label, venues: z.number().int().min(0).max(1000)}).strict()).max(100),
  counters: z.object({
    scans: z.number().int().nonnegative().safe(), opportunities: z.number().int().nonnegative().safe(),
    sent: z.number().int().nonnegative().safe(), confirmed: z.number().int().nonnegative().safe(),
    reverted: z.number().int().nonnegative().safe(), reportedProfitUsdc: signed, estimatedGasSpentUsdc: uint,
  }).strict(),
  limits: z.object({
    minProfitUsdc: uint, maxGasSpendUsdc: uint, intervalMs: z.number().int().min(1).max(3_600_000),
    sizesUsdc: z.array(uint).min(1).max(100),
    kind: z.enum(['gasBudget', 'netLoss']).optional(), maxBidUsdc: uint.optional(),
    initialBidShareBps: z.number().int().min(0).max(10000).optional(),
  }).strict(),
  engine: z.object({pools: z.number().int().nonnegative().safe(), loops: z.number().int().nonnegative().safe(),
    priceUpdates: z.number().int().nonnegative().safe(), currentBidShareBps: z.number().int().min(0).max(10000)}).strict().optional(),
  bestRoute: RouteSchema.nullable(), trades: z.array(TradeSchema).max(20),
}).strict().refine(s => Date.parse(s.startedAt) <= Date.parse(s.sentAt), {message: 'Invalid run time'})
export type ScannerSnapshot = z.infer<typeof SnapshotSchema>
export type ScannerTrade = z.infer<typeof TradeSchema>

/** Persist private data beside sessions, never inside a web-served directory. */
export class ScannerState {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS arb_scanner_snapshot (
      id INTEGER PRIMARY KEY CHECK(id=1), run_id TEXT NOT NULL, sequence INTEGER NOT NULL,
      started_at TEXT NOT NULL, received_at TEXT NOT NULL, snapshot TEXT NOT NULL
    ); CREATE TABLE IF NOT EXISTS arb_scanner_trades (
      hash TEXT PRIMARY KEY, submitted_at TEXT NOT NULL, record TEXT NOT NULL
    );`)
  }
  accept(snapshot: ScannerSnapshot, now = new Date()): boolean {
    const previous = this.db.prepare('SELECT run_id,sequence,started_at FROM arb_scanner_snapshot WHERE id=1').get() as
      {run_id: string; sequence: number; started_at: string} | undefined
    if (previous && (previous.run_id === snapshot.runId
      ? snapshot.sequence <= previous.sequence
      : Date.parse(snapshot.startedAt) <= Date.parse(previous.started_at))) return false
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare(`INSERT INTO arb_scanner_snapshot VALUES (1,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET run_id=excluded.run_id,sequence=excluded.sequence,
        started_at=excluded.started_at,received_at=excluded.received_at,snapshot=excluded.snapshot`)
        .run(snapshot.runId, snapshot.sequence, snapshot.startedAt, now.toISOString(), JSON.stringify(snapshot))
      const upsert = this.db.prepare(`INSERT INTO arb_scanner_trades VALUES (?,?,?)
        ON CONFLICT(hash) DO UPDATE SET record=excluded.record`)
      for (const trade of snapshot.trades) upsert.run(trade.hash.toLowerCase(), trade.submittedAt, JSON.stringify(trade))
      this.db.exec(`DELETE FROM arb_scanner_trades WHERE hash NOT IN
        (SELECT hash FROM arb_scanner_trades ORDER BY submitted_at DESC LIMIT 200); COMMIT`)
      return true
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  summary(now = Date.now()) {
    const row = this.db.prepare('SELECT received_at,snapshot FROM arb_scanner_snapshot WHERE id=1').get() as
      {received_at: string; snapshot: string} | undefined
    if (!row) return {connected: false, receivedAt: null, snapshot: null}
    const snapshot = SnapshotSchema.parse(JSON.parse(row.snapshot))
    return {connected: now - Date.parse(row.received_at) < 30_000 && snapshot.status !== 'stopped',
      receivedAt: row.received_at, snapshot: {...snapshot, trades: this.trades().slice(0, 20)}}
  }
  trades(): ScannerTrade[] {
    return this.db.prepare('SELECT record FROM arb_scanner_trades ORDER BY submitted_at DESC LIMIT 100').all()
      .map(row => TradeSchema.parse(JSON.parse(String(row.record))))
  }
}
