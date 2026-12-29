import { describe, expect, it } from "vitest";

import { type BaseEthQuotes, compareWithBase, usdcRate } from "./cedefi-base";

import type { Opportunity, VenueState } from "@/types/crypto-arb";

const venue = (exchange: string, symbol: string, bid: number, ask: number, takerFee = 0.0026) =>
  ({
    exchange,
    symbol,
    status: "live",
    bid,
    ask,
    bidSize: 10,
    askSize: 10,
    ageMs: 50,
    takerFee,
    error: null,
  }) satisfies VenueState;
const quotes = (sellPrice: number, buyPrice: number): BaseEthQuotes => ({
  buy: { usdc: 1000, eth: 1000 / buyPrice, venue: "Aerodrome" },
  sell: { eth: 1, usdc: sellPrice, venue: "Uniswap V3" },
});
const compare = (
  symbol: string,
  venues: VenueState[],
  base: BaseEthQuotes,
  opportunities: Opportunity[] = []
) => compareWithBase({ symbol, notional: 1000, venues, opportunities, quotes: base, gasEth: 0 });

describe("compareWithBase", () => {
  it("subtracts only the exchange fee, because the Base quote already holds the pool fee", () => {
    const { buyOnExchange } = compare(
      "ETH/USDC",
      [venue("kraken", "ETH/USDC", 1999, 2000)],
      quotes(2010, 2012)
    );
    // 0.5 ETH sold at 2010 returns 1005; the only fee left is Kraken's 0.26% of 1000.
    expect(buyOnExchange!.net).toBeCloseTo(5 - 2.6, 9);
    expect(buyOnExchange!.grossBps).toBeCloseTo(50, 9);
  });

  it("prices the other direction: buy on Base, sell on the exchange", () => {
    const { buyOnBase } = compare(
      "ETH/USDC",
      [venue("kraken", "ETH/USDC", 2020, 2021)],
      quotes(1998, 2000)
    );
    expect(buyOnBase!.net).toBeCloseTo(10 - 1010 * 0.0026, 9);
    expect(buyOnBase!.baseVenue).toBe("Aerodrome");
  });

  it("converts USDC at the live bid when selling on Base and at the ask when buying", () => {
    const result = compare(
      "ETH/USD",
      [venue("kraken", "ETH/USD", 1999, 2000), venue("kraken", "USDC/USD", 0.99, 1.01)],
      quotes(2000, 2000)
    );
    expect(result.buyOnExchange!.basePrice).toBeCloseTo(1980, 9);
    expect(result.buyOnBase!.basePrice).toBeCloseTo(2020, 9);
  });

  it("gives no answer for a USD pair until a live USDC rate is known", () => {
    const books = [venue("kraken", "ETH/USD", 1999, 2000)];
    expect(compare("ETH/USD", books, quotes(2000, 2000))).toEqual({
      buyOnExchange: null,
      buyOnBase: null,
      gapBps: null,
    });
    const stale = { ...venue("kraken", "USDC/USD", 1, 1), status: "stale" as const };
    expect(usdcRate([stale], "USD")).toBeNull();
  });

  it("picks the exchange that is cheapest after its own fee", () => {
    const { buyOnExchange } = compare(
      "ETH/USDC",
      [
        venue("coinbase", "ETH/USDC", 1998, 1999, 0.012),
        venue("binanceus", "ETH/USDC", 1999, 2001, 0.001),
      ],
      quotes(2000, 2001)
    );
    expect(buyOnExchange!.exchange).toBe("binanceus");
  });

  it("uses the depth-walked price and ignores books too thin for the trade", () => {
    const thin = { ...venue("gemini", "ETH/USDC", 1990, 1991), askSize: 0.01 };
    const walked = {
      symbol: "ETH/USDC",
      buyExchange: "kraken",
      sellExchange: "okx",
      buyVwap: 2005,
      sellVwap: 1995,
      fullyFilled: true,
    } as Opportunity;
    const { buyOnExchange } = compare(
      "ETH/USDC",
      [thin, venue("kraken", "ETH/USDC", 1999, 2000)],
      quotes(2000, 2001),
      [walked]
    );
    expect(buyOnExchange).toMatchObject({ exchange: "kraken", exchangePrice: 2005 });
  });

  it("measures how far Base is from the exchanges", () => {
    const books = [venue("kraken", "ETH/USDC", 1999, 2001)];
    expect(compare("ETH/USDC", books, quotes(2003, 2005)).gapBps).toBeCloseTo(20, 9);
    expect(compare("ETH/USDC", books, quotes(1995, 1997)).gapBps).toBeCloseTo(-20, 9);
  });
});
