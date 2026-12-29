// src/lib/amm/recent-winners.ts
// Arbitrage trades that really made money on Base, found from public chain data for the Triangular
// tab. A trade counts only when the sender or its contract ends up ahead in ETH, WETH, USDC or USDT
// and nobody else in the transaction pays for it. The rules are strict on purpose and miss some
// winners. Each one removes a kind of trade that looks like profit and is not:
//   - WETH turned back into ETH to pay a Uniswap V4 pool (ETH leaves no Transfer event);
//   - liquidity positions being closed or collecting fees;
//   - a token being minted with the coins that look like profit;
//   - an aggregator paying out a user's own sale.
import { type Address, type Hex, parseAbi, parseAbiItem, type PublicClient } from "viem";

const swapEvents = [
  // Uniswap V2 and forks, then Uniswap V3 and Aerodrome CL, PancakeSwap V3, Uniswap V4, Aerodrome.
  parseAbiItem(
    "event Swap(address indexed sender, uint256 amount0In, uint256 amount1In, uint256 amount0Out, uint256 amount1Out, address indexed to)"
  ),
  parseAbiItem(
    "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)"
  ),
  parseAbiItem(
    "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint128 protocolFeesToken0, uint128 protocolFeesToken1)"
  ),
  parseAbiItem(
    "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)"
  ),
  parseAbiItem(
    "event Swap(address indexed sender, address indexed to, uint256 amount0In, uint256 amount1In, uint256 amount0Out, uint256 amount1Out)"
  ),
] as const;

export const SWAP_TOPICS: ReadonlySet<string> = new Set([
  "0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822",
  "0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67",
  "0x19b47279256b2a23a1665c810c8d55a1758940ee09377d4f8d26497a3577dc83",
  "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f",
  "0xb3e2773606abfd36b5bd91394b3a54d1398336c65005baf7bf7a05efeffaf75b",
]);
export const V4_SWAP_TOPIC = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f";
export const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
export const WITHDRAWAL_TOPIC =
  "0x7fcf532c15f0a6db0bd6d0e038bea71d30d808c7d98cb3bf7268a95bf5081b65";
export const DEPOSIT_TOPIC = "0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c";

const WETH = "0x4200000000000000000000000000000000000006";
const DOLLARS: ReadonlySet<string> = new Set([
  "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", // USDC, 6 decimals
  "0xfde4c96c8593536e31f229ea8f37b2ada2699bb2", // USDT, 6 decimals
]);
const ZERO = "0x0000000000000000000000000000000000000000";

export const MIN_WINNER_USD = 0.1;
/** The public RPCs' smallest eth_getLogs range. */
export const LOG_RANGE = 50n;
/** Base makes about five blocks a second, so this is about the last five minutes. */
export const BACKFILL_BLOCKS = 1_500n;
const RANGES_PER_SCAN = 6n;

interface WinnerLog {
  readonly address: string;
  readonly topics: readonly string[];
  readonly data: string;
}
export interface WinnerReceipt {
  readonly status: string;
  readonly from: Address;
  readonly to: Address | null;
  readonly transactionHash: Hex;
  readonly blockNumber: bigint;
  readonly gasUsed: bigint;
  readonly effectiveGasPrice: bigint;
  readonly l1Fee?: bigint | null;
  readonly logs: readonly WinnerLog[];
}
export interface TradeResult {
  readonly hash: Hex;
  readonly block: bigint;
  readonly swaps: number;
  /** Lowercase addresses of every coin moved, WETH, USDC and USDT first. */
  readonly tokens: readonly string[];
  /** What the sender and its contract gained, before gas and before any plain ETH they spent. */
  readonly wethWei: bigint;
  readonly dollarUnits: bigint;
  readonly feeWei: bigint;
}
export interface Winner {
  readonly hash: Hex;
  readonly block: number;
  readonly atMs: number;
  readonly swaps: number;
  readonly tokens: readonly string[];
  readonly symbols: readonly string[];
  readonly netUsd: number;
}

const topicAddress = (topic: string) => `0x${topic.slice(26).toLowerCase()}`;
const isMoney = (token: string) => token === WETH || DOLLARS.has(token);

