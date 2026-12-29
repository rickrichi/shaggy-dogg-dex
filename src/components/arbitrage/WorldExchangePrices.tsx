import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useWorldExchanges, type WorldPrice } from "@/hooks/useWorldExchanges";
import { referenceBook } from "@/lib/amm/cedefi-base";

import type { VenueState } from "@/types/crypto-arb";

const STATUS: Record<WorldPrice["status"], string> = {
  connecting: "connecting",
  live: "live",
  stale: "stale",
  unlisted: "pair not listed",
  unavailable: "no prices received",
};
const amount = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 10 });

/** Dollars per unit of a dollar currency, from a live book; null while unknown. */
function dollars(venues: readonly VenueState[], asset: string) {
  if (asset === "USD") return 1;
  const book = referenceBook(venues, `${asset}/USD`);
  return book ? (book.bid + book.ask) / 2 : null;
}

export function WorldExchangePrices({
  symbol,
  venues,
}: {
  symbol: string;
  venues: readonly VenueState[];
}) {
  const prices = useWorldExchanges(symbol);
  if (!prices.length) return null;
  const book = referenceBook(venues, symbol);
  const bookRate = dollars(venues, symbol.split("/")[1] ?? "");
  const reference = book && bookRate ? ((book.bid + book.ask) / 2) * bookRate : null;
  return (
    <Card className="border-slate-200 shadow-sm">
      <CardHeader className="border-b border-slate-100 bg-slate-50/50 pb-3">
        <div className="flex items-center justify-between gap-2">
          <div className="space-y-1">
            <CardTitle className="text-base font-bold text-slate-900">
              World Exchange Prices ({symbol.split("/")[0]})
            </CardTitle>
            <CardDescription className="text-xs">
              Live prices from the largest global exchanges, compared in US dollars
              {book ? ` with ${book.exchange}` : ""}. They are a reference and are not used in the
              trade routes on this page: Binance, Bybit and Bitfinex do not accept US customers.
            </CardDescription>
          </div>
          <Badge variant="outline" className="shrink-0 text-xs">
            Prices only
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="overflow-x-auto p-0">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
            <tr>
              {["Exchange", "Status", "Market", "Best Bid", "Best Ask", "In USD", "Difference"].map(
                (heading) => (
                  <th key={heading} className="px-4 py-2.5 font-bold">
                    {heading}
                  </th>
                )
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 font-mono">
            {prices.map((item) => {
              const live = item.status === "live" ? item.price : null;
              const rate = dollars(venues, item.market.split("/")[1] ?? "");
              const usd = live && rate ? ((live.bid + live.ask) / 2) * rate : null;
              const gap = usd && reference ? (usd / reference - 1) * 100 : null;
              return (
                <tr key={item.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-2.5 font-bold text-slate-900">{item.name}</td>
                  <td
                    className={`px-4 py-2.5 font-bold ${live ? "text-emerald-700" : "text-amber-700"}`}
                  >
                    {STATUS[item.status]}
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">{item.market}</td>
                  <td className="px-4 py-2.5 text-emerald-700">{live ? amount(live.bid) : "--"}</td>
                  <td className="px-4 py-2.5 text-rose-700">{live ? amount(live.ask) : "--"}</td>
                  <td className="px-4 py-2.5 text-slate-900">
                    {usd
                      ? `$${usd.toLocaleString(undefined, { maximumSignificantDigits: 7 })}`
                      : "--"}
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">
                    {gap === null ? "--" : `${gap > 0 ? "+" : ""}${gap.toFixed(3)}%`}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}
