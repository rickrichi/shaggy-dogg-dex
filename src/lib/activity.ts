import {
  type Abi,
  decodeFunctionData,
  formatUnits,
  type Hex,
  parseAbi,
  toEventSelector,
} from "viem";

import {
  AERODROME_ROUTER_ABI,
  SUSHI_V3_SWAP_ROUTER_ABI,
  UNISWAP_V2_ROUTER_ABI,
  UNISWAP_V3_SWAP_ROUTER_02_ABI,
} from "@/config/abis";
import {
  getChainConfig,
  getEnvString,
  SUPPORTED_CHAIN_IDS,
  type SupportedChainId,
} from "@/config/chains";
import { BASE_V2_VENUES, BASE_V3_VENUES, UNISWAP_V2, UNISWAP_V3 } from "@/config/contracts";
import {
  NONFUNGIBLE_POSITION_MANAGER_ABI,
  NONFUNGIBLE_POSITION_MANAGER_BASE,
} from "@/lib/amm/uniswap-v3";
import { listLiquidityJourneyTransactions } from "@/lib/liquidity-journey";

export type ActivityAction =
  | "swap"
  | "approval"
  | "wrap"
  | "unwrap"
  | "liquidity-deposit"
  | "liquidity-withdrawal"
  | "fee-collection"
  | "transfer"
  | "contract";
export type TransactionStatus = "completed" | "pending" | "failed" | "unknown";
export type AlchemyTransferCategory = "external" | "erc20" | "erc721" | "erc1155";
export const ACTION_LABELS: Record<ActivityAction, string> = {
  swap: "Swap",
  approval: "Approval",
  wrap: "Wrap native token",
  unwrap: "Unwrap native token",
  "liquidity-deposit": "Add liquidity",
  "liquidity-withdrawal": "Remove liquidity",
  "fee-collection": "Collect fees",
  transfer: "Transfer",
  contract: "Contract interaction",
};
const MAX_TRANSFERS = 100;
const MAX_TRANSACTIONS = 40;
const HASH = /^0x[0-9a-fA-F]{64}$/;
const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const text = (v: unknown, fallback = "") => (typeof v === "string" ? v : fallback);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const bigint = (v: unknown): bigint | null => {
  try {
    return (typeof v === "string" && /^(0x[\da-f]+|\d+)$/i.test(v)) || typeof v === "bigint"
      ? BigInt(v)
      : null;
  } catch {
    return null;
  }
};
const number = (v: unknown) => {
  const n = bigint(v);
  return n !== null ? Number(n) : 0;
};

export interface ActivityTransfer {
  from: string;
  to: string;
  symbol: string;
  amount: string;
  tokenAddress: string | null;
  category: AlchemyTransferCategory;
}
export interface UserTransaction {
  hash: string;
  chainId: SupportedChainId;
  chainName: string;
  blockNumber: number;
  timeStamp: number;
  from: string;
  to: string;
  direction: "inbound" | "outbound";
  action: ActivityAction;
  status: TransactionStatus;
  transfers: ActivityTransfer[];
  /** null when the wallet did not initiate this transaction, or its receipt is unavailable. */
  gasFeeWei: string | null;
  gasFeePartial: boolean;
  nativeSymbol: string;
  verificationIncomplete: boolean;
}
export interface ActivitySnapshot {
  transactions: UserTransaction[];
  warnings: string[];
  scannedChains: number;
}
export interface ActivityStats {
  totalSwaps: number;
  totalTransactions: number;
  activeChains: number;
  totalVolumeEth: number;
  /** ETH/WETH legs only, not a price conversion of every token traded. */
  gasByCurrency: Array<{ symbol: string; wei: string; partial: boolean }>;
  unknownReceipts: number;
}
export interface RpcTransaction {
  from: string;
  to: string | null;
  input: string;
  value: string;
  blockNumber: string | null;
}
export interface RpcReceipt {
  status?: string;
  blockNumber?: string;
  gasUsed?: string;
  effectiveGasPrice?: string;
  l1Fee?: string;
  operatorFee?: string;
  operatorFeeScalar?: string;
  operatorFeeConstant?: string;
  /** Introduced by Jovian; a zero-valued field still identifies the fork. */
  daFootprintGasScalar?: string | number;
  logs?: Array<{ address: string; topics: string[]; data: string }>;
}

