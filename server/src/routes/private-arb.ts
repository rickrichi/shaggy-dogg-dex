import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { getCookie } from 'hono/cookie'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { normalizeOrigin } from '../cors/origins.js'
import { rateLimit } from '../middleware/rateLimit.js'
import { DEFAULT_SCANNER_OWNER } from '../admin/scanner-state.js'
import { ADMIN_COOKIE } from './admin.js'
import type { Hono, MiddlewareHandler } from 'hono'
import type { AdminStore } from '../admin/store.js'

export function allowedDeskRequest(method: string, path: string): boolean {
  if (!path.startsWith('/') || path.startsWith('//') || path.length > 4096) return false
  const url = new URL(path, 'http://desk.local')
  if (url.origin !== 'http://desk.local' || /[%\\]/.test(url.pathname) || url.hash) return false
  if ([...url.searchParams.keys()].some(key => !['symbol', 'notional', 'minNetBps', 'capital_usdc'].includes(key))) return false
  if (method === 'GET') return /^\/api\/(?:config|(?:kraken|alpaca)\/account|live\/(?:comparison|executions)|kraken\/(?:trading-permissions|triangular\/(?:scan|executions)))$/.test(url.pathname)
  return method === 'POST' && !url.search && /^\/api\/(?:live\/(?:preview|execute|executions\/[a-zA-Z0-9_-]{1,128}\/(?:reconcile|recover))|kraken\/triangular\/(?:execute|executions\/[a-zA-Z0-9_-]{1,128}\/reconcile))$/.test(url.pathname)
}

interface Answer { status: number; body: unknown }
interface Command {
  id: string; method: string; path: string; body: unknown; deadline: number; worker: string | null
  finish: (answer: Answer) => void
}
export class LiveDeskRelay {
  private worker: string | null = null
  private seen = 0
  private commands = new Map<string, Command>()
  private wake: (() => void) | null = null
  constructor(private readonly timeoutMs = 40_000) {}
  status() {
    const active = [...this.commands.values()].some(command => command.worker === this.worker && command.deadline > Date.now())
    return { connected: this.worker !== null && (Date.now() - this.seen < 30_000 || active) }
  }
  request(method: string, path: string, body: unknown): Promise<Answer> {
    if (!this.status().connected) return Promise.resolve({ status: 503, body: { detail: 'Your private live desk is offline. Start its website bridge on your PC.' } })
    if (this.commands.size >= 32) return Promise.resolve({ status: 429, body: { detail: 'The private live desk is busy. Retry shortly.' } })
    return new Promise(resolve => {
      const id = randomUUID()
      const timer = setTimeout(() => {
        this.commands.delete(id)
        resolve({ status: 504, body: { detail: 'The private desk response timed out. Check execution history before retrying an order.' } })
      }, this.timeoutMs)
      const command: Command = { id, method, path, body, deadline: Date.now() + this.timeoutMs, worker: null,
        finish: answer => { clearTimeout(timer); this.commands.delete(id); resolve(answer) } }
      this.commands.set(id, command)
      this.wake?.()
    })
  }
  async poll(worker: string, signal?: AbortSignal) {
    if (this.status().connected && this.worker !== worker) return null
    if (this.wake) return null
    this.worker = worker
    this.seen = Date.now()
    if (![...this.commands.values()].some(command => command.worker === null)) {
      await new Promise<void>(resolve => {
        const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); this.wake = null; resolve() }
        const timer = setTimeout(done, 8_000)
        this.wake = done
        if (signal?.aborted) done(); else signal?.addEventListener('abort', done, { once: true })
      })
    }
    this.seen = Date.now()
    return [...this.commands.values()].filter(command => command.worker === null && command.deadline > Date.now()).slice(0, 4).map(command => {
      command.worker = worker
      return { id: command.id, method: command.method, path: command.path, body: command.body, deadline: command.deadline }
    })
  }
  answer(worker: string, id: string, answer: Answer) {
    const command = this.commands.get(id)
    if (!command || command.worker !== worker) return false
    command.finish(answer)
    return true
  }
}

