import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { describe, expect, it, vi } from 'vitest'
import { AdminStore } from '../admin/store.js'
import { DEFAULT_SCANNER_OWNER } from '../admin/scanner-state.js'
import { ADMIN_COOKIE } from './admin.js'
import { LiveDeskRelay, allowedDeskRequest, mountPrivateArbRoutes } from './private-arb.js'

const owner = DEFAULT_SCANNER_OWNER
const origin = 'https://dex.example'
const token = 'desk_test_' + 'a'.repeat(40)
async function fixture(timeout = 1000, configured = true) {
  const store = new AdminStore(':memory:')
  const app = new Hono()
  const relay = new LiveDeskRelay(timeout)
  const other = '0x' + '1'.repeat(40)
  mountPrivateArbRoutes(app, { store, admins: [owner, other], owner, origin, relay, ...(configured ? { token } : {}) })
  const session = store.createSession(owner, 60000)
  const otherSession = store.createSession(other, 60000)
  const cookie = `${ADMIN_COOKIE}=${session.token}`
  const worker = randomUUID()
  const abort = new AbortController(); abort.abort()
  await relay.poll(worker, abort.signal)
  const machine = { Authorization: `Bearer ${token}` }
  return { app, relay, worker, cookie, machine, otherCookie: `${ADMIN_COOKIE}=${otherSession.token}` }
}
const settle = () => new Promise<void>(done => setImmediate(done))

describe('private live-account website relay', () => {
  it('requires the owner cookie for accounts and rejects the machine token as browser authority', async () => {
    const f = await fixture()
    for (const headers of [{}, f.machine, { Cookie: f.otherCookie }]) {
      const response = await f.app.request('/api/private-arb/api/kraken/account', { headers })
      expect([401, 403]).toContain(response.status)
      expect(response.headers.get('cache-control')).toContain('no-store')
    }
    expect((await f.app.request('/api/private-arb/status', { headers: { Cookie: f.cookie } })).status).toBe(200)
    expect((await f.app.request('/api/private-arb/status', { headers: { Cookie: f.cookie, Origin: 'https://foreign.example' } })).status).toBe(403)
  })
  it('requires the separate machine credential for polling and replies', async () => {
    const f = await fixture()
    expect((await f.app.request('/api/arb-desk/health')).status).toBe(401)
    expect((await f.app.request('/api/arb-desk/health', { headers: { Cookie: f.cookie } })).status).toBe(401)
    expect((await f.app.request('/api/arb-desk/health', { headers: f.machine })).status).toBe(200)
    const disabled = await fixture(1000, false)
    expect((await disabled.app.request('/api/arb-desk/health', { headers: f.machine })).status).toBe(503)
  })
  it('delivers a private account read only to its owner without exposing cookies to the worker', async () => {
    const f = await fixture()
    const pending = f.app.request('/api/private-arb/api/alpaca/account', { headers: { Cookie: f.cookie } })
    await settle()
    const batch = await (await f.app.request(`/api/arb-desk/work?worker=${f.worker}`, { headers: f.machine })).json()
    expect(batch.commands).toHaveLength(1)
    const command = batch.commands[0]
    expect(command).toMatchObject({ method: 'GET', path: '/api/alpaca/account', body: null })
    expect(JSON.stringify(command)).not.toContain(f.cookie)
    const reply = await f.app.request('/api/arb-desk/reply', { method: 'POST', headers: { ...f.machine, 'Content-Type': 'application/json' },
      body: JSON.stringify({ worker: f.worker, id: command.id, status: 200, body: { configured: true, mode: 'live' } }) })
    expect(reply.status).toBe(200)
    expect(await (await pending).json()).toEqual({ configured: true, mode: 'live' })
    expect(f.relay.answer(f.worker, command.id, { status: 200, body: {} })).toBe(false)
  })
  it('keeps original confirmations and IDs and rejects a missing Origin or trade intent', async () => {
    const f = await fixture()
    for (const headers of [{ Cookie: f.cookie }, { Cookie: f.cookie, Origin: origin }, { Cookie: f.cookie, 'X-Trade-Intent': 'live' }]) {
      expect((await f.app.request('/api/private-arb/api/live/execute', { method: 'POST', headers, body: '{}' })).status).toBe(403)
    }
    const body = { previewId: randomUUID(), requestId: randomUUID(), confirmLive: true }
    const pending = f.app.request('/api/private-arb/api/live/execute', { method: 'POST', headers: { Cookie: f.cookie, Origin: origin, 'X-Trade-Intent': 'live', 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    await settle()
    const commands = await f.relay.poll(f.worker)
    expect(commands?.[0]?.body).toEqual(body)
    expect(f.relay.answer(randomUUID(), commands![0]!.id, { status: 200, body: {} })).toBe(false)
    f.relay.answer(f.worker, commands![0]!.id, { status: 200, body: { state: 'fixture-completed' } })
    expect((await pending).status).toBe(200)
  })
  it('never requeues a claimed command after a timeout or creates orders on connection', async () => {
    const f = await fixture(25)
    const pending = f.relay.request('GET', '/api/kraken/account', null)
    const commands = await f.relay.poll(f.worker)
    expect(commands).toHaveLength(1)
    expect((await pending).status).toBe(504)
    const abort = new AbortController(); abort.abort()
    expect(await f.relay.poll(f.worker, abort.signal)).toEqual([])
  })
  it('rejects unsupported local paths and a second concurrent worker', async () => {
    const f = await fixture()
    expect((await f.app.request('/api/private-arb/api/withdraw', { headers: { Cookie: f.cookie } })).status).toBe(404)
    expect(await f.relay.poll(randomUUID())).toBeNull()
    for (const path of ['//evil.example/api/config', '/api/%2e%2e/config', '/api/config?url=http://evil.example', '/api/accounts/stream']) expect(allowedDeskRequest('GET', path)).toBe(false)
  })
  it('retains the active worker lease while it is completing an admitted command', async () => {
    const f = await fixture(60_000)
    const pending = f.relay.request('GET', '/api/kraken/account', null)
    const commands = await f.relay.poll(f.worker)
    const command = commands![0]!
    const later = Date.now() + 31_000
    try {
      vi.spyOn(Date, 'now').mockReturnValue(later)
      expect(f.relay.status().connected).toBe(true)
      expect(await f.relay.poll(randomUUID())).toBeNull()
    } finally {
      f.relay.answer(f.worker, command.id, { status: 200, body: {} })
      vi.restoreAllMocks()
    }
    expect((await pending).status).toBe(200)
  })
})