/** Sepolia ETH is kept separate from mainnet ETH; Polygon gas is POL, not ETH. */
export function nativeSymbol(chainId: number): string {
  return chainId === 137 ? "POL" : chainId === 11155111 ? "test ETH" : "ETH";
}

/** Arbitrum already includes L1 work in gasUsed. OP-stack receipts expose l1Fee separately. */
export function receiptGasFee(
  receipt: RpcReceipt,
  chainId: number,
  operatorFeeFork?: "isthmus" | "jovian"
): { wei: string | null; partial: boolean } {
  const gas = bigint(receipt.gasUsed);
  const price = bigint(receipt.effectiveGasPrice);
  if (gas === null || price === null) return { wei: null, partial: true };
  let total = gas * price;
  let partial = false;
  if (chainId === 8453 || chainId === 10) {
    const l1 = bigint(receipt.l1Fee);
    if (l1 === null) partial = true;
    else total += l1;
    const direct = bigint(receipt.operatorFee);
    const scalar = bigint(receipt.operatorFeeScalar);
    const constant = bigint(receipt.operatorFeeConstant);
    // Receipt extensions identify Jovian without guessing activation dates for a chain.
    // https://specs.optimism.io/protocol/jovian/exec-engine.html
    const marker = receipt.daFootprintGasScalar;
    const jovian =
      operatorFeeFork === "jovian" ||
      bigint(marker) !== null ||
      (typeof marker === "number" && Number.isInteger(marker) && marker >= 0);
    if (direct !== null) total += direct;
    else if (scalar !== null && constant !== null) {
      total += constant;
      if (scalar === 0n) {
        /* Both fork formulas contribute zero variable fee. */
      } else if (jovian) total += gas * scalar * 100n;
      else if (operatorFeeFork === "isthmus") total += (gas * scalar) / 1_000_000n;
      else partial = true; // Missing fork evidence: do not invent the variable operator fee.
    } else if (scalar !== null || constant !== null) partial = true;
  }
  return { wei: total.toString(), partial };
}

const MULTICALL_ABI = parseAbi([
  "function multicall(bytes[] data) payable returns (bytes[] results)",
  "function multicall(uint256 deadline,bytes[] data) payable returns (bytes[] results)",
  "function multicall(bytes32 previousBlockhash,bytes[] data) payable returns (bytes[] results)",
]);
const SWAP_EVENT = toEventSelector("Swap(address,address,int256,int256,uint160,uint128,int24)");
const SWAP_V2_EVENT = toEventSelector("Swap(address,uint256,uint256,uint256,uint256,address)");
const APPROVAL_EVENT = toEventSelector("Approval(address,address,uint256)");
const INCREASE_EVENT = toEventSelector("IncreaseLiquidity(uint256,uint128,uint256,uint256)");
const DECREASE_EVENT = toEventSelector("DecreaseLiquidity(uint256,uint128,uint256,uint256)");
const COLLECT_EVENT = toEventSelector("Collect(uint256,address,uint256,uint256)");
const TRANSFER_EVENT = toEventSelector("Transfer(address,address,uint256)");
function hasEvent(receipt: RpcReceipt, topic: string, address?: string): boolean {
  return Boolean(
    receipt.logs?.some(
      (log) => same(log.topics[0] ?? "", topic) && (!address || same(log.address, address))
    )
  );
}
function functionNames(data: string, abi: Abi, depth = 0): string[] {
  if (depth > 4 || !/^0x[\da-f]*$/i.test(data)) return [];
  try {
    const decoded = decodeFunctionData({ abi: [...abi, ...MULTICALL_ABI], data: data as Hex });
    if (decoded.functionName === "multicall") {
      const calls = decoded.args?.find((value) => Array.isArray(value));
      return Array.isArray(calls)
        ? calls
            .slice(0, 32)
            .flatMap((call) =>
              typeof call === "string" ? functionNames(call, abi, depth + 1) : []
            )
        : [];
    }
    return [decoded.functionName];
  } catch {
    return [];
  }
}
function routerAbi(chainId: number, to: string): Abi | null {
  if (UNISWAP_V2[chainId] && same(to, UNISWAP_V2[chainId]!.router)) return UNISWAP_V2_ROUTER_ABI;
  if (UNISWAP_V3[chainId] && same(to, UNISWAP_V3[chainId]!.router))
    return UNISWAP_V3_SWAP_ROUTER_02_ABI;
  if (chainId === 8453) {
    if (Object.values(BASE_V2_VENUES).some((v) => same(to, v.router))) return UNISWAP_V2_ROUTER_ABI;
    if (Object.values(BASE_V3_VENUES).some((v) => same(to, v.router)))
      return [...UNISWAP_V3_SWAP_ROUTER_02_ABI, ...SUSHI_V3_SWAP_ROUTER_ABI];
    if (same(to, "0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43")) return AERODROME_ROUTER_ABI;
  }
  return null;
}

