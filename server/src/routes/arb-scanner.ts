import { createHash, timingSafeEqual } from 'node:crypto'
import { getCookie } from 'hono/cookie'
import { bodyLimit } from 'hono/body-limit'
import { ScannerState, SnapshotSchema, DEFAULT_SCANNER_OWNER } from '../admin/scanner-state.js'
import { normalizeOrigin } from '../cors/origins.js'
import { rateLimit } from '../middleware/rateLimit.js'
import { ADMIN_COOKIE } from './admin.js'
import type { Hono, MiddlewareHandler } from 'hono'
import type { AdminStore } from '../admin/store.js'

export interface ScannerRouteOptions {
  store: AdminStore
  admins: readonly string[]
  origin: string
  owner?: string
  ingestToken?: string
}

export function mountScannerRoutes(app: Hono, opts: ScannerRouteOptions) {
  const state = new ScannerState(opts.store.db)
  const owner = (opts.owner ?? DEFAULT_SCANNER_OWNER).toLowerCase()
  const noStore: MiddlewareHandler = async (c, next) => {
    c.header('Cache-Control', 'private, no-store, max-age=0')
    c.header('Vary', 'Cookie')
    await next()
  }
  const ownerOnly: MiddlewareHandler = async (c, next) => {
    const origin = c.req.header('Origin')
    if (origin && normalizeOrigin(origin) !== normalizeOrigin(opts.origin)) return c.json({error: 'Forbidden origin'}, 403)
    const token = getCookie(c, ADMIN_COOKIE)
    const session = token ? opts.store.getSession(token) : null
    if (!session || !opts.admins.includes(session.address)) return c.json({error: 'Not signed in'}, 401)
    if (session.address.toLowerCase() !== owner) return c.json({error: 'Owner access required'}, 403)
    return next()
  }
  app.use('/api/admin/arb-scanner/*', noStore, ownerOnly)
  app.get('/api/admin/arb-scanner/session', c => {
    const session = opts.store.getSession(getCookie(c, ADMIN_COOKIE)!)!
    return c.json({address: session.address, expiresAt: session.expiresAt})
  })
  app.get('/api/admin/arb-scanner/summary', c => c.json(state.summary()))
  app.get('/api/admin/arb-scanner/trades', c => c.json({trades: state.trades()}))

  // Machine-to-machine ingestion has no public read method. Browser sessions cannot authorize it.
  app.use('/api/arb-scanner/ingest', noStore)
  app.use('/api/arb-scanner/ingest', async (c, next) => {
    if (!opts.ingestToken) return c.json({error: 'Telemetry bridge unavailable'}, 503)
    const presented = /^Bearer ([A-Za-z0-9_-]{32,256})$/.exec(c.req.header('Authorization') ?? '')?.[1] ?? ''
    const digest = (value: string) => createHash('sha256').update(value).digest()
    if (!presented || !timingSafeEqual(digest(presented), digest(opts.ingestToken))) return c.json({error: 'Unauthorized'}, 401)
    return next()
  })
  app.use('/api/arb-scanner/ingest', rateLimit({windowMs: 60_000, max: 120, identify: () => 'private-scanner-ingest'}))
  app.use('/api/arb-scanner/ingest', bodyLimit({maxSize: 65_536, onError: c => c.json({error: 'Telemetry too large'}, 413)}))
  app.post('/api/arb-scanner/ingest', async c => {
    let body: unknown
    try { body = await c.req.json() } catch { return c.json({error: 'Invalid telemetry'}, 400) }
    const parsed = SnapshotSchema.safeParse(body)
    if (!parsed.success) return c.json({error: 'Invalid telemetry'}, 400)
    const now = new Date()
    if (Math.abs(now.getTime() - Date.parse(parsed.data.sentAt)) > 120_000) return c.json({error: 'Stale telemetry'}, 400)
    if (!state.accept(parsed.data, now)) return c.json({error: 'Older telemetry already superseded'}, 409)
    return c.json({ok: true})
  })
  return state
}
