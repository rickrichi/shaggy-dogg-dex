import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { AgentError, json } from './contracts.js';

import type { Address, Hex } from 'viem';
import type { Token } from '../src/config/tokens.js';

export interface PlanCall { to: Address; data: Hex; value: string; kind: 'approval' | 'swap' }
interface PlanBase {
  id: string; wallet: Address; chainId: 8453; expiresAt: string; status: 'prepared' | 'submitted';
  calls: PlanCall[]; simulation: { ok: boolean; reason?: string }; transactionHashes: Hex[];
  createdAt: string; validatedAt?: number; validatedStep?: number;
}
export interface SwapPlan extends PlanBase {
  kind?: 'swap';
  summary: { sellToken: Token; buyToken: Token; sellAmount: string; quotedAmountOut: string; minimumAmountOut: string; venue: string; slippageBps: number; interfaceFeeBps: number; interfaceFeeAmount: string; netSellAmount: string; spender: Address };
}
/** A CoW Protocol limit order: approval transactions (if any), then an EIP-712 order signature. */
export interface LimitOrderPlan extends PlanBase {
  kind: 'limit_order';
  summary: { sellToken: Token; buyToken: Token; sellAmount: string; minimumBuyAmount: string; limitPrice: string; marketAmountOut: string | null; validTo: number; partnerFeeBps: number; spender: Address; settlement: Address };
  /** The exact EIP-712 message to sign, amounts as decimal strings. */
  order: { sellToken: Address; buyToken: Address; receiver: Address; sellAmount: string; buyAmount: string; validTo: number; appData: Hex; feeAmount: string; kind: 'sell'; partiallyFillable: boolean; sellTokenBalance: 'erc20'; buyTokenBalance: 'erc20' };
  orderUid?: Hex;
}
export type Plan = SwapPlan | LimitOrderPlan;
export class PlanStore {
  readonly db: DatabaseSync;
  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS plans (id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS challenges (nonce TEXT PRIMARY KEY, planId TEXT NOT NULL, wallet TEXT NOT NULL, message TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS receipts (hash TEXT PRIMARY KEY, planId TEXT NOT NULL);`);
  }
  create<P extends Plan>(plan: Omit<P, 'id'>): P { const saved = { ...plan, id: randomUUID() } as P; this.save(saved); return saved; }
  save(plan: Plan) { this.db.prepare('INSERT INTO plans(id,body) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(plan.id, json(plan)); }
  get(id: string): Plan { const row = this.db.prepare('SELECT body FROM plans WHERE id=?').get(id) as { body: string } | undefined; if (!row) throw new AgentError('Plan not found', 404); return JSON.parse(row.body) as Plan; }
  assertActive(plan: Plan, wallet: string, allowExpired = false) {
    if (plan.wallet.toLowerCase() !== wallet.toLowerCase()) throw new AgentError('Connected wallet does not own this plan', 403);
    if (plan.status !== 'prepared' || (!allowExpired && Date.parse(plan.expiresAt) <= Date.now())) throw new AgentError('Plan expired or already submitted', 409);
  }
  challenge(plan: Plan, wallet: string, origin: string) {
    this.assertActive(plan, wallet, true);
    this.db.prepare('DELETE FROM challenges WHERE expires < ?').run(Date.now());
    const nonce = randomBytes(24).toString('hex');
    const expires = Date.now() + 120000;
    const message = `Lumsian DEX transaction review\nOrigin: ${origin}\nPlan: ${plan.id}\nWallet: ${wallet.toLowerCase()}\nChain: 8453\nStep: ${plan.transactionHashes.length}${plan.kind === 'limit_order' && plan.transactionHashes.length === plan.calls.length ? ' (order signature)' : ''}\nNonce: ${nonce}\nExpires: ${new Date(expires).toISOString()}\nThis signature authorizes review and receipt registration only. It does not authorize token transfers.`;
    this.db.prepare('INSERT INTO challenges VALUES (?,?,?,?,?)').run(nonce, plan.id, wallet.toLowerCase(), message, expires);
    return { message, nonce };
  }
  consumeChallenge(planId: string, wallet: string, message: string) {
    const row = this.db.prepare('DELETE FROM challenges WHERE planId=? AND wallet=? AND message=? AND expires>? RETURNING nonce').get(planId, wallet.toLowerCase(), message, Date.now());
    if (!row) throw new AgentError('Review challenge expired or already used', 409);
  }
  recordOrder(plan: LimitOrderPlan, uid: Hex) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.get(plan.id);
      if (current.status !== 'prepared' || (current.kind === 'limit_order' && current.orderUid)) throw new AgentError('Order already recorded', 409);
      plan.orderUid = uid; plan.status = 'submitted';
      delete plan.validatedAt; delete plan.validatedStep;
      this.save(plan); this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  addReceipt(plan: Plan, hash: Hex) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.get(plan.id);
      if (current.transactionHashes.length !== plan.transactionHashes.length) throw new AgentError('Plan changed; reload review', 409);
      this.db.prepare('INSERT INTO receipts(hash,planId) VALUES (?,?)').run(hash.toLowerCase(), plan.id);
      plan.transactionHashes.push(hash);
      // A limit order is submitted only once its signed order is recorded, not after its approvals.
      plan.status = plan.kind !== 'limit_order' && plan.transactionHashes.length === plan.calls.length ? 'submitted' : 'prepared';
      delete plan.validatedAt; delete plan.validatedStep;
      this.save(plan); this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
}