/** Unrecognized calls remain contract interactions; token-transfer pairs alone never establish a swap. */
export function classifyActivity(
  tx: RpcTransaction,
  receipt: RpcReceipt,
  chainId: number
): ActivityAction {
  const to = tx.to ?? "";
  const selector = tx.input.slice(0, 10).toLowerCase();
  const success = receipt.status === "0x1";
  if (chainId === 8453 && same(to, NONFUNGIBLE_POSITION_MANAGER_BASE)) {
    const names = functionNames(tx.input, NONFUNGIBLE_POSITION_MANAGER_ABI);
    if (
      (names.includes("mint") || names.includes("increaseLiquidity")) &&
      (!success || hasEvent(receipt, INCREASE_EVENT, to))
    )
      return "liquidity-deposit";
    if (names.includes("decreaseLiquidity") && (!success || hasEvent(receipt, DECREASE_EVENT, to)))
      return "liquidity-withdrawal";
    if (names.includes("collect") && (!success || hasEvent(receipt, COLLECT_EVENT, to)))
      return "fee-collection";
  }
  const wrapped = UNISWAP_V2[chainId]?.wrappedNative;
  if (wrapped && same(to, wrapped)) {
    if (selector === "0xd0e30db0" && tx.input.length === 10) return "wrap";
    if (selector === "0x2e1a7d4d" && tx.input.length === 74) return "unwrap";
  }
  if (
    selector === "0x095ea7b3" &&
    tx.input.length === 138 &&
    (!success || hasEvent(receipt, APPROVAL_EVENT, to))
  )
    return "approval";
  const abi = routerAbi(chainId, to);
  if (abi) {
    const names = functionNames(tx.input, abi);
    if (
      names.some((name) => /^swap|^exactInput|^exactOutput/.test(name)) &&
      (!success || hasEvent(receipt, SWAP_EVENT) || hasEvent(receipt, SWAP_V2_EVENT))
    )
      return "swap";
    if (names.some((name) => name.startsWith("addLiquidity"))) return "liquidity-deposit";
    if (names.some((name) => name.startsWith("removeLiquidity"))) return "liquidity-withdrawal";
  }
  if (
    tx.input === "0x" ||
    tx.input === "" ||
    (["0xa9059cbb", "0x23b872dd"].includes(selector) &&
      (!success || hasEvent(receipt, TRANSFER_EVENT, to)))
  )
    return "transfer";
  return "contract";
}

