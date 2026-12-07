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
export const toolDefinitions = {
  get_portfolio: { scope: 'portfolio:read', description: 'Base native and registered ERC-20 balances; registry coverage only, no inferred USD values.', schema: z.object({ wallet: address }).strict() },
  get_token: { scope: 'chain:read', description: 'Resolve a registered Base token by symbol or address.', schema: z.object({ token }).strict() },
  get_swap_quotes: { scope: 'dex:quote', description: 'Compare Base DEX venues, including the existing 25bps input interface fee. Amounts are integer base units.', schema: swapInput },
  get_transaction: { scope: 'chain:read', description: 'Inspect a Base transaction and receipt. Does not broadcast.', schema: z.object({ hash: z.string().regex(/^0x[0-9a-fA-F]{64}$/) }).strict() },
  prepare_swap: { scope: 'dex:prepare', description: 'Prepare an expiring unsigned Base swap for review and connected-wallet signature in the DEX.', schema: swapInput },
} as const;
export type ToolName = keyof typeof toolDefinitions;
export const json = (value: unknown): string => JSON.stringify(value, (_, v: unknown) => typeof v === 'bigint' ? v.toString() : v);
export class AgentError extends Error { constructor(message: string, readonly status = 400) { super(message); } }
export interface Grant { active: true; connectionId: string; projectId: string; audience: string; scopes: string[]; networks: number[]; expiresAt: string }
