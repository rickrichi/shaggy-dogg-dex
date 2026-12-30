import { Hono } from 'hono'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { createSiweMessage } from 'viem/siwe'
import { describe, expect, it } from 'vitest'

import { AdminStore } from '../admin/store.js'
import { BotTelemetryStore } from '../bots/store.js'

import { mountAdminRoutes } from './admin.js'
import { mountBotTelemetryRoutes } from './bots.js'

const ORIGIN = 'http://localhost:5173'
const INGEST_TOKEN = 'test_ingest_token_1234567890_abcdef1234567890'
const admin = privateKeyToAccount(generatePrivateKey())

function setup(ingestToken: string | null = INGEST_TOKEN) {
  const store = new AdminStore(':memory:')
  const app = new Hono()
  const admins = [admin.address.toLowerCase()]
  mountAdminRoutes(app, {
    store,
    admins,
    origin: ORIGIN,
    sessionHours: 8,
    secureCookie: false,
    authRateLimitPerMinute: 10_000,
  })
  const telemetry = mountBotTelemetryRoutes(app, {
    store,
    admins,
    origin: ORIGIN,
    ...(ingestToken ? { ingestToken } : {}),
  })
  return { app, store, telemetry }
}

async function signIn(app: Hono) {
  const { nonce } = (await (await app.request('/api/admin/nonce')).json()) as { nonce: string }
  const message = createSiweMessage({
    domain: 'localhost:5173',
    uri: ORIGIN,
    address: admin.address,
    version: '1',
    chainId: 8453,
    nonce,
    issuedAt: new Date(),
  })
  const signature = await admin.signMessage({ message })
  const res = await app.request('/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN, 'X-Admin-Request': '1' },
    body: JSON.stringify({ message, signature }),
  })
  return res.headers.get('set-cookie')!.split(';')[0]!
}

describe('bot telemetry store & aggregation', () => {
  it('deduplicates signals per bot and normalizes weights so a chatty bot cannot outvote others', () => {
    const store = new AdminStore(':memory:')
    const telemetry = new BotTelemetryStore(store.db)
    const now = new Date('2026-12-30T00:00:00.000Z')

    // arbitrage bot spams 5 buy signals at 0.9 confidence (weight 0.3)
    for (let i = 0; i < 5; i++) {
      telemetry.recordSignal(
        { botId: 'arb-001', botType: 'arbitrage', symbol: 'ETH/USDC', action: 'buy', confidence: 0.9 },
        new Date(now.getTime() - (5 - i) * 1000),
      )
    }
    // stock_rl bot posts 1 sell signal at 0.95 confidence (weight 0.4)
    telemetry.recordSignal(
      { botId: 'rl-001', botType: 'stock_rl', symbol: 'ETH/USDC', action: 'sell', confidence: 0.95 },
      now,
    )

    const agg = telemetry.aggregateSignals('eth/usdc', 300, now)
    // buyScore = (0.9 * 0.3) / 0.7 = 0.3857, sellScore = (0.95 * 0.4) / 0.7 = 0.5429 -> below 0.7 min_confidence => hold
    expect(agg.bots_contributing).toBe(2)
    expect(agg.signal_count).toBe(6)
    expect(agg.action).toBe('hold')
    expect(agg.confidence).toBeCloseTo(0.5429, 3)

    // When both agree on buy with high confidence, normalized score exceeds min_signal_confidence
    telemetry.recordSignal(
      { botId: 'rl-001', botType: 'stock_rl', symbol: 'ETH/USDC', action: 'buy', confidence: 0.9 },
      new Date(now.getTime() + 1000),
    )
    const consensus = telemetry.aggregateSignals('ETH/USDC', 300, new Date(now.getTime() + 1000))
    expect(consensus.action).toBe('buy')
    expect(consensus.confidence).toBeCloseTo(0.9, 3)
  })

  it('tracks heartbeat staleness after 5 minutes', () => {
    const store = new AdminStore(':memory:')
    const telemetry = new BotTelemetryStore(store.db)
    const t0 = new Date('2026-12-30T00:00:00.000Z')
    telemetry.recordHeartbeat({ botId: 'base-flash-1', botType: 'arbitrage', status: 'running' }, t0)

    expect(telemetry.listBots(new Date(t0.getTime() + 60_000))[0]?.healthy).toBe(true)
    expect(telemetry.listBots(new Date(t0.getTime() + 6 * 60_000))[0]?.healthy).toBe(false)
  })
})

