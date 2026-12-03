// src/lib/revenue/dex-fees.ts — interface-fee income paid to the DEX fee recipient, read from public
// chain data (Blockscout's address APIs, then each candidate transaction's sender over RPC).
//
// Counted as fee income: ERC-20 transfers and native ETH internal transfers into the recipient from
//   - SwapFeeRouter (/swap, Base) — its only payments to the recipient are fees or, when the
//     recipient itself swaps, its own fee and refunds;
//   - the Uniswap v4 PoolManager inside Universal Router transactions (/v4 TAKE_PORTION).
// Transactions sent by the recipient itself are excluded: paying a fee to yourself is not income,
// and the recipient's own v4 swaps also receive their output from the PoolManager.
// CoW limit-order partner fees are paid weekly by CoW and are not tracked here.
import { type Address, getAddress, type Hex } from "viem";

import { SWAP_FEE_ROUTER } from "@/lib/amm/swap-fee";
import { INTERFACE_FEE_RECIPIENT, V4 } from "@/lib/amm/uniswap-v4";

export const FEE_RECIPIENT: Address = INTERFACE_FEE_RECIPIENT;
/** Neither fee existed before this (both went live 2026-11-30). */
export const FEES_LIVE_SINCE = "2026-11-30T00:00:00Z";

const EXPLORER: Record<1 | 8453, string> = {
  1: "https://eth.blockscout.com",
  8453: "https://base.blockscout.com",
};

export interface FeePayment {
  chainId: 1 | 8453;
  source: "/swap" | "/v4";
  tx: Hex;
  timestamp: string;
  /** Token address, or "native" for ETH. */
  token: Address | "native";
  symbol: string;
  decimals: number;
  amount: bigint;
}

/** The one RPC read this needs: who sent a transaction, and to which contract. */
export interface TxReader {
  getTransaction(args: { hash: Hex }): Promise<{ from: Address; to: Address | null }>;
}

interface BlockscoutPage<T> {
  items?: T[];
  next_page_params?: Record<string, unknown> | null;
}
interface TokenTransferItem {
  from?: { hash?: string };
  token?: { address_hash?: string; address?: string; symbol?: string; decimals?: string | null };
  total?: { value?: string; decimals?: string | null };
  transaction_hash?: string;
  timestamp?: string;
}
interface InternalTxItem {
  from?: { hash?: string };
  value?: string;
  transaction_hash?: string;
  timestamp?: string;
  success?: boolean;
}

async function pages<T extends { timestamp?: string }>(
  url: string,
  fetchImpl: typeof fetch,
  maxPages = 10
): Promise<T[]> {
  const out: T[] = [];
  let next: Record<string, unknown> | null | undefined;
  for (let i = 0; i < maxPages; i++) {
    const qs = next
      ? `&${new URLSearchParams(Object.entries(next).map(([k, v]) => [k, String(v)]))}`
      : "";
    const res = await fetchImpl(`${url}${qs}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Explorer answered ${res.status}`);
    const body = (await res.json()) as BlockscoutPage<T>;
    const items = body.items ?? [];
    out.push(...items);
    // Newest first: stop once a page reaches back before the fees existed.
    if (items.some((x) => (x.timestamp ?? "") < FEES_LIVE_SINCE)) break;
    next = body.next_page_params;
    if (!next) break;
  }
  return out.filter((x) => (x.timestamp ?? "") >= FEES_LIVE_SINCE);
}

/** Fee payments into the recipient on one chain (Base: /swap and /v4; Ethereum: /v4). */
export async function fetchFeePayments(
  chainId: 1 | 8453,
  client: TxReader,
  fetchImpl: typeof fetch = fetch
): Promise<FeePayment[]> {
  const base = `${EXPLORER[chainId]}/api/v2/addresses/${FEE_RECIPIENT}`;
  const feeRouter = SWAP_FEE_ROUTER[chainId]?.toLowerCase();
  const poolManager = V4[chainId].poolManager.toLowerCase();
  const universalRouter = V4[chainId].universalRouter.toLowerCase();
  const sourceOf = (from: string | undefined): FeePayment["source"] | null => {
    const f = (from ?? "").toLowerCase();
    if (feeRouter && f === feeRouter) return "/swap";
    if (f === poolManager) return "/v4";
    return null;
  };

  const [transfers, internals] = await Promise.all([
    pages<TokenTransferItem>(`${base}/token-transfers?type=ERC-20&filter=to`, fetchImpl),
    pages<InternalTxItem>(`${base}/internal-transactions?filter=to`, fetchImpl),
  ]);

  const candidates: FeePayment[] = [];
  for (const t of transfers) {
    const source = sourceOf(t.from?.hash);
    const tokenAddr = t.token?.address_hash ?? t.token?.address;
    if (!source || !tokenAddr || !t.transaction_hash || !t.total?.value) continue;
    candidates.push({
      chainId,
      source,
      tx: t.transaction_hash as Hex,
      timestamp: t.timestamp ?? "",
      token: getAddress(tokenAddr),
      symbol: t.token?.symbol ?? "?",
      decimals: Number(t.total.decimals ?? t.token?.decimals ?? 18),
      amount: BigInt(t.total.value),
    });
  }
  for (const t of internals) {
    const source = sourceOf(t.from?.hash);
    if (!source || t.success === false || !t.transaction_hash || !t.value || t.value === "0")
      continue;
    candidates.push({
      chainId,
      source,
      tx: t.transaction_hash as Hex,
      timestamp: t.timestamp ?? "",
      token: "native",
      symbol: "ETH",
      decimals: 18,
      amount: BigInt(t.value),
    });
  }

  // Keep only transactions someone else sent, to the router that charges the fee.
  const senders = new Map<string, { from: string; to: string | null }>();
  await Promise.all(
    [...new Set(candidates.map((c) => c.tx))].map(async (hash) => {
      const tx = await client.getTransaction({ hash });
      senders.set(hash, { from: tx.from.toLowerCase(), to: tx.to?.toLowerCase() ?? null });
    })
  );
  const me = FEE_RECIPIENT.toLowerCase();
  return candidates.filter((c) => {
    const s = senders.get(c.tx);
    if (!s || s.from === me) return false;
    return c.source === "/swap" ? s.to === feeRouter : s.to === universalRouter;
  });
}
