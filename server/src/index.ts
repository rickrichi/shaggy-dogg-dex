// server/src/index.ts
import { serve } from '@hono/node-server'
import { getConnInfo } from '@hono/node-server/conninfo'
import { Hono } from 'hono'
import { createPublicClient, http } from 'viem'
import { base } from 'viem/chains'

import { corsActual } from './cors/actual.js'
// CORS
import { preflight } from './cors/preflight.js'
import { logRequests } from './middleware/log.js'
import { rateLimit } from './middleware/rateLimit.js'
import { withSecurityHeaders } from './middleware/security.js'
import { AdminStore } from './admin/store.js'
import { LaunchStore } from './launches/store.js'
import { SupabaseLaunchStore } from './launches/supabaseStore.js'
import { mountAdminRoutes } from './routes/admin.js'
import { mountScannerRoutes } from './routes/arb-scanner.js'
import { mountBotTelemetryRoutes } from './routes/bots.js'
import { mountPrivateArbRoutes } from './routes/private-arb.js'
import { mountCeDeFiRoutes } from './routes/cedefi.js'
// routes
import { mountFallback } from './routes/fallback.js'
import { mountHealth } from './routes/health.js'
import { mountLaunchRoutes } from './routes/launches.js'
import { mountPriceRoutes } from './routes/prices.js'
import { mountPaymasterRoutes } from './routes/paymaster.js'
import { mountQuoteRoutes } from './routes/quotes.js'
import { mountSupabaseDbWebhook } from './routes/webhooks/supabase_db.js'
import { normalizeIp } from './utils/ip.js'
// env & middleware
import { env } from './env.js'
import { handleChainProbe } from './chains/probe.js'

const app = new Hono()

// Helpful diagnostics
app.onError((err, c) => {
  console.error('UNHANDLED ERROR:', err)
  return c.text('Internal Server Error', 500)
})
app.notFound((c) => c.text('Not Found', 404))

// ----- Middleware order (top → bottom = run order) -----
// 1) request logging
app.use('*', logRequests)
// 2) preflight: short-circuits OPTIONS
app.use('*', preflight())
// 3) security headers
app.use('*', withSecurityHeaders)
// 4) CORS headers for non-OPTIONS
app.use('*', corsActual())

// ----- Test endpoint (for CORS verification) -----
app.get('/api/block', (c) => c.json({ ok: true, now: Date.now() }))

// ----- Health -----
mountHealth(app)

// Chain directory probes use a curated HTTPS allowlist and pinned public DNS.
app.all('/api/chains/probe', (c) => handleChainProbe(c.req.raw,
  getConnInfo(c).remote.address ?? 'unknown'))

// ----- Prices with rate limiting -----
app.use(
  '/api/prices/*',
  rateLimit({
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    max: env.RATE_LIMIT_MAX,
    identify: (ip) => `prices:${normalizeIp(ip)}`,
  }),
)
mountPriceRoutes(app) // paths at /api/prices/*

// ----- Quote Routes with rate limiting -----
app.use(
  '/api/quote',
  rateLimit({
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    max: env.RATE_LIMIT_MAX,
    identify: (ip) => `quote:${normalizeIp(ip)}`,
  }),
)
mountQuoteRoutes(app) // POST /api/quote

// ----- CeDeFi Bridge Routes -----
mountCeDeFiRoutes(app) // GET /api/cedefi/status, GET /api/cedefi/quote

app.use('/api/paymaster/*', rateLimit({
  windowMs: 60_000,
  max: 20,
  identify: (ip) => `paymaster:${normalizeIp(ip)}`,
}))
mountPaymasterRoutes(app, env)

// ----- Admin panel (wallet sign-in, local SQLite) -----
const adminStore = new AdminStore(env.ADMIN_DB_PATH)
mountAdminRoutes(app, {
  store: adminStore,
  admins: env.ADMIN_WALLETS,
  origin: env.ORIGIN,
  sessionHours: env.ADMIN_SESSION_HOURS,
  secureCookie: env.NODE_ENV === 'production',
})
mountScannerRoutes(app, {
  store: adminStore, admins: env.ADMIN_WALLETS, origin: env.ORIGIN,
  owner: env.ARB_SCANNER_OWNER_WALLET,
  ...(env.ARB_SCANNER_INGEST_TOKEN ? {ingestToken: env.ARB_SCANNER_INGEST_TOKEN} : {}),
})
mountBotTelemetryRoutes(app, {
  store: adminStore,
  admins: env.ADMIN_WALLETS,
  origin: env.ORIGIN,
  ...(env.ARB_SCANNER_INGEST_TOKEN ? { ingestToken: env.ARB_SCANNER_INGEST_TOKEN } : {}),
})
if (env.ADMIN_WALLETS.length === 0) {
  console.warn('Admin sign-in disabled: set ADMIN_WALLETS in server/.env')
}
mountPrivateArbRoutes(app, {
  store: adminStore, admins: env.ADMIN_WALLETS, origin: env.ORIGIN, owner: env.ARB_SCANNER_OWNER_WALLET,
  ...(env.ARB_SCANNER_INGEST_TOKEN ? { token: env.ARB_SCANNER_INGEST_TOKEN } : {}),
})

// ----- Launchpad launch tracking (verified on Base; Supabase when configured, else local SQLite) -----
if (Boolean(env.SUPABASE_URL) !== Boolean(env.SUPABASE_SERVICE_ROLE_KEY)) {
  throw new Error('Set both SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY, or neither')
}
const launchStore =
  env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY
    ? new SupabaseLaunchStore({ url: env.SUPABASE_URL, serviceKey: env.SUPABASE_SERVICE_ROLE_KEY })
    : new LaunchStore(env.LAUNCH_DB_PATH)
console.log(`Launch records: ${launchStore instanceof LaunchStore ? `SQLite ${env.LAUNCH_DB_PATH}` : 'Supabase'}`)
mountLaunchRoutes(app, {
  store: launchStore,
  client: createPublicClient({ chain: base, transport: http(env.BASE_RPC_URL) }),
})

// ----- Webhooks -----
mountSupabaseDbWebhook(app)

// ----- Fallback for non-API paths (after API routes) -----
mountFallback(app, { production: env.NODE_ENV === 'production', origin: env.ORIGIN })

// ----- Dev route listing (optional) -----
if (env.NODE_ENV !== 'production') {
  try {
    const { showRoutes } = await import('hono/dev')
    showRoutes(app)
  } catch (error) {
    console.warn('Dev route listing unavailable:', error instanceof Error ? error.message : error)
  }
}

// ----- Start server (single place) -----
const port = Number(env.PORT ?? process.env.PORT ?? 8788)
serve({ fetch: app.fetch, port }, () => {
  console.log(`API listening on http://localhost:${port}`)
})

export default app