interface Candidate {
  hash: string;
  timeStamp: number;
  blockNumber: number;
  transfers: ActivityTransfer[];
}
export function groupTransfers(raw: unknown[], owner: string): Candidate[] {
  const candidates = new Map<string, Candidate>();
  const seenTransfers = new Set<string>();
  for (const value of raw) {
    if (!object(value) || !HASH.test(text(value.hash))) continue;
    const from = text(value.from),
      to = text(value.to);
    if (!same(from, owner) && !same(to, owner)) continue;
    const category = text(value.category) as AlchemyTransferCategory;
    if (!["external", "erc20", "erc721", "erc1155"].includes(category)) continue;
    const rawContract = object(value.rawContract) ? value.rawContract : {};
    const metadata = object(value.metadata) ? value.metadata : {};
    const token = text(rawContract.address) || null;
    const displayValue =
      typeof value.value === "number" || typeof value.value === "string" ? String(value.value) : "";
    const amount = /^(?:\d+(?:\.\d*)?|\d*\.\d+)(?:e[+-]?\d+)?$/i.test(displayValue)
      ? displayValue
      : "—";
    const transfer: ActivityTransfer = {
      from,
      to,
      amount,
      symbol: text(value.asset, "Unknown token"),
      tokenAddress: token,
      category,
    };
    const hash = text(value.hash).toLowerCase();
    const unique =
      text(value.uniqueId) ||
      [
        hash,
        from.toLowerCase(),
        to.toLowerCase(),
        token,
        category,
        amount,
        text(value.tokenId),
      ].join(":");
    if (seenTransfers.has(unique)) continue;
    seenTransfers.add(unique);
    const parsedTime = Date.parse(text(metadata.blockTimestamp));
    const row = candidates.get(hash) ?? {
      hash,
      timeStamp: Number.isFinite(parsedTime) ? Math.floor(parsedTime / 1000) : 0,
      blockNumber: number(value.blockNum),
      transfers: [],
    };
    row.transfers.push(transfer);
    candidates.set(hash, row);
  }
  return [...candidates.values()];
}
export function summarizeActivity(transactions: UserTransaction[]): ActivityStats {
  const distinct = [
    ...new Map(transactions.map((tx) => [`${tx.chainId}:${tx.hash.toLowerCase()}`, tx])).values(),
  ];
  const gas = new Map<string, { wei: bigint; partial: boolean }>();
  let volume = 0;
  for (const tx of distinct) {
    if (tx.direction === "outbound") {
      const current = gas.get(tx.nativeSymbol) ?? { wei: 0n, partial: false };
      current.wei += tx.gasFeeWei !== null ? BigInt(tx.gasFeeWei) : 0n;
      current.partial ||= tx.gasFeePartial || tx.gasFeeWei === null;
      gas.set(tx.nativeSymbol, current);
    }
    if (
      tx.action !== "swap" ||
      tx.status !== "completed" ||
      tx.direction !== "outbound" ||
      tx.chainId === 11155111 ||
      tx.chainId === 137
    )
      continue;
    // Count only one ETH/WETH leg, preferring the spend side, never POL or an arbitrary token.
    const legs = tx.transfers.filter(
      (t) =>
        (t.symbol === "ETH" && t.category === "external") ||
        (t.tokenAddress !== null && same(t.tokenAddress, UNISWAP_V2[tx.chainId]!.wrappedNative))
    );
    const outbound = legs.filter((t) => same(t.from, tx.from));
    const values = (outbound.length ? outbound : legs.filter((t) => same(t.to, tx.from)))
      .map((t) => Number(t.amount))
      .filter((n) => Number.isFinite(n) && n >= 0);
    // A tx can report native value and its wrapped representation; use the largest rather than double-counting.
    if (values.length) volume += Math.max(...values);
  }
  return {
    totalSwaps: distinct.filter(
      (tx) => tx.action === "swap" && tx.status === "completed" && tx.direction === "outbound"
    ).length,
    totalTransactions: distinct.length,
    activeChains: new Set(distinct.map((tx) => tx.chainId)).size,
    totalVolumeEth: volume,
    gasByCurrency: [...gas].map(([symbol, value]) => ({
      symbol,
      wei: value.wei.toString(),
      partial: value.partial,
    })),
    unknownReceipts: distinct.filter((tx) => tx.verificationIncomplete).length,
  };
}