/** What a trade's own coins say it earned, or null when it is not a self-funded round trip. */
export function readTrade(receipt: WinnerReceipt): TradeResult | null {
  if (receipt.status !== "success" || !receipt.to) return null;
  const pools = new Set<string>();
  const poolIds = new Set<string>();
  let swaps = 0;
  for (const { address, topics } of receipt.logs) {
    const topic = topics[0];
    if (!topic || !SWAP_TOPICS.has(topic)) continue;
    swaps += 1;
    pools.add(address.toLowerCase());
    // Every Uniswap V4 pool logs from one contract, so its pool id tells them apart.
    poolIds.add(topic === V4_SWAP_TOPIC ? (topics[1] ?? "") : address.toLowerCase());
  }
  if (poolIds.size < 2) return null;

  const net = new Map<string, Map<string, bigint>>();
  const tokens = new Set<string>();
  const add = (holder: string, token: string, amount: bigint) => {
    const held = net.get(holder) ?? new Map<string, bigint>();
    held.set(token, (held.get(token) ?? 0n) + amount);
    net.set(holder, held);
  };
  for (const { address, topics, data } of receipt.logs) {
    const token = address.toLowerCase();
    const [topic, first, second] = topics;
    if (topic === TRANSFER_TOPIC) {
      // Four topics is an NFT: a liquidity position is part of this trade.
      if (topics.length !== 3 || !first || !second) return null;
      const from = topicAddress(first);
      const to = topicAddress(second);
      // A mint or burn means value came from outside the swaps.
      if (from === ZERO || to === ZERO) return null;
      const amount = BigInt(data.slice(0, 66));
      add(from, token, -amount);
      add(to, token, amount);
      tokens.add(token);
    } else if (token === WETH && first && topic === WITHDRAWAL_TOPIC) {
      add(topicAddress(first), WETH, -BigInt(data.slice(0, 66)));
    } else if (token === WETH && first && topic === DEPOSIT_TOPIC) {
      add(topicAddress(first), WETH, BigInt(data.slice(0, 66)));
    }
  }
  const own = new Set([receipt.from.toLowerCase(), receipt.to.toLowerCase()]);
  let wethWei = 0n;
  let dollarUnits = 0n;
  for (const [holder, held] of net) {
    if (pools.has(holder)) continue;
    for (const [token, amount] of held) {
      if (amount < 0n) return null; // someone outside the pools paid for this
      if (!own.has(holder)) continue;
      if (token === WETH) wethWei += amount;
      else if (DOLLARS.has(token)) dollarUnits += amount;
    }
  }
  if (tokens.size < 2 || (wethWei === 0n && dollarUnits === 0n)) return null;
  return {
    hash: receipt.transactionHash,
    block: receipt.blockNumber,
    swaps,
    tokens: [...tokens].sort((a, b) => Number(isMoney(b)) - Number(isMoney(a))),
    wethWei,
    dollarUnits,
    feeWei: receipt.gasUsed * receipt.effectiveGasPrice + (receipt.l1Fee ?? 0n),
  };
}

/** Profit in dollars after gas and after `ethSpentWei` of plain ETH the trade used up. */
export function netUsd(trade: TradeResult, ethSpentWei: bigint, ethUsd: number): number {
  const wei = trade.wethWei - trade.feeWei - ethSpentWei;
  return (Number(wei) / 1e18) * ethUsd + Number(trade.dollarUnits) / 1e6;
}

/** Only what the scan reads; a chain-specific client's own block type does not fit PublicClient's. */
type ScanClient = Pick<PublicClient, "getBalance" | "getLogs" | "readContract"> & {
  getBlock(args: { blockNumber: bigint }): Promise<{ timestamp: bigint }>;
  getTransactionReceipt(args: { hash: Hex }): Promise<WinnerReceipt>;
};

/** Block ranges for the next scan, continuing after `scannedTo`. */
export function nextRanges(head: bigint, scannedTo: bigint | null): Array<[bigint, bigint]> {
  const oldest = head > BACKFILL_BLOCKS ? head - BACKFILL_BLOCKS : 0n;
  const ranges: Array<[bigint, bigint]> = [];
  let from = scannedTo === null || scannedTo < oldest ? oldest : scannedTo + 1n;
  while (from <= head && BigInt(ranges.length) < RANGES_PER_SCAN) {
    const to = from + LOG_RANGE - 1n < head ? from + LOG_RANGE - 1n : head;
    ranges.push([from, to]);
    from = to + 1n;
  }
  return ranges;
}

