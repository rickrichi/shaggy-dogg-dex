// src/lib/limit/cow.ts
//
// Limit orders through CoW Protocol. The user signs an EIP-712 order off-chain; CoW's solvers fill it
// only at or above the signed price, before it expires. The DEX deploys no contract, runs no keeper and
// never holds funds: the only on-chain step is the user's ERC-20 approval to CoW's vault relayer.
//
// Settlement, vault relayer and EIP-712 domain were checked on-chain for Base and Ethereum
// (domainSeparator() equals the hash of the domain below; vaultRelayer() equals COW_VAULT_RELAYER).
import { type Address, type Hex, keccak256, parseUnits, toBytes } from "viem";

export const COW_SETTLEMENT = "0x9008D19f58AAbD9eD0D60971565AA8510560ab41" as const;
export const COW_VAULT_RELAYER = "0xC92E8bdf79f0507f65a392b0ab4667716BFE0110" as const;
/** CoW's marker for the chain's native coin as the buy token (paid out unwrapped). */
export const COW_NATIVE_BUY_TOKEN = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE" as const;

const NETWORKS = {
  1: { api: "https://api.cow.fi/mainnet", explorer: "https://explorer.cow.fi" },
  8453: { api: "https://api.cow.fi/base", explorer: "https://explorer.cow.fi/base" },
} as const satisfies Record<number, { api: string; explorer: string }>;

export type LimitChainId = keyof typeof NETWORKS;

export function isLimitChain(chainId?: number): chainId is LimitChainId {
  return chainId !== undefined && chainId in NETWORKS;
}

export function cowOrderUrl(chainId: LimitChainId, uid: string): string {
  return `${NETWORKS[chainId].explorer}/orders/${uid}`;
}

/**
 * Partner fee: a share of each filled order's volume, paid by CoW to the DEX. CoW keeps 25% as a
 * service fee and pays the rest weekly in WETH on Ethereum once at least 0.001 WETH has accrued
 * (docs.cow.fi/governance/fees/partner-fee; their cap is 100 bps). The settlement contract still
 * pays the user at least the signed buyAmount, so the fee never fills an order below the limit
 * price; it means the market must beat the limit by about the fee before the order fills.
 */
export const PARTNER_FEE_BPS = 25;
export const PARTNER_FEE_RECIPIENT = "0x9dC0a2E92cC1f08050D2c5F560A45229CcF47C98" as const;

/** App data: the DEX as the order's origin, a limit-order class, and the partner fee. */
export const APP_DATA_JSON = JSON.stringify({
  appCode: "Shaggy Mutt DEX",
  metadata: {
    orderClass: { orderClass: "limit" },
    // partnerFee schema v1.1.0, referenced by app-data root schema v1.16.0.
    partnerFee: { volumeBps: PARTNER_FEE_BPS, recipient: PARTNER_FEE_RECIPIENT },
  },
  version: "1.16.0",
});
export const APP_DATA_HASH: Hex = keccak256(toBytes(APP_DATA_JSON));

export function cowDomain(chainId: LimitChainId) {
  return {
    name: "Gnosis Protocol",
    version: "v2",
    chainId,
    verifyingContract: COW_SETTLEMENT,
  } as const;
}

export const ORDER_TYPES = {
  Order: [
    { name: "sellToken", type: "address" },
    { name: "buyToken", type: "address" },
    { name: "receiver", type: "address" },
    { name: "sellAmount", type: "uint256" },
    { name: "buyAmount", type: "uint256" },
    { name: "validTo", type: "uint32" },
    { name: "appData", type: "bytes32" },
    { name: "feeAmount", type: "uint256" },
    { name: "kind", type: "string" },
    { name: "partiallyFillable", type: "bool" },
    { name: "sellTokenBalance", type: "string" },
    { name: "buyTokenBalance", type: "string" },
  ],
} as const;

export const CANCELLATION_TYPES = {
  OrderCancellations: [{ name: "orderUids", type: "bytes[]" }],
} as const;

export interface LimitOrder {
  sellToken: Address;
  buyToken: Address;
  receiver: Address;
  sellAmount: bigint;
  buyAmount: bigint;
  validTo: number;
  appData: Hex;
  feeAmount: bigint;
  kind: "sell";
  partiallyFillable: boolean;
  sellTokenBalance: "erc20";
  buyTokenBalance: "erc20";
}

/**
 * The minimum the order must pay out: sellAmount × limit price, in the buy token's base units,
 * rounded up so a fill can never come in below the price the user typed.
 */
export function minBuyAmount(
  sellAmount: bigint,
  sellDecimals: number,
  limitPrice: string,
  buyDecimals: number
): bigint {
  const PRICE_DECIMALS = 18;
  const price = parseUnits(limitPrice.trim(), PRICE_DECIMALS);
  if (sellAmount <= 0n || price <= 0n) return 0n;
  const num = sellAmount * price * 10n ** BigInt(buyDecimals);
  const den = 10n ** BigInt(sellDecimals + PRICE_DECIMALS);
  return (num + den - 1n) / den;
}