export type ActivityRpc = (
  chainId: SupportedChainId,
  method: string,
  params: unknown[],
  signal?: AbortSignal
) => Promise<unknown>;
export const activityRpc: ActivityRpc = async (chainId, method, params, signal) => {
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 12_000);
  const onAbort = () => abort.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  if (signal?.aborted) abort.abort();
  try {
    const response = await fetch(getEnvString(getChainConfig(chainId).envKey), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: abort.signal,
    });
    if (!response.ok) throw new Error("RPC request failed");
    const payload: unknown = await response.json();
    if (!object(payload) || payload.error || !("result" in payload))
      throw new Error("RPC method unavailable");
    return payload.result;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", onAbort);
  }
};
async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const result = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        result[index] = await fn(items[index]!);
      }
    })
  );
  return result;
}
export interface LoadActivityOptions {
  signal?: AbortSignal;
  rpc?: ActivityRpc;
  chains?: readonly SupportedChainId[];
  knownTransactions?: Array<{ hash: string; chainId: number; submittedAt: number }>;
}
export async function loadUserActivity(
  owner: string,
  options: LoadActivityOptions = {}
): Promise<ActivitySnapshot> {
  const rpc = options.rpc ?? activityRpc;
  const known = options.knownTransactions ?? listLiquidityJourneyTransactions(owner);
  const chains = options.chains ?? SUPPORTED_CHAIN_IDS;
  const results = await mapLimit([...chains], 2, async (chainId) => {
    const warnings: string[] = [];
    let raw: unknown[] = [];
    const config = getChainConfig(chainId);
    const pages = await Promise.allSettled(
      ["fromAddress", "toAddress"].map((key) =>
        rpc(
          chainId,
          "alchemy_getAssetTransfers",
          [
            {
              [key]: owner,
              category: ["external", "erc20", "erc721", "erc1155"],
              withMetadata: true,
              excludeZeroValue: false,
              maxCount: `0x${MAX_TRANSFERS.toString(16)}`,
              order: "desc",
            },
          ],
          options.signal
        )
      )
    );
    for (const page of pages) {
      if (
        page.status === "fulfilled" &&
        object(page.value) &&
        Array.isArray(page.value.transfers)
      ) {
        raw = raw.concat(page.value.transfers);
        if (page.value.pageKey)
          warnings.push(`${config.name}: showing the latest transfer page only.`);
      } else
        warnings.push(
          `${config.name}: transfer history unavailable; showing locally recorded transactions where available.`
        );
    }
    const candidates = new Map(groupTransfers(raw, owner).map((row) => [row.hash, row]));
    for (const tx of known.filter((tx) => tx.chainId === chainId && HASH.test(tx.hash))) {
      const hash = tx.hash.toLowerCase();
      if (!candidates.has(hash))
        candidates.set(hash, {
          hash,
          timeStamp: Math.floor(tx.submittedAt / 1000),
          blockNumber: 0,
          transfers: [],
        });
    }
    const rows = [...candidates.values()].sort((a, b) => b.timeStamp - a.timeStamp);
    if (rows.length > MAX_TRANSACTIONS)
      warnings.push(
        `${config.name}: verification is limited to the latest ${MAX_TRANSACTIONS} transactions.`
      );
    const transactions = await mapLimit(rows.slice(0, MAX_TRANSACTIONS), 4, async (row) => {
      if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const [txResult, receiptResult] = await Promise.allSettled([
        rpc(chainId, "eth_getTransactionByHash", [row.hash], options.signal),
        rpc(chainId, "eth_getTransactionReceipt", [row.hash], options.signal),
      ]);
      const txRaw =
        txResult.status === "fulfilled" && object(txResult.value) ? txResult.value : null;
      const validTx =
        txRaw &&
        typeof txRaw.from === "string" &&
        /^0x[0-9a-f]{40}$/i.test(txRaw.from) &&
        typeof txRaw.input === "string" &&
        (!("hash" in txRaw) || same(text(txRaw.hash), row.hash)) &&
        (row.transfers.length > 0 || same(txRaw.from, owner));
      const tx: RpcTransaction | null = validTx
        ? {
            from: text(txRaw.from),
            to: typeof txRaw.to === "string" ? txRaw.to : null,
            input: text(txRaw.input),
            value: text(txRaw.value, "0x0"),
            blockNumber: typeof txRaw.blockNumber === "string" ? txRaw.blockNumber : null,
          }
        : null;
      const receiptRaw =
        receiptResult.status === "fulfilled" && object(receiptResult.value)
          ? receiptResult.value
          : null;
      const matchingReceipt =
        receiptRaw &&
        (row.transfers.length > 0 || tx !== null) &&
        (!("transactionHash" in receiptRaw) || same(text(receiptRaw.transactionHash), row.hash)) &&
        (!("from" in receiptRaw) || !tx || same(text(receiptRaw.from), tx.from));
      const receipt: RpcReceipt | null = matchingReceipt
        ? {
            ...(receiptRaw as RpcReceipt),
            logs: Array.isArray(receiptRaw.logs)
              ? receiptRaw.logs.filter(
                  (entry): entry is { address: string; topics: string[]; data: string } =>
                    object(entry) &&
                    typeof entry.address === "string" &&
                    Array.isArray(entry.topics) &&
                    entry.topics.every((topic) => typeof topic === "string") &&
                    typeof entry.data === "string"
                )
              : [],
          }
        : null;
      const status: TransactionStatus =
        receipt?.status === "0x1"
          ? "completed"
          : receipt?.status === "0x0"
            ? "failed"
            : receiptResult.status === "fulfilled" &&
                receiptResult.value === null &&
                tx?.blockNumber === null
              ? "pending"
              : "unknown";
      const initiated = tx !== null && same(tx.from, owner);
      const fee =
        initiated && receipt ? receiptGasFee(receipt, chainId) : { wei: null, partial: initiated };
      const fallback = row.transfers[0];
      return {
        ...row,
        chainId,
        chainName: config.name,
        blockNumber: receipt?.blockNumber ? number(receipt.blockNumber) : row.blockNumber,
        from: tx?.from ?? fallback?.from ?? "",
        to: tx?.to ?? fallback?.to ?? "",
        direction: initiated ? "outbound" : "inbound",
        action: tx && receipt ? classifyActivity(tx, receipt, chainId) : "contract",
        status,
        gasFeeWei: fee.wei,
        gasFeePartial: fee.partial,
        nativeSymbol: nativeSymbol(chainId),
        verificationIncomplete: !tx || status === "unknown" || fee.partial,
        transfers: row.transfers,
      } satisfies UserTransaction;
    });
    if (transactions.some((tx) => tx.verificationIncomplete))
      warnings.push(`${config.name}: some transaction or fee details could not be verified.`);
    return {
      transactions,
      warnings,
      scanned: pages.some(
        (page) =>
          page.status === "fulfilled" && object(page.value) && Array.isArray(page.value.transfers)
      ),
    };
  });
  if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
  return {
    transactions: results
      .flatMap((result) => result.transactions)
      .sort((a, b) => b.timeStamp - a.timeStamp),
    warnings: [...new Set(results.flatMap((result) => result.warnings))],
    scannedChains: results.filter((result) => result.scanned).length,
  };
}

export function formatActivityAmount(value: string, symbol: string): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return `${value} ${symbol}`;
  return `${n === 0 ? "0" : Math.abs(n) < 0.0001 ? n.toPrecision(6) : n.toLocaleString(undefined, { maximumFractionDigits: 6 })} ${symbol}`;
}
export function formatGas(wei: string): string {
  return formatActivityAmount(formatUnits(BigInt(wei), 18), "").trim();
}
