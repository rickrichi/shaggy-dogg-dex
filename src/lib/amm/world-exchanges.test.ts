import { describe, expect, it } from "vitest";

import { bitfinexSymbol, WORLD_EXCHANGES, worldMarket } from "./world-exchanges";

const exchange = (id: string) => WORLD_EXCHANGES.find((item) => item.id === id)!;
const parse = (id: string, body: unknown, last: { bid: number; ask: number } | null = null) =>
  exchange(id).parse(typeof body === "string" ? body : JSON.stringify(body), last);

describe("world exchange streams", () => {
  // Message shapes recorded from the live streams on 2026-12-25.
  it("reads the best bid and ask of each exchange", () => {
    expect(
      parse("binance", { lastUpdateId: 1, bids: [["1576.22", "26"]], asks: [["1576.23", "4"]] })
    ).toEqual({ bid: 1576.22, ask: 1576.23 });
    expect(
      parse("okx", {
        arg: { channel: "tickers", instId: "ETH-USDT" },
        data: [{ bidPx: "1576.2", askPx: "1576.24" }],
      })
    ).toEqual({ bid: 1576.2, ask: 1576.24 });
    expect(
      parse("bybit", {
        topic: "orderbook.1.ETHUSDT",
        type: "snapshot",
        data: { s: "ETHUSDT", b: [["1576.21", "3"]], a: [["1576.22", "1"]] },
      })
    ).toEqual({ bid: 1576.21, ask: 1576.22 });
    expect(parse("bitfinex", [945839, [1577.9, 1316, 1578.6, 1416, 30.2, 0.01]])).toEqual({
      bid: 1577.9,
      ask: 1578.6,
    });
  });

  it("keeps the unchanged side of a Bybit update", () => {
    const update = { type: "delta", data: { s: "ETHUSDT", b: [["1577", "3"]], a: [] } };
    expect(parse("bybit", update, { bid: 1576, ask: 1578 })).toEqual({ bid: 1577, ask: 1578 });
    expect(parse("bybit", update)).toBeNull();
  });

  it("recognises keep-alives and refused pairs, and ignores anything else", () => {
    expect(parse("okx", "pong")).toBe("alive");
    expect(parse("bitfinex", [945839, "hb"])).toBe("alive");
    expect(parse("okx", { event: "error", code: "60018" })).toBe("unlisted");
    expect(parse("bybit", { success: false, op: "subscribe" })).toBe("unlisted");
    expect(parse("bitfinex", { event: "error", msg: "symbol: invalid" })).toBe("unlisted");
    for (const item of WORLD_EXCHANGES) {
      expect(item.parse("{broken", null)).toBeNull();
      expect(item.parse("{}", null)).toBeNull();
    }
    expect(parse("binance", { bids: [["0", "1"]], asks: [["1", "1"]] })).toBeNull();
  });

  it("chooses a market the exchange has", () => {
    expect(worldMarket(exchange("binance"), "ETH/USD")).toEqual({ base: "ETH", quote: "USDT" });
    expect(worldMarket(exchange("binance"), "ETH/USDC")).toEqual({ base: "ETH", quote: "USDC" });
    expect(worldMarket(exchange("bitfinex"), "ETH/USD")).toEqual({ base: "ETH", quote: "USD" });
    for (const symbol of ["ETH/BTC", "USDC/USDT", "ETH", "a/b?x=/USD"])
      expect(worldMarket(exchange("okx"), symbol)).toBeNull();
    expect(bitfinexSymbol("ETH", "USD")).toBe("tETHUSD");
    expect(bitfinexSymbol("DOGE", "USDT")).toBe("tDOGE:UST");
  });
});
