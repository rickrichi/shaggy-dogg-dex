import { z } from 'zod';

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const token = z.string().min(1).max(64);
export const swapInput = z.object({
  wallet: address,
  sellToken: token,
  buyToken: token,
  sellAmount: z.string().regex(/^[1-9][0-9]{0,76}$/).refine(v => BigInt(v) < 2n ** 256n, 'Amount exceeds uint256'),
  slippageBps: z.number().int().min(1).max(100).default(50),
  venue: z.string().max(50).optional(),
}).strict();
const baseUnits = z.string().regex(/^[0-9]{1,77}$/).refine(v => BigInt(v) < 2n ** 256n, 'Amount exceeds uint256');
/** A token amount as a decimal in whole-token units, e.g. "0.0559" WETH, as get_positions and get_portfolio report it. */
const tokenUnits = z.string().regex(/^[0-9]{1,60}(\.[0-9]{1,77})?$/, 'Decimal token amount, e.g. "0.0559"');
export const priceInput = z.object({
  tokens: z.array(z.object({ token, amount: baseUnits.optional(), units: tokenUnits.optional() }).strict()
    .refine(t => t.amount === undefined || t.units === undefined, 'Give amount or units, not both')).min(1).max(25),
}).strict();
const mevBotNames = ['overview', 'aave-ethereum', 'spark', 'arbitrage', 'atomic-bracketing', 'compound', 'morpho', 'euler', 'aave-arbitrum', 'aave-base', 'aave-optimism', 'aave-polygon', 'aave-avalanche'] as const;
export const limitInput = z.object({
  wallet: address,
  sellToken: token,
  buyToken: token,
  sellAmount: swapInput.shape.sellAmount,
  /** Minimum buy-token units per one whole sell token, as a decimal string. */
  limitPrice: z.string().regex(/^(?:0|[1-9][0-9]{0,30})(?:\.[0-9]{1,18})?$/).refine(v => /[1-9]/.test(v), 'Limit price must be positive'),
  expiryHours: z.number().int().min(1).max(720).default(24),
}).strict();
export const toolDefinitions = {
  get_portfolio: { scope: 'portfolio:read', description: 'Base native and registered ERC-20 balances; registry coverage only, no inferred USD values.', schema: z.object({ wallet: address }).strict() },
  get_token: { scope: 'chain:read', description: 'Resolve a registered Base token by symbol or address.', schema: z.object({ token }).strict() },
  get_swap_quotes: { scope: 'dex:quote', description: 'Compare Base DEX venues, including the existing 25bps input interface fee. Amounts are integer base units.', schema: swapInput },
  get_transaction: { scope: 'chain:read', description: 'Inspect a Base transaction and receipt. Does not broadcast.', schema: z.object({ hash: z.string().regex(/^0x[0-9a-fA-F]{64}$/) }).strict() },
  prepare_swap: { scope: 'dex:prepare', description: 'Prepare an expiring unsigned Base swap for review and connected-wallet signature in the DEX.', schema: swapInput },
  get_positions: { scope: 'portfolio:read', description: 'Staking, MRWD Pro staking locks, yield vaults and Uniswap V3 liquidity positions (wallet, MRWD staker or timelock) for a Base wallet, with token amounts, lock dates and pending MRWD rewards. Complements get_portfolio, which lists only wallet balances.', schema: z.object({ wallet: address }).strict() },
  prepare_limit_order: { scope: 'dex:prepare', description: 'Prepare an unsigned CoW Protocol limit order on Base: sell sellAmount (integer base units of an ERC-20; use WETH, not ETH) for at least limitPrice buy-token per whole sell token, open for expiryHours. Returns a reviewUrl where the wallet approves the CoW vault relayer and signs the order; it fills only at or above the limit. 25bps partner fee. Only when the user explicitly asks for a limit order.', schema: limitInput },
  get_prices: { scope: 'dex:quote', description: 'Price Base tokens in USD (USDC) from live DEX quotes. Pass units (decimal token amount exactly as get_positions or get_portfolio "formatted" report it, e.g. "0.0559") or amount (integer base units, e.g. portfolio "balance"), never both, for markValueUsd (amount × price) and saleValueUsd (what selling it all now returns, after price impact); report both when they differ. Each result echoes pricedUnits: check it matches the amount you meant. Interface fee excluded. Unpriceable tokens report an error, never a guess.', schema: priceInput },
  get_mev_status: { scope: 'mev:read', description: 'Read-only status of the operator’s MEV bots shown on dex.lumsian.com/mev. bot "overview" gives every bot’s health, state, restarts and headline totals; a bot name gives its full summary (newest entries first). Includes staleness. Cannot change any bot.', schema: z.object({ bot: z.enum(mevBotNames).default('overview') }).strict() },
  get_arb_execution: { scope: 'mev:read', description: 'Arbitrage bot execution report per part (base, ethereum, backrun): attempts, accepted, not included, reverted, landed, rates, realized profit and gas lost (ETH), lifetime and since restart, risk guardrails (paused, daily loss limit, consecutive failures), operator gas balance, daily P&L and the newest submissions with tx hashes (filter status e.g. "reverted"). diagnose:true checks up to 10 Base submissions on-chain: executor skip reason (Expired = landed after its target block, NoSpread, ExpectedTooLow), blocks late, fee, on-chain reverts replayed, plus a tally. Read-only.', schema: z.object({ part: z.enum(['all', 'base', 'ethereum', 'backrun']).default('all'), submissions: z.number().int().min(0).max(25).default(10), status: z.string().regex(/^[a-z_]{1,20}$/).optional(), diagnose: z.boolean().default(false) }).strict() },
  prepare_mev_tier2: { scope: 'mev:control', description: 'Prepare, never apply, a change to the arbitrage bot’s Tier 2 execution authority. Returns current state and a reviewUrl; only the executor-owner wallet signing on that page applies it. Use only when the user explicitly asks to change Tier 2.', schema: z.object({ enabled: z.boolean() }).strict() },
} as const;
export type ToolName = keyof typeof toolDefinitions;
export const json = (value: unknown): string => JSON.stringify(value, (_, v: unknown) => typeof v === 'bigint' ? v.toString() : v);
export class AgentError extends Error { constructor(message: string, readonly status = 400) { super(message); } }
export interface Grant { active: true; connectionId: string; projectId: string; audience: string; scopes: string[]; networks: number[]; expiresAt: string }