describe('bot telemetry HTTP routes', () => {
  it('enforces Bearer token on machine ingest and rejects unconfigured bridge', async () => {
    const disabled = setup(null)
    const unconfigured = await disabled.app.request('/api/arb-scanner/bots/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${INGEST_TOKEN}` },
      body: JSON.stringify({ botId: 'arb-1', botType: 'arbitrage', status: 'running' }),
    })
    expect(unconfigured.status).toBe(503)

    const { app } = setup()
    const badAuth = await app.request('/api/arb-scanner/bots/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong_token_0000000000000000000000' },
      body: JSON.stringify({ botId: 'arb-1', botType: 'arbitrage', status: 'running' }),
    })
    expect(badAuth.status).toBe(401)
  })

  it('accepts heartbeats, signals, and alerts via ingest token and serves/updates via SIWE admin session', async () => {
    const { app } = setup()
    expect((await app.request('/api/admin/bots/overview')).status).toBe(401)

    const authHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${INGEST_TOKEN}` }

    const hb = await app.request('/api/arb-scanner/bots/heartbeat', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ botId: 'base-arb-01', botType: 'arbitrage', status: 'running' }),
    })
    expect(hb.status).toBe(200)

    const sig = await app.request('/api/arb-scanner/bots/signal', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        botId: 'base-arb-01',
        botType: 'arbitrage',
        symbol: 'WETH/USDC',
        action: 'buy',
        confidence: 0.85,
        price: 3420.5,
      }),
    })
    expect(sig.status).toBe(201)
    const sigBody = (await sig.json()) as { aggregate: { action: string; confidence: number } }
    expect(sigBody.aggregate).toMatchObject({ action: 'buy', confidence: 0.85 })

    const alertRes = await app.request('/api/arb-scanner/bots/alert', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        severity: 'warning',
        alertType: 'slippage_guard',
        message: 'Base pool spread narrowed below threshold',
        botId: 'base-arb-01',
        symbol: 'WETH/USDC',
      }),
    })
    expect(alertRes.status).toBe(201)
    const { alert } = (await alertRes.json()) as { alert: { id: string } }

    const cookie = await signIn(app)
    const overviewRes = await app.request('/api/admin/bots/overview', { headers: { Cookie: cookie } })
    expect(overviewRes.status).toBe(200)
    const overview = (await overviewRes.json()) as {
      bots: Array<{ bot_id: string; healthy: boolean }>
      signals: Array<{ symbol: string }>
      alerts: Array<{ id: string }>
      aggregates: Array<{ symbol: string; action: string }>
      risk_config: { trading_mode: string }
    }
    expect(overview.bots[0]).toMatchObject({ bot_id: 'base-arb-01', healthy: true })
    expect(overview.signals[0]?.symbol).toBe('WETH/USDC')
    expect(overview.alerts[0]?.id).toBe(alert.id)
    expect(overview.aggregates[0]).toMatchObject({ symbol: 'WETH/USDC', action: 'buy' })
    expect(overview.risk_config.trading_mode).toBe('paper')

    // Missing X-Admin-Request on write is rejected
    const csrfBlocked = await app.request(`/api/admin/bots/alerts/${alert.id}/ack`, {
      method: 'POST',
      headers: { Cookie: cookie, Origin: ORIGIN },
    })
    expect(csrfBlocked.status).toBe(403)

    const ack = await app.request(`/api/admin/bots/alerts/${alert.id}/ack`, {
      method: 'POST',
      headers: { Cookie: cookie, Origin: ORIGIN, 'X-Admin-Request': '1' },
    })
    expect(ack.status).toBe(200)

    const riskUpdate = await app.request('/api/admin/bots/risk-limits', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        Origin: ORIGIN,
        'X-Admin-Request': '1',
      },
      body: JSON.stringify({
        trading_mode: 'paper',
        signal_aggregation_strategy: 'voting',
        min_signal_confidence: 0.65,
        max_position_size_pct: 0.25,
        max_daily_loss_pct: 0.05,
        max_total_exposure_pct: 0.7,
        weight_arbitrage: 0.5,
        weight_stock_ml: 0.25,
        weight_stock_rl: 0.25,
        weight_custom: 0.1,
      }),
    })
    expect(riskUpdate.status).toBe(200)
    expect(await riskUpdate.json()).toMatchObject({
      signal_aggregation_strategy: 'voting',
      max_daily_loss_pct: 0.05,
    })
  })
})
