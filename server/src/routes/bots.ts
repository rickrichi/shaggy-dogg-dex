// server/src/routes/bots.ts
// Authenticated bot telemetry, signal aggregation, risk limits, and alerts.
// - Write ingest (/api/arb-scanner/bots/*): Bearer ARB_SCANNER_INGEST_TOKEN (machine-to-machine).
// - Admin reads & mutations (/api/admin/bots/*): SIWE admin session cookie + same-origin + X-Admin-Request.

import { createHash, timingSafeEqual } from 'node:crypto'

import { bodyLimit } from 'hono/body-limit'
import { getCookie } from 'hono/cookie'
import { z } from 'zod'

import { BotTelemetryStore } from '../bots/store.js'
import { normalizeOrigin } from '../cors/origins.js'
import { rateLimit } from '../middleware/rateLimit.js'
import { ADMIN_COOKIE } from './admin.js'

import type { Hono, MiddlewareHandler } from 'hono'
import type { AdminStore } from '../admin/store.js'

export interface BotTelemetryRouteOptions {
  store: AdminStore
  admins: readonly string[]
  origin: string
  ingestToken?: string
}

const BotTypeSchema = z.enum(['arbitrage', 'stock_ml', 'stock_rl', 'custom'])
const BotStatusSchema = z.enum(['running', 'stopped', 'error'])
const SignalActionSchema = z.enum(['buy', 'sell', 'hold'])
const AlertSeveritySchema = z.enum(['info', 'warning', 'error', 'critical'])
const MetadataSchema = z.record(z.string().max(64), z.union([z.string().max(256), z.number(), z.boolean(), z.null()])).optional()

const HeartbeatInput = z.object({
  botId: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9._-]+$/),
  botType: BotTypeSchema,
  status: BotStatusSchema.default('running'),
  errorsToday: z.number().int().min(0).max(1_000_000).optional(),
  metadata: MetadataSchema,
})

const SignalInput = z.object({
  botId: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9._-]+$/),
  botType: BotTypeSchema,
  symbol: z.string().trim().min(1).max(32).regex(/^[A-Za-z0-9/_.-]+$/),
  action: SignalActionSchema,
  confidence: z.number().min(0).max(1),
  price: z.number().positive().finite().nullish(),
  size: z.number().nonnegative().finite().nullish(),
  metadata: MetadataSchema,
})

const AlertInput = z.object({
  severity: AlertSeveritySchema,
  alertType: z.string().trim().min(1).max(64),
  message: z.string().trim().min(1).max(500),
  botId: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9._-]+$/).nullish(),
  symbol: z.string().trim().min(1).max(32).regex(/^[A-Za-z0-9/_.-]+$/).nullish(),
  metadata: MetadataSchema,
})

const RiskConfigInput = z.object({
  trading_mode: z.enum(['paper', 'live']),
  signal_aggregation_strategy: z.enum(['weighted', 'voting']),
  min_signal_confidence: z.number().min(0.1).max(1),
  max_position_size_pct: z.number().min(0.01).max(1),
  max_daily_loss_pct: z.number().min(0.005).max(1),
  max_total_exposure_pct: z.number().min(0.05).max(1),
  weight_arbitrage: z.number().min(0).max(1),
  weight_stock_ml: z.number().min(0).max(1),
  weight_stock_rl: z.number().min(0).max(1),
  weight_custom: z.number().min(0).max(1),
})