export function mountPrivateArbRoutes(app: Hono, opts: { store: AdminStore; admins: readonly string[];
  origin: string; owner?: string; token?: string; relay?: LiveDeskRelay }) {
  const relay = opts.relay ?? new LiveDeskRelay()
  const noStore: MiddlewareHandler = async (c, next) => {
    c.header('Cache-Control', 'private, no-store'); c.header('Vary', 'Cookie'); await next()
  }
  const ownerOnly: MiddlewareHandler = async (c, next) => {
    const origin = c.req.header('Origin')
    if (origin && normalizeOrigin(origin) !== normalizeOrigin(opts.origin)) return c.json({ detail: 'Forbidden origin' }, 403)
    const cookie = getCookie(c, ADMIN_COOKIE)
    const session = cookie ? opts.store.getSession(cookie) : null
    if (!session || !opts.admins.includes(session.address)) return c.json({ detail: 'Sign in with your owner wallet to connect live accounts.' }, 401)
    if (session.address.toLowerCase() !== (opts.owner ?? DEFAULT_SCANNER_OWNER).toLowerCase()) return c.json({ detail: 'Owner access required' }, 403)
    return next()
  }
  const machineOnly: MiddlewareHandler = async (c, next) => {
    if (!opts.token) return c.json({ detail: 'The private desk bridge token is not configured on the API.' }, 503)
    const candidate = /^Bearer ([A-Za-z0-9_-]{32,256})$/.exec(c.req.header('Authorization') ?? '')?.[1]
    const hash = (value: string) => createHash('sha256').update(value).digest()
    if (!candidate || !timingSafeEqual(hash(candidate), hash(opts.token))) return c.json({ detail: 'Unauthorized' }, 401)
    return next()
  }
  app.use('/api/private-arb/*', noStore, ownerOnly)
  app.use('/api/private-arb/*', rateLimit({ windowMs: 60_000, max: 120, identify: () => 'owner-live-desk', store: new Map() }))
  app.use('/api/private-arb/*', bodyLimit({ maxSize: 65_536 }))
  app.get('/api/private-arb/status', c => c.json(relay.status()))
  app.all('/api/private-arb/api/*', async c => {
    const url = new URL(c.req.url)
    const path = url.pathname.slice('/api/private-arb'.length) + url.search
    if (!allowedDeskRequest(c.req.method, path)) return c.json({ detail: 'Private desk endpoint unavailable' }, 404)
    let body: unknown = null
    if (c.req.method === 'POST') {
      if (normalizeOrigin(c.req.header('Origin') ?? '') !== normalizeOrigin(opts.origin) || c.req.header('X-Trade-Intent') !== 'live') {
        return c.json({ detail: 'This action requires the website Origin and explicit live trade intent.' }, 403)
      }
      const raw = await c.req.text()
      try { body = raw ? JSON.parse(raw) as unknown : null } catch { return c.json({ detail: 'Invalid request' }, 400) }
    }
    const answer = await relay.request(c.req.method, path, body)
    return new Response(JSON.stringify(answer.body), { status: answer.status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store', Vary: 'Cookie' } })
  })

  app.use('/api/arb-desk/*', noStore, machineOnly)
  app.use('/api/arb-desk/*', bodyLimit({ maxSize: 262_144 }))
  app.get('/api/arb-desk/health', c => c.json({ ok: true }))
  app.get('/api/arb-desk/work', async c => {
    const worker = z.uuid().safeParse(c.req.query('worker'))
    if (!worker.success) return c.json({ detail: 'Invalid worker' }, 400)
    const commands = await relay.poll(worker.data, c.req.raw.signal)
    return commands ? c.json({ commands }) : c.json({ detail: 'Another private desk bridge is already connected.' }, 409)
  })
  app.post('/api/arb-desk/reply', async c => {
    let raw: unknown
    try { raw = await c.req.json() } catch { return c.json({ detail: 'Invalid reply' }, 400) }
    const parsed = z.object({ worker: z.uuid(), id: z.uuid(), status: z.number().int().min(200).max(599), body: z.unknown() }).strict().safeParse(raw)
    if (!parsed.success) return c.json({ detail: 'Invalid reply' }, 400)
    return relay.answer(parsed.data.worker, parsed.data.id, parsed.data)
      ? c.json({ ok: true }) : c.json({ detail: 'Request is no longer pending' }, 404)
  })
  return relay
}
