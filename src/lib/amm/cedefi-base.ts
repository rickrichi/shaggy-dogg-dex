// src/lib/amm/cedefi-base.ts
// Compares live exchange books with executable Base quotes for ETH, in the pair's own currency.
import type { Opportunity, VenueState } from "@/types/crypto-arb";

/** Pairs whose exchange price can be compared with WETH/USDC on Base. */
export const BASE_COMPARABLE_PAIRS: readonly string[] = ["ETH/USD", "ETH/USDC", "ETH/USDT"];
/** Base this far from the exchanges is worth a look at the Cross-DEX tab. */
export const OUT_OF_LINE_BPS = 10;
/** Gas for one swap on Base; an estimate, since a comparison has no transaction to measure. */
export const BASE_SWAP_GAS = 200_000;

/** Executable Base quotes at one block, in whole tokens, with every pool fee already inside. */
export interface BaseEthQuotes {
  buy: { usdc: number; eth: number; venue: string };
  sell: { eth: number; usdc: number; venue: string };
}
export interface ComparisonLeg {
  exchange: string;
  exchangePrice: number;
  takerFeeRate: number;
  /** Base price in the pair's currency, pool fees included. */
  basePrice: number;
  baseVenue: string;
  grossBps: number;
  exchangeFee: number;
  gas: number;
  net: number;
}
export interface BaseComparison {
  buyOnExchange: ComparisonLeg | null;
  buyOnBase: ComparisonLeg | null;
  /** Base mid-price relative to the exchanges' mid-price; positive when Base is dearer. */
  gapBps: number | null;
}

const isLive = (venue: VenueState) =>
  venue.status === "live" && (venue.bid ?? 0) > 0 && (venue.ask ?? 0) > 0;

/** The live book for a pair, Kraken's when it has one. */
export function referenceBook(venues: readonly VenueState[], symbol: string) {
  const books = venues.filter((venue) => venue.symbol === symbol && isLive(venue));
  const book = books.find((venue) => venue.exchange === "kraken") ?? books[0];
  return book ? { exchange: book.exchange, bid: book.bid!, ask: book.ask! } : null;
}

/** What one USDC sells and costs for in the pair's currency; null while no live rate is known. */
export function usdcRate(venues: readonly VenueState[], quoteAsset: string) {
  if (quoteAsset === "USDC") return { bid: 1, ask: 1 };
  return referenceBook(venues, `USDC/${quoteAsset}`);
}

/**
 * Each exchange's price for the whole trade: the depth-walked average when the feed has one, or the
 * top of the book when that alone covers the trade. Exchanges with neither are left out.
 */
function tradePrices(
  side: "buy" | "sell",
  symbol: string,
  notional: number,
  venues: readonly VenueState[],
  opportunities: readonly Opportunity[]
) {
  return venues
    .filter((venue) => venue.symbol === symbol && isLive(venue) && venue.takerFee !== null)
    .flatMap((venue) => {
      const walked = opportunities.find(
        (item) =>
          item.symbol === symbol &&
          item.fullyFilled &&
          (side === "buy" ? item.buyExchange : item.sellExchange) === venue.exchange
      );
      const top = side === "buy" ? venue.ask! : venue.bid!;
      const topSize = (side === "buy" ? venue.askSize : venue.bidSize) ?? 0;
      const price = walked
        ? side === "buy"
          ? walked.buyVwap
          : walked.sellVwap
        : topSize * top >= notional
          ? top
          : 0;
      return price > 0 ? [{ exchange: venue.exchange, price, fee: venue.takerFee! }] : [];
    });
}

export function compareWithBase({
  symbol,
  notional,
  venues,
  opportunities,
  quotes,
  gasEth,
}: {
  symbol: string;
  notional: number;
  venues: readonly VenueState[];
  opportunities: readonly Opportunity[];
  quotes: BaseEthQuotes;
  gasEth: number;
}): BaseComparison {
  const none: BaseComparison = { buyOnExchange: null, buyOnBase: null, gapBps: null };
  const rate = usdcRate(venues, symbol.split("/")[1] ?? "");
  if (!rate || !(notional > 0)) return none;
  // Selling ETH on Base pays USDC, valued at its bid; buying ETH there spends USDC bought at its ask.
  const baseSell = (quotes.sell.usdc / quotes.sell.eth) * rate.bid;
  const baseBuy = (quotes.buy.usdc / quotes.buy.eth) * rate.ask;
  if (!(baseSell > 0) || !(baseBuy > 0) || !Number.isFinite(baseSell + baseBuy)) return none;

  const cheapest = tradePrices("buy", symbol, notional, venues, opportunities).sort(
    (a, b) => a.price * (1 + a.fee) - b.price * (1 + b.fee)
  )[0];
  const dearest = tradePrices("sell", symbol, notional, venues, opportunities).sort(
    (a, b) => b.price * (1 - b.fee) - a.price * (1 - a.fee)
  )[0];
  // Pool fees are already in the Base price, so only the exchange fee and gas are subtracted.
  const leg = (
    side: { exchange: string; price: number; fee: number },
    basePrice: number,
    baseVenue: string,
    buyPrice: number,
    sellPrice: number,
    feeOn: (proceeds: number) => number
  ): ComparisonLeg => {
    const proceeds = (notional / buyPrice) * sellPrice;
    const exchangeFee = feeOn(proceeds) * side.fee;
    const gas = gasEth * basePrice;
    return {
      exchange: side.exchange,
      exchangePrice: side.price,
      takerFeeRate: side.fee,
      basePrice,
      baseVenue,
      grossBps: (sellPrice / buyPrice - 1) * 10_000,
      exchangeFee,
      gas,
      net: proceeds - notional - exchangeFee - gas,
    };
  };
  const book = referenceBook(venues, symbol);
  const exchangeMid = book ? (book.bid + book.ask) / 2 : 0;
  return {
    buyOnExchange: cheapest
      ? leg(cheapest, baseSell, quotes.sell.venue, cheapest.price, baseSell, () => notional)
      : null,
    buyOnBase: dearest
      ? leg(dearest, baseBuy, quotes.buy.venue, baseBuy, dearest.price, (proceeds) => proceeds)
      : null,
    gapBps: exchangeMid > 0 ? ((baseSell + baseBuy) / 2 / exchangeMid - 1) * 10_000 : null,
  };
}
