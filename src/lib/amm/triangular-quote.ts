import { type Address, formatEther, type Hex, type PublicClient } from "viem";

import { type BotQuoteVenues, type LiveBotQuotes } from "./bot-market-snapshot";
import { bufferedGasFee, MEASURED_GAS_UNITS, screeningGasUsd } from "./gas-cost";
import { fetchForensicScanContext, type ForensicScanContext } from "./profitability-forensics";
import { searchTriangularCycles, type TriangularSearch } from "./triangular-search";

export interface TriangularSnapshot {
  search?: TriangularSearch;
  context: ForensicScanContext;
  quote: LiveBotQuotes;
}
export function triangularSnapshotFresh(
  snapshot: TriangularSnapshot,
  size: number,
  now = Date.now()
) {
  const blockAge = now / 1000 - Number(snapshot.context.blockTimestamp);
  const quoteAge = now - snapshot.quote.quotedAtMs;
  return (
    Number.isFinite(size) &&
    size > 0 &&
    (snapshot.search
      ? snapshot.search.requestedMaxWeth === size &&
        snapshot.quote.intermediateAmounts[0] <= snapshot.search.effectiveMaxWei
      : snapshot.quote.tradeWeth === size) &&
    blockAge >= -1 &&
    blockAge <= 30 &&
    quoteAge >= -1000 &&
    quoteAge <= 30000
  );
}
/** Every ranking stage and prefix quote uses the same canonical block and independent USD oracle. */
export async function loadTriangularSnapshot(
  client: Pick<PublicClient, "multicall" | "readContract" | "getGasPrice"> & {
    getBlock: (options?: {
      blockNumber?: bigint;
    }) => Promise<{ number: bigint | null; hash: Hex | null; timestamp: bigint }>;
  },
  pool: Address,
  venues: BotQuoteVenues,
  size: number,
  options: { balanceWei?: bigint | undefined } = {}
): Promise<TriangularSnapshot> {
  if (!Number.isFinite(size) || size <= 0) throw new Error("Enter a positive finite ETH amount.");
  const context = await fetchForensicScanContext(client, pool, venues);
  const snapshot = await scanTriangularWithContext(context, venues, size, options.balanceWei);
  const canonical = await client.getBlock({ blockNumber: context.blockNumber });
  if (canonical.hash !== context.blockHash || !triangularSnapshotFresh(snapshot, size))
    throw new Error("Triangular quote block changed or became stale; refresh required.");
  return snapshot;
}
/** Exact quoted token delta, with a buffered L2 screening fee. L1 fees require the final call. */
export function triangularQuoteEstimate({ quote, context }: TriangularSnapshot) {
  const principal = quote.intermediateAmounts[0];
  if (principal <= 0n) throw new Error("Invalid triangular principal.");
  const fee = bufferedGasFee(MEASURED_GAS_UNITS.triangular * context.gasPriceWei);
  const net = quote.triangularTerminalWei - principal - fee;
  return {
    initialCapital: Number(formatEther(principal)),
    terminalCapital: Number(formatEther(quote.triangularTerminalWei)),
    netProfit: Number(formatEther(net)),
    roiBps: Number((net * 1000000n) / principal) / 100,
    gasCostUsd: screeningGasUsd(MEASURED_GAS_UNITS.triangular, context.gasPriceWei, context.ethUsd),
    arbitrageDetected: net > 0n,
  };
}

/** Wallet-funded default: retain at least 0.0001 ETH or four buffered L2 fee estimates.
 * The exact L1+L2 fee and current balance are still verified before a wallet request.
 */
export function walletFundedTriangularDefault(balanceWei: bigint, gasPriceWei: bigint) {
  const minimumReserve = 100000000000000n;
  const feeReserve = bufferedGasFee(MEASURED_GAS_UNITS.triangular * gasPriceWei) * 4n;
  const reserveWei = feeReserve > minimumReserve ? feeReserve : minimumReserve;
  const available = balanceWei > reserveWei ? balanceWei - reserveWei : 0n;
  const capped = available < 1000000000000000000n ? available : 1000000000000000000n;
  // Round down to six ETH decimals so conversion into the numeric input cannot overspend.
  return { amountWei: (capped / 1000000000000n) * 1000000000000n, reserveWei };
}

export async function scanTriangularWithContext(
  context: ForensicScanContext,
  venues: BotQuoteVenues,
  maxWeth: number,
  balanceWei?: bigint
): Promise<TriangularSnapshot> {
  const reserve = walletFundedTriangularDefault(balanceWei ?? 0n, context.gasPriceWei).reserveWei;
  const available =
    balanceWei === undefined ? undefined : balanceWei > reserve ? balanceWei - reserve : 0n;
  const search = await searchTriangularCycles(
    context.client,
    venues,
    maxWeth,
    context.gasPriceWei,
    available
  );
  if (!search.quote) throw new Error("No complete funded Uniswap V3 triangular route.");
  return { context, quote: search.quote, search };
}
