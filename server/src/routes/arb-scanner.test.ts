import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { createSiweMessage } from 'viem/siwe'
import { describe, expect, it } from 'vitest'
import { AdminStore } from '../admin/store.js'
import { ScannerState } from '../admin/scanner-state.js'
import { ADMIN_COOKIE, mountAdminRoutes } from './admin.js'
import { mountScannerRoutes } from './arb-scanner.js'

const origin = 'http://localhost:5173'
const owner = privateKeyToAccount(generatePrivateKey())
const otherAdmin = privateKeyToAccount(generatePrivateKey())
const token = 'test_telemetry_token_123456789012345678901234567890'
const hash = `0x${'a'.repeat(64)}`
function snapshot(sequence = 1) {
  return {version: 1, runId: randomUUID(), sequence, sentAt: new Date().toISOString(),
    startedAt: new Date(Date.now() - 1000).toISOString(), source: 'arb-scanner.mjs', mode: 'live',
    router: '0x67def53adffdbbce8d6f5c9761f91fb2258a5292', status: 'scanning',
    lastScanAt: new Date().toISOString(), lastBlock: '123', markets: [{symbol: 'WETH', venues: 3}],
    counters: {scans: 1, opportunities: 1, sent: 1, confirmed: 0, reverted: 0, reportedProfitUsdc: '0', estimatedGasSpentUsdc: '0'},
    limits: {minProfitUsdc: '50000', maxGasSpendUsdc: '500000', intervalMs: 1500, sizesUsdc: ['50000000']},
    bestRoute: null, trades: [{hash, status: 'submitted', submittedAt: new Date().toISOString(), settledAt: null,
      pair: 'WETH/USDC', buyVenue: 'buy', sellVenue: 'sell', borrowUsdc: '50000000', expectedNetUsdc: '50000',
      profitUsdc: null, executionFeeWei: null, l1FeeWei: null, gasCostUsdcEstimate: null, blockNumber: null}]}
}
function setup(ingestToken: string | undefined = token) {
  const store = new AdminStore(':memory:')
  const app = new Hono()
  const admins = [owner.address.toLowerCase(), otherAdmin.address.toLowerCase()]
  mountAdminRoutes(app, {store, admins, origin, sessionHours: 8, secureCookie: false})
  const state = mountScannerRoutes(app, {store, admins, origin, owner: owner.address,
    ...(ingestToken ? {ingestToken} : {})})
  return {store, app, state, admins}
}
async function login(app: Hono, account = owner) {
  const {nonce} = await (await app.request('/api/admin/nonce')).json() as {nonce: string}
  const message = createSiweMessage({domain: 'localhost:5173',uri: origin,address: account.address,version: '1',chainId: 8453,nonce,issuedAt: new Date()})
  const signature = await account.signMessage({message})
  const res = await app.request('/api/admin/login', {method: 'POST',headers: {'Content-Type':'application/json',Origin:origin,'X-Admin-Request':'1'},body:JSON.stringify({message,signature})})
  expect(res.status).toBe(200)
  return res.headers.get('set-cookie')!.split(';')[0]!
}
const ingest = (app: Hono, body: unknown, bearer = token) => app.request('/api/arb-scanner/ingest', {
  method: 'POST', headers: {'Content-Type': 'application/json', Authorization: `Bearer ${bearer}`}, body: JSON.stringify(body),
})