export function buildLimitOrder(p: {
  sellToken: Address;
  buyToken: Address;
  owner: Address;
  sellAmount: bigint;
  buyAmount: bigint;
  validTo: number;
}): LimitOrder {
  if (p.sellAmount <= 0n) throw new Error("Sell amount must be positive");
  if (p.buyAmount <= 0n) throw new Error("Limit price must be positive");
  if (p.sellToken.toLowerCase() === p.buyToken.toLowerCase()) {
    throw new Error("Sell and buy tokens must differ");
  }
  if (p.validTo <= Math.floor(Date.now() / 1000)) throw new Error("Expiry must be in the future");
  return {
    sellToken: p.sellToken,
    buyToken: p.buyToken,
    receiver: p.owner,
    sellAmount: p.sellAmount,
    buyAmount: p.buyAmount,
    validTo: p.validTo,
    appData: APP_DATA_HASH,
    // Limit orders carry no signed fee: CoW takes its fee from the surplus above the limit price.
    feeAmount: 0n,
    kind: "sell",
    partiallyFillable: false,
    sellTokenBalance: "erc20",
    buyTokenBalance: "erc20",
  };
}

export class CowApiError extends Error {
  constructor(
    message: string,
    readonly errorType?: string
  ) {
    super(message);
    this.name = "CowApiError";
  }
}

async function call<T>(chainId: LimitChainId, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${NETWORKS[chainId].api}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const text = await res.text();
  if (!res.ok) {
    let errorType: string | undefined;
    let description = text || res.statusText;
    try {
      const body = JSON.parse(text) as { errorType?: string; description?: string };
      errorType = body.errorType;
      description = body.description ?? description;
    } catch {
      // Non-JSON error body: keep the raw text.
    }
    throw new CowApiError(errorType ? `${errorType}: ${description}` : description, errorType);
  }
  return (text ? JSON.parse(text) : undefined) as T;
}

export interface MarketQuote {
  /** Total sold, fee included. */
  sellAmount: bigint;
  /** What the solvers would pay for it now, after fees. */
  buyAmount: bigint;
}

/** Current market rate for selling `sellAmount`, net of CoW's fee. Used for "Use market price". */
export async function fetchMarketQuote(
  chainId: LimitChainId,
  p: { sellToken: Address; buyToken: Address; owner: Address; sellAmount: bigint },
  signal?: AbortSignal
): Promise<MarketQuote> {
  const body = await call<{ quote: { sellAmount: string; buyAmount: string; feeAmount: string } }>(
    chainId,
    "/api/v1/quote",
    {
      method: "POST",
      body: JSON.stringify({
        sellToken: p.sellToken,
        buyToken: p.buyToken,
        from: p.owner,
        receiver: p.owner,
        kind: "sell",
        sellAmountBeforeFee: p.sellAmount.toString(),
        appData: APP_DATA_JSON,
        appDataHash: APP_DATA_HASH,
        signingScheme: "eip712",
        priceQuality: "fast",
      }),
      ...(signal ? { signal } : {}),
    }
  );
  return {
    sellAmount: BigInt(body.quote.sellAmount) + BigInt(body.quote.feeAmount),
    buyAmount: BigInt(body.quote.buyAmount),
  };
}

export async function submitLimitOrder(
  chainId: LimitChainId,
  order: LimitOrder,
  owner: Address,
  signature: Hex
): Promise<string> {
  return call<string>(chainId, "/api/v1/orders", {
    method: "POST",
    body: JSON.stringify({
      sellToken: order.sellToken,
      buyToken: order.buyToken,
      receiver: order.receiver,
      sellAmount: order.sellAmount.toString(),
      buyAmount: order.buyAmount.toString(),
      validTo: order.validTo,
      feeAmount: order.feeAmount.toString(),
      kind: order.kind,
      partiallyFillable: order.partiallyFillable,
      sellTokenBalance: order.sellTokenBalance,
      buyTokenBalance: order.buyTokenBalance,
      signingScheme: "eip712",
      signature,
      from: owner,
      appData: APP_DATA_JSON,
      appDataHash: order.appData,
    }),
  });
}

export type CowOrderStatus = "open" | "fulfilled" | "cancelled" | "expired" | "presignaturePending";

export interface CowOrder {
  uid: string;
  sellToken: Address;
  buyToken: Address;
  sellAmount: string;
  buyAmount: string;
  executedSellAmount: string;
  executedBuyAmount: string;
  validTo: number;
  creationDate: string;
  status: CowOrderStatus;
  class?: string;
}

export function fetchOrders(chainId: LimitChainId, owner: Address, signal?: AbortSignal) {
  return call<CowOrder[]>(chainId, `/api/v1/account/${owner}/orders?limit=20`, {
    ...(signal ? { signal } : {}),
  });
}

/** Off-chain cancellation: free, and takes effect for solvers immediately. */
export function cancelOrders(chainId: LimitChainId, orderUids: string[], signature: Hex) {
  return call<string>(chainId, "/api/v1/orders", {
    method: "DELETE",
    body: JSON.stringify({ orderUids, signature, signingScheme: "eip712" }),
  });
}
