import type { Address, Hex } from "viem";

export interface AgentToken {
  address: string;
  symbol: string;
  decimals: number;
}
export interface AgentPlan {
  id: string;
  kind?: "swap" | "limit_order";
  wallet: Address;
  chainId: number;
  expiresAt: string;
  status: "prepared" | "submitted";
  summary: {
    sellToken: AgentToken;
    buyToken: AgentToken;
    sellAmount: string;
    quotedAmountOut: string;
    minimumAmountOut: string;
    venue: string;
    slippageBps: number;
    interfaceFeeBps?: number;
    interfaceFeeAmount?: string;
    netSellAmount?: string;
    spender?: Address;
  };
  calls: Array<{ to: Address; data: Hex; value: string; kind: "approval" | "swap" }>;
  simulation: { ok: boolean; reason?: string };
  transactionHashes: Hex[];
}
/** A CoW Protocol limit order prepared by an agent: approvals, then one EIP-712 order signature. */
export interface AgentOrderPlan {
  id: string;
  kind: "limit_order";
  wallet: Address;
  chainId: number;
  expiresAt: string;
  status: "prepared" | "submitted";
  summary: {
    sellToken: AgentToken;
    buyToken: AgentToken;
    sellAmount: string;
    minimumBuyAmount: string;
    limitPrice: string;
    marketAmountOut: string | null;
    validTo: number;
    partnerFeeBps: number;
    spender: Address;
    settlement: Address;
  };
  order: {
    sellToken: Address;
    buyToken: Address;
    receiver: Address;
    sellAmount: string;
    buyAmount: string;
    validTo: number;
    appData: Hex;
    feeAmount: string;
    kind: "sell";
    partiallyFillable: boolean;
    sellTokenBalance: "erc20";
    buyTokenBalance: "erc20";
  };
  orderUid?: Hex;
  calls: Array<{ to: Address; data: Hex; value: string; kind: "approval" | "swap" }>;
  simulation: { ok: boolean; reason?: string };
  transactionHashes: Hex[];
}

/** Like reviewBlocker, but the last step of an order plan is a signature, not a call. */
export function orderBlocker(
  plan: AgentOrderPlan,
  wallet: string | undefined,
  chainId: number,
  now = Date.now()
): string | null {
  if (!wallet) return "Connect the wallet named in this plan.";
  if (wallet.toLowerCase() !== plan.wallet.toLowerCase())
    return "This plan belongs to another wallet.";
  if (chainId !== plan.chainId) return "Switch to Base to review this order.";
  if (plan.status === "submitted") return "This order has been submitted.";
  if (!Number.isFinite(Date.parse(plan.expiresAt)) || Date.parse(plan.expiresAt) <= now)
    return "This plan has expired. Ask the agent to prepare a new order.";
  return null;
}
export interface AgentCapability {
  name: string;
  scope: string;
  description: string;
  inputSchema?: unknown;
}
export interface AgentCapabilities {
  chainId: number;
  tools: AgentCapability[];
  execution: string;
  assistant?: { configured: boolean; providers?: AgentModelProvider[] };
}
export interface AgentModelProvider {
  id: string;
  label: string;
  model: string;
}

export async function agentRequest<T>(path: string, body?: unknown, token?: string): Promise<T> {
  const response = await fetch(`/api/agents${path}`, {
    method: body === undefined ? "GET" : "POST",
    cache: "no-store",
    headers: {
      Accept: "application/json",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(45_000),
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = payload as { message?: unknown; error?: unknown } | null;
    throw new Error(
      typeof error?.message === "string"
        ? error.message
        : typeof error?.error === "string"
          ? error.error
          : `Request failed (${response.status})`
    );
  }
  return payload as T;
}

/** A review can advance only for its bound wallet, chain, and unexpired plan. */
export function reviewBlocker(
  plan: AgentPlan,
  wallet: string | undefined,
  chainId: number,
  now = Date.now()
): string | null {
  if (!wallet) return "Connect the wallet named in this plan.";
  if (wallet.toLowerCase() !== plan.wallet.toLowerCase())
    return "This plan belongs to another wallet.";
  if (chainId !== plan.chainId) return "Switch to Base to review this transaction.";
  if (!Number.isFinite(Date.parse(plan.expiresAt)) || Date.parse(plan.expiresAt) <= now)
    return "This plan has expired. Prepare a new quote.";
  if (plan.status === "submitted" || plan.transactionHashes.length >= plan.calls.length)
    return "All calls in this plan have been submitted.";
  return null;
}