/** A coin's own symbol is untrusted text: keep it short and plain. */
export const cleanSymbol = (raw: string, address: string) =>
  raw.replace(/[^\w.$+-]/g, "").slice(0, 12) || address.slice(0, 8);

const symbolAbi = parseAbi(["function symbol() view returns (string)"]);

export interface ScanResult {
  readonly winners: readonly Winner[];
  readonly scannedTo: bigint;
  /** Trades whose receipt or balances could not be read, so they were left out. */
  readonly unread: number;
}

/** Winning trades in the block range, best first. Throws when the range itself cannot be read. */
export async function scanWinners(
  client: ScanClient,
  [fromBlock, toBlock]: readonly [bigint, bigint],
  ethUsd: number,
  symbols: Map<string, string>
): Promise<ScanResult> {
  const logs = await client.getLogs({ events: swapEvents, fromBlock, toBlock });
  const poolsByTx = new Map<Hex, Set<string>>();
  for (const log of logs) {
    const pools = poolsByTx.get(log.transactionHash) ?? new Set<string>();
    pools.add(log.topics[0] === V4_SWAP_TOPIC ? (log.topics[1] ?? "") : log.address);
    poolsByTx.set(log.transactionHash, pools);
  }
  const hashes = [...poolsByTx].filter(([, pools]) => pools.size > 1).map(([hash]) => hash);
  let unread = 0;
  const found = await Promise.all(
    hashes.map(async (hash): Promise<Winner | null> => {
      try {
        const receipt = await client.getTransactionReceipt({ hash });
        const trade = readTrade(receipt);
        if (!trade || netUsd(trade, 0n, ethUsd) < MIN_WINNER_USD) return null;
        // Plain ETH spent leaves no event, so compare balances around the block. Other trades in
        // the block can only make this larger, which hides a winner and never invents one.
        const before = trade.block - 1n;
        const [fromBefore, fromAfter, toBefore, toAfter, block] = await Promise.all([
          client.getBalance({ address: receipt.from, blockNumber: before }),
          client.getBalance({ address: receipt.from, blockNumber: trade.block }),
          client.getBalance({ address: receipt.to!, blockNumber: before }),
          client.getBalance({ address: receipt.to!, blockNumber: trade.block }),
          client.getBlock({ blockNumber: trade.block }),
        ]);
        const senderSpent = fromBefore - fromAfter - trade.feeWei;
        const contractSpent = toBefore - toAfter;
        const spent =
          (senderSpent > 0n ? senderSpent : 0n) + (contractSpent > 0n ? contractSpent : 0n);
        const usd = netUsd(trade, spent, ethUsd);
        if (usd < MIN_WINNER_USD) return null;
        const names = await Promise.all(
          trade.tokens.map(async (address) => {
            const known = symbols.get(address);
            if (known) return known;
            const name = await client
              .readContract({
                address: address as Address,
                abi: symbolAbi,
                functionName: "symbol",
              })
              .then((raw) => cleanSymbol(raw, address))
              .catch(() => address.slice(0, 8));
            symbols.set(address, name);
            return name;
          })
        );
        return {
          hash,
          block: Number(trade.block),
          atMs: Number(block.timestamp) * 1_000,
          swaps: trade.swaps,
          tokens: trade.tokens,
          symbols: names,
          netUsd: usd,
        };
      } catch {
        unread += 1;
        return null;
      }
    })
  );
  const winners = found
    .filter((winner): winner is Winner => winner !== null)
    .sort((a, b) => b.netUsd - a.netUsd);
  return { winners, scannedTo: toBlock, unread };
}

const KEEP_MS = 24 * 60 * 60_000;
const KEEP = 50;

/** Yesterday's winners drop off; the most profitable of the rest are kept, best first. */
export function mergeWinners(old: readonly Winner[], found: readonly Winner[], nowMs: number) {
  const byHash = new Map([...old, ...found].map((winner) => [winner.hash, winner]));
  return [...byHash.values()]
    .filter((winner) => nowMs - winner.atMs < KEEP_MS)
    .sort((a, b) => b.netUsd - a.netUsd)
    .slice(0, KEEP);
}