describe('owner-only scanner telemetry', () => {
  it('requires a signed owner session for every read endpoint; no public aliases', async () => {
    const {app} = setup()
    await ingest(app, snapshot())
    for (const path of ['session','summary','trades']) {
      const response = await app.request(`/api/admin/arb-scanner/${path}`)
      expect(response.status).toBe(401)
      expect(response.headers.get('cache-control')).toContain('no-store')
      expect(await response.text()).not.toContain(hash)
    }
    expect((await app.request('/api/arb-scanner/summary')).status).toBe(404)
    expect((await app.request('/api/arb-scanner/ingest')).status).toBe(401)
    expect((await app.request('/api/arb-scanner/ingest',{headers:{Authorization:`Bearer ${token}`}})).status).toBe(404)
  })
  it('refuses a different wallet even when it is an authorized DEX admin', async () => {
    const {app} = setup()
    const cookie = await login(app, otherAdmin)
    for (const path of ['session','summary','trades'])
      expect((await app.request(`/api/admin/arb-scanner/${path}`, {headers:{Cookie:cookie}})).status).toBe(403)
  })
  it('exposes real snapshots and trades only to the owner, with private cache headers', async () => {
    const {app} = setup()
    const payload = snapshot()
    expect((await ingest(app,payload)).status).toBe(200)
    const cookie = await login(app)
    const res = await app.request('/api/admin/arb-scanner/summary', {headers:{Cookie:cookie}})
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(await res.json()).toMatchObject({connected:true,snapshot:{source:'arb-scanner.mjs',counters:{sent:1}}})
    expect(await (await app.request('/api/admin/arb-scanner/trades',{headers:{Cookie:cookie}})).json()).toMatchObject({trades:[{hash}]})
  })
  it('revokes access immediately on logout, expiry or owner allowlist removal', async () => {
    const {app,store,admins} = setup()
    const cookie = await login(app)
    admins.splice(0,1)
    expect((await app.request('/api/admin/arb-scanner/summary',{headers:{Cookie:cookie}})).status).toBe(401)
    admins.push(owner.address.toLowerCase())
    const expired = store.createSession(owner.address.toLowerCase(),-1000)
    expect((await app.request('/api/admin/arb-scanner/summary',{headers:{Cookie:`${ADMIN_COOKIE}=${expired.token}`}})).status).toBe(401)
    await app.request('/api/admin/logout',{method:'POST',headers:{Cookie:cookie,Origin:origin,'X-Admin-Request':'1'}})
    expect((await app.request('/api/admin/arb-scanner/summary',{headers:{Cookie:cookie}})).status).toBe(401)
  })
  it('blocks foreign browser origins even with an owner cookie', async () => {
    const {app} = setup()
    const cookie = await login(app)
    expect((await app.request('/api/admin/arb-scanner/summary',{headers:{Cookie:cookie,Origin:'https://other.example'}})).status).toBe(403)
  })
  it('requires the separate bridge credential; an owner session cannot publish telemetry', async () => {
    const {app} = setup()
    const cookie = await login(app)
    expect((await ingest(app,snapshot(),'wrong')).status).toBe(401)
    expect((await app.request('/api/arb-scanner/ingest',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify(snapshot())})).status).toBe(401)
    const disabled = setup('')
    expect((await ingest(disabled.app,snapshot())).status).toBe(503)
  })
  it('rejects malformed, stale and oversized payloads without persisting secrets', async () => {
    const {app,state} = setup()
    expect((await ingest(app,{...snapshot(),privateKey:'never-accepted'})).status).toBe(400)
    expect((await ingest(app,{...snapshot(),sentAt:new Date(Date.now()-300_000).toISOString()})).status).toBe(400)
    expect((await ingest(app,{data:'x'.repeat(70_000)})).status).toBe(413)
    expect(state.summary().snapshot).toBeNull()
  })
  it('preserves unknown L1 fee fields rather than recording them as zero', async () => {
    const {app,state} = setup()
    expect((await ingest(app,snapshot())).status).toBe(200)
    expect(state.trades()[0]?.l1FeeWei).toBeNull()
  })
  it('does not let an older sequence or run replace the latest view', async () => {
    const {app} = setup()
    const latest = snapshot(5)
    expect((await ingest(app,latest)).status).toBe(200)
    expect((await ingest(app,{...latest,sequence:4})).status).toBe(409)
    expect((await ingest(app,{...latest,runId:randomUUID(),startedAt:new Date(Date.now()-5000).toISOString()})).status).toBe(409)
  })
  it('survives state-store recreation and marks an expired heartbeat offline', async () => {
    const {store,state} = setup()
    const payload = snapshot()
    const parsed = (await import('../admin/scanner-state.js')).SnapshotSchema.parse(payload)
    state.accept(parsed,new Date(Date.now()-40_000))
    const restored = new ScannerState(store.db)
    expect(restored.summary()).toMatchObject({connected:false,snapshot:{runId:payload.runId}})
    expect(restored.trades()).toHaveLength(1)
  })
  it('keeps receipt history visible when a newer scanner run starts with empty counters', async () => {
    const {app,state} = setup()
    const first = snapshot()
    expect((await ingest(app,first)).status).toBe(200)
    const second = {...snapshot(),startedAt:new Date(Date.now()-100).toISOString(),trades:[]}
    expect((await ingest(app,second)).status).toBe(200)
    expect(state.summary().snapshot?.trades[0]?.hash).toBe(hash)
  })
  it('accepts engine route, bid and raw loan metadata without losing the third leg', async () => {
    const {app,state} = setup()
    const meta = {path:['WETH','USDC','cbBTC','WETH'],venues:['Uni','Pancake','Slipstream'],
      loanAsset:'WETH',loanAmount:'10000000000000000',loanDecimals:18,estimatedBidUsdc:'50000'}
    const base = snapshot()
    const payload = {...base,source:'arb-engine.mjs',
      engine:{pools:12,loops:44,priceUpdates:99,currentBidShareBps:6500},
      limits:{...base.limits,kind:'netLoss',maxBidUsdc:'1000000',initialBidShareBps:6000},
      counters:{...base.counters,reportedProfitUsdc:'-100'},
      bestRoute:{...meta,pair:'WETH → USDC → cbBTC → WETH',buyVenue:'Uni',sellVenue:'Slipstream',
        borrowUsdc:'16000000',grossUsdc:'200000',estimatedGasUsdc:'70000',estimatedNetUsdc:'80000'},
      trades:base.trades.map(t => ({...t,...meta,profitUsdc:'-100'}))}
    expect((await ingest(app,payload)).status).toBe(200)
    expect(state.summary().snapshot?.bestRoute?.venues).toEqual(meta.venues)
    expect(state.trades()[0]?.loanAmount).toBe(meta.loanAmount)
    expect(state.summary().snapshot?.source).toBe('arb-engine.mjs')
  })
})
