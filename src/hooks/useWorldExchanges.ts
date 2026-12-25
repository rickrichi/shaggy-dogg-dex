import { useEffect, useState } from "react";

import { type BestPrice, WORLD_EXCHANGES, worldMarket } from "@/lib/amm/world-exchanges";

export interface WorldPrice {
  id: string;
  name: string;
  /** The market watched, e.g. "ETH/USDT". */
  market: string;
  status: "connecting" | "live" | "stale" | "unlisted" | "unavailable";
  price: BestPrice | null;
  ageMs: number | null;
}

const STALE_MS = 30_000;
const NO_PRICE_MS = 15_000;

/** Live best prices for a dollar pair from the price-only exchanges, refreshed once a second. */
export function useWorldExchanges(symbol: string): WorldPrice[] {
  const [prices, setPrices] = useState<WorldPrice[]>([]);

  useEffect(() => {
    let disposed = false;
    const cleanups: Array<() => void> = [];
    const readers: Array<() => WorldPrice> = [];

    for (const exchange of WORLD_EXCHANGES) {
      const market = worldMarket(exchange, symbol);
      if (!market) continue;
      const startedAt = Date.now();
      let last: BestPrice | null = null;
      let seenAt = 0;
      let unlisted = false;
      let attempt = 0;
      let socket: WebSocket | null = null;
      let retry: ReturnType<typeof setTimeout> | undefined;
      let ping: ReturnType<typeof setInterval> | undefined;

      const connect = () => {
        const ws = new WebSocket(exchange.url(market.base, market.quote));
        socket = ws;
        ws.onopen = () => {
          if (disposed) return ws.close();
          if (exchange.subscribe)
            ws.send(JSON.stringify(exchange.subscribe(market.base, market.quote)));
          if (exchange.ping) ping = setInterval(() => ws.send(exchange.ping!), 20_000);
        };
        ws.onmessage = (event: MessageEvent<string>) => {
          const update = exchange.parse(event.data, last);
          if (!update) return;
          if (update === "unlisted") {
            unlisted = true;
            ws.close();
            return;
          }
          attempt = 0;
          if (update !== "alive") last = update;
          if (last) seenAt = Date.now();
        };
        ws.onclose = () => {
          clearInterval(ping);
          if (disposed || unlisted) return;
          retry = setTimeout(connect, Math.min(30_000, 1000 * 2 ** attempt++));
        };
      };
      // Typing a pair passes through many symbols; connect once it settles.
      retry = setTimeout(connect, 400);

      readers.push(() => {
        const now = Date.now();
        const ageMs = last ? now - seenAt : null;
        const status = unlisted
          ? "unlisted"
          : ageMs !== null
            ? ageMs > STALE_MS
              ? "stale"
              : "live"
            : now - startedAt > NO_PRICE_MS
              ? "unavailable"
              : "connecting";
        return {
          id: exchange.id,
          name: exchange.name,
          market: `${market.base}/${market.quote}`,
          status,
          price: last,
          ageMs,
        };
      });
      cleanups.push(() => {
        clearTimeout(retry);
        clearInterval(ping);
        // Closing a socket that is still connecting logs a browser error; onopen closes it instead.
        if (socket?.readyState === WebSocket.OPEN) socket.close();
      });
    }

    const refresh = () => setPrices(readers.map((read) => read()));
    refresh();
    const timer = setInterval(refresh, 1000);
    return () => {
      disposed = true;
      clearInterval(timer);
      cleanups.forEach((cleanup) => cleanup());
    };
  }, [symbol]);

  return prices;
}
