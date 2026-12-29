// src/lib/amm/world-exchanges.ts
// Public price streams of exchanges that are watched for prices only.

export interface BestPrice {
  bid: number;
  ask: number;
}
/** A price, proof the stream is alive with nothing new, or a refusal of the pair. */
export type StreamUpdate = BestPrice | "alive" | "unlisted" | null;

export interface WorldExchange {
  id: string;
  name: string;
  /** Dollar currencies the exchange quotes, most useful first. */
  quotes: readonly string[];
  url: (base: string, quote: string) => string;
  subscribe?: (base: string, quote: string) => object;
  ping?: string;
  parse: (message: string, last: BestPrice | null) => StreamUpdate;
}

type Json = Record<string, unknown>;
const record = (value: unknown): Json | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : null;
const price = (bid: unknown, ask: unknown): BestPrice | null => {
  const result = { bid: Number(bid), ask: Number(ask) };
  return result.bid > 0 && result.ask > 0 && Number.isFinite(result.bid + result.ask)
    ? result
    : null;
};
const topOf = (levels: unknown): unknown =>
  Array.isArray(levels) && Array.isArray(levels[0]) ? levels[0][0] : undefined;
const json = (message: string): unknown => {
  try {
    return JSON.parse(message);
  } catch {
    return null;
  }
};

export const bitfinexSymbol = (base: string, quote: string) => {
  const name = (asset: string) => ({ USDT: "UST", USDC: "UDC" })[asset] ?? asset;
  const [left, right] = [name(base), name(quote)];
  return `t${left}${left.length > 3 ? ":" : ""}${right}`;
};

export const WORLD_EXCHANGES: readonly WorldExchange[] = [
  {
    id: "binance",
    name: "Binance",
    quotes: ["USDT", "USDC"],
    // Binance's market-data-only host; its trading hosts refuse US connections.
    url: (base, quote) =>
      `wss://data-stream.binance.vision/ws/${`${base}${quote}`.toLowerCase()}@depth5@1000ms`,
    parse: (message) => {
      const body = record(json(message));
      return body ? price(topOf(body.bids), topOf(body.asks)) : null;
    },
  },
  {
    id: "okx",
    name: "OKX",
    quotes: ["USDT", "USDC"],
    url: () => "wss://ws.okx.com:8443/ws/v5/public",
    subscribe: (base, quote) => ({
      op: "subscribe",
      args: [{ channel: "tickers", instId: `${base}-${quote}` }],
    }),
    ping: "ping",
    parse: (message) => {
      if (message === "pong") return "alive";
      const body = record(json(message));
      if (body?.event === "error") return "unlisted";
      const row = record(Array.isArray(body?.data) ? body.data[0] : null);
      return row ? price(row.bidPx, row.askPx) : null;
    },
  },
  {
    id: "bybit",
    name: "Bybit",
    quotes: ["USDT", "USDC"],
    url: () => "wss://stream.bybit.com/v5/public/spot",
    subscribe: (base, quote) => ({ op: "subscribe", args: [`orderbook.1.${base}${quote}`] }),
    ping: JSON.stringify({ op: "ping" }),
    parse: (message, last) => {
      const body = record(json(message));
      if (body?.op === "ping") return "alive";
      if (body?.success === false) return "unlisted";
      const data = record(body?.data);
      // An update carries only the side that changed.
      return data ? price(topOf(data.b) ?? last?.bid, topOf(data.a) ?? last?.ask) : null;
    },
  },
  {
    id: "bitfinex",
    name: "Bitfinex",
    quotes: ["USD", "USDT"],
    url: () => "wss://api-pub.bitfinex.com/ws/2",
    subscribe: (base, quote) => ({
      event: "subscribe",
      channel: "ticker",
      symbol: bitfinexSymbol(base, quote),
    }),
    parse: (message) => {
      const body = json(message);
      if (record(body)?.event === "error") return "unlisted";
      if (!Array.isArray(body)) return null;
      if (body[1] === "hb") return "alive";
      return Array.isArray(body[1]) ? price(body[1][0], body[1][2]) : null;
    },
  },
];

const DOLLARS = ["USD", "USDT", "USDC"];
/** The market to watch for a pair: the same currency when the exchange has it, else its main dollar one. */
export function worldMarket(exchange: WorldExchange, symbol: string) {
  const match = /^([A-Z0-9]{2,15})\/(USD|USDT|USDC)$/.exec(symbol);
  if (!match || DOLLARS.includes(match[1]!)) return null;
  const quote = exchange.quotes.includes(match[2]!) ? match[2]! : exchange.quotes[0]!;
  return { base: match[1]!, quote };
}