export function mountBotTelemetryRoutes(app: Hono, opts: BotTelemetryRouteOptions) {
  const telemetry = new BotTelemetryStore(opts.store.db)
  const expectedOrigin = normalizeOrigin(opts.origin)

  const noStore: MiddlewareHandler = async (c, next) => {
    c.header('Cache-Control', 'private, no-store, max-age=0')
    c.header('Vary', 'Cookie')
    await next()
  }

  const requireAdmin: MiddlewareHandler = async (c, next) => {
    const origin = c.req.header('Origin')
    if (origin !== undefined && normalizeOrigin(origin) !== expectedOrigin) {
      return c.json({ error: 'Forbidden origin' }, 403)
    }
    if (c.req.method !== 'GET' && (origin === undefined || c.req.header('X-Admin-Request') !== '1')) {
      return c.json({ error: 'Missing same-origin admin request headers' }, 403)
    }
    const token = getCookie(c, ADMIN_COOKIE)
    const session = token ? opts.store.getSession(token) : null
    if (!session || !opts.admins.includes(session.address)) {
      return c.json({ error: 'Not signed in' }, 401)
    }
    return next()
  }

  const requireIngestToken: MiddlewareHandler = async (c, next) => {
    if (!opts.ingestToken) return c.json({ error: 'Telemetry bridge unavailable' }, 503)
    const presented = /^Bearer ([A-Za-z0-9_-]{32,256})$/.exec(c.req.header('Authorization') ?? '')?.[1] ?? ''
    const digest = (value: string) => createHash('sha256').update(value).digest()
    if (!presented || !timingSafeEqual(digest(presented), digest(opts.ingestToken))) {
      return c.json({ error: 'Unauthorized' }, 401)
    }
    return next()
  }

  // ── Admin UI endpoints (SIWE cookie) ────────────────────────────────────────
  app.use('/api/admin/bots/*', noStore, requireAdmin)

  app.get('/api/admin/bots/overview', (c) => c.json(telemetry.overview()))

  app.get('/api/admin/bots/signals/aggregate/:symbol', (c) => {
    const symbol = c.req.param('symbol')
    if (!/^[A-Za-z0-9/_.-]{1,32}$/.test(symbol)) {
      return c.json({ error: 'Invalid symbol' }, 400)
    }
    const windowRaw = Number(c.req.query('windowSeconds') ?? 300)
    const windowSeconds = Number.isFinite(windowRaw) ? Math.min(3600, Math.max(30, Math.trunc(windowRaw))) : 300
    return c.json(telemetry.aggregateSignals(symbol, windowSeconds))
  })

  app.put('/api/admin/bots/risk-limits', async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: 'Invalid JSON' }, 400)
    }
    const parsed = RiskConfigInput.safeParse(body)
    if (!parsed.success) return c.json({ error: 'Invalid risk configuration' }, 400)
    return c.json(telemetry.updateRiskConfig(parsed.data))
  })

  app.post('/api/admin/bots/alerts/:id/ack', (c) => {
    const ok = telemetry.acknowledgeAlert(c.req.param('id'))
    return ok ? c.json({ ok: true }) : c.json({ error: 'Alert not found' }, 404)
  })

  // ── Machine-to-machine ingest (Bearer ARB_SCANNER_INGEST_TOKEN) ─────────────
  app.use('/api/arb-scanner/bots/*', noStore, requireIngestToken)
  app.use(
    '/api/arb-scanner/bots/*',
    rateLimit({ windowMs: 60_000, max: 240, identify: () => 'private-bots-ingest' }),
  )
  app.use(
    '/api/arb-scanner/bots/*',
    bodyLimit({ maxSize: 16_384, onError: (c) => c.json({ error: 'Payload too large' }, 413) }),
  )

  app.post('/api/arb-scanner/bots/heartbeat', async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: 'Invalid JSON' }, 400)
    }
    const parsed = HeartbeatInput.safeParse(body)
    if (!parsed.success) return c.json({ error: 'Invalid heartbeat payload' }, 400)
    const bot = telemetry.recordHeartbeat(parsed.data)
    return c.json({ ok: true, bot })
  })

  app.post('/api/arb-scanner/bots/signal', async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: 'Invalid JSON' }, 400)
    }
    const parsed = SignalInput.safeParse(body)
    if (!parsed.success) return c.json({ error: 'Invalid signal payload' }, 400)
    const signal = telemetry.recordSignal(parsed.data)
    const aggregate = telemetry.aggregateSignals(signal.symbol)
    return c.json({ ok: true, signal, aggregate }, 201)
  })

  app.post('/api/arb-scanner/bots/alert', async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: 'Invalid JSON' }, 400)
    }
    const parsed = AlertInput.safeParse(body)
    if (!parsed.success) return c.json({ error: 'Invalid alert payload' }, 400)
    const alert = telemetry.recordAlert(parsed.data)
    return c.json({ ok: true, alert }, 201)
  })

  return telemetry
}
