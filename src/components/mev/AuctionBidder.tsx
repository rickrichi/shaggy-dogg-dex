import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Loader2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export const AUCTION_BIDDER_PATH = "/api/mev/svr-base/summary";
const STALE_MS = 60_000;

export interface AuctionBidderSummary {
  version: 1;
  mode: "live" | "pricing only";
  updatedAt: string;
  startedAt: string;
  liveSince: string | null;
  feedConnected: boolean;
  lastMessageAt: string | null;
  depositEth: number;
  walletEth: number;
  needsEth: boolean;
  typicalDepositEth: number;
  auctions: number;
  liquidatable: number;
  borrowers: { known: number; withDebt: number; watched: number; firstPassDone: boolean };
  totals: { bids: number; won: number; keptUsd: number };
  recent: Array<{
    t: string;
    pair: string;
    repayUsd: number;
    result: string;
    keptUsd: number | null;
  }>;
}

const ago = (iso: string | null, now: number) => {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 90) return `${s}s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 172800) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
};
const eth = (v: number) => `${v.toFixed(4)} ETH`;
const usd = (v: number) =>
  v.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });

function Figure({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="rounded-lg border p-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
      <div className="mt-1 text-xs text-muted-foreground">{hint}</div>
    </div>
  );
}

/** The bot that bids real money in Chainlink's Aave liquidation auctions on Base. */
export function AuctionBidderCard({ now }: { now: number }) {
  const q = useQuery({
    queryKey: ["auction-bidder"],
    queryFn: async (): Promise<AuctionBidderSummary> => {
      let res: Response;
      try {
        res = await fetch(AUCTION_BIDDER_PATH, { signal: AbortSignal.timeout(15_000) });
      } catch {
        throw new Error("The auction bidder did not answer.");
      }
      if (!res.ok) throw new Error(`The auction bidder answered HTTP ${res.status}.`);
      const body = (await res.json()) as Partial<AuctionBidderSummary> | null;
      // An unexpected answer must show an error here, not take the whole page down.
      if (typeof body?.depositEth !== "number" || !body.totals || !body.borrowers || !body.recent)
        throw new Error("The auction bidder sent an unexpected answer.");
      return body as AuctionBidderSummary;
    },
    refetchInterval: 15_000,
  });
  const s = q.data;
  const fresh = !!s && now - Date.parse(s.updatedAt) < STALE_MS;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          Base auction bidder
          {s ? (
            <>
              <Badge variant={fresh ? "default" : "destructive"}>
                {fresh ? "Running" : `Not responding, last report ${ago(s.updatedAt, now)}`}
              </Badge>
              {s.mode === "live" ? (
                <Badge className="bg-emerald-600">LIVE — bids real ETH</Badge>
              ) : (
                <Badge variant="outline">Prices auctions, does not bid</Badge>
              )}
              <Badge variant={s.feedConnected ? "outline" : "destructive"}>
                {s.feedConnected ? "Auction feed connected" : "Auction feed disconnected"}
              </Badge>
            </>
          ) : null}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          When a Chainlink price update on Base puts an Aave V3 loan up for liquidation, the right
          to go first is auctioned in about two seconds. This bot prices each auction and bids for
          it.
        </p>
        {q.isLoading ? (
          <div className="flex items-center gap-2">
            <Loader2 className="size-4 animate-spin" /> Loading…
          </div>
        ) : null}
        {q.isError ? (
          <div className="flex items-center gap-2 text-destructive">
            <AlertTriangle className="size-4" /> {(q.error as Error).message}
          </div>
        ) : null}
        {s ? (
          <>
            {s.needsEth ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-amber-500/60 bg-amber-500/10 p-3"
              >
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />
                <span>
                  <strong>Needs ETH.</strong> The deposit is {eth(s.depositEth)}, and a typical bid
                  needs about {s.typicalDepositEth} ETH. Send ETH on Base to the bot&apos;s wallet
                  and it tops up its deposit by itself.
                </span>
              </div>
            ) : null}
            <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2 lg:grid-cols-5">
              <Figure
                label="Auction deposit"
                value={eth(s.depositEth)}
                hint={`${eth(s.walletEth)} in the wallet for gas`}
              />
              <Figure
                label="Auctions seen"
                value={s.auctions.toLocaleString()}
                hint={`since its last start ${ago(s.startedAt, now)}`}
              />
              <Figure
                label="Loans ready to liquidate"
                value={s.liquidatable.toLocaleString()}
                hint="found in those auctions"
              />
              <Figure
                label="Bids placed"
                value={s.totals.bids.toLocaleString()}
                hint={s.liveSince ? `went live ${ago(s.liveSince, now)}` : "not live yet"}
              />
              <Figure
                label="Won"
                value={s.totals.won.toLocaleString()}
                hint={`est. ${usd(s.totals.keptUsd)} kept after gas and bids`}
              />
            </div>
            {s.recent.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-xs text-muted-foreground">
                    <tr>
                      <th className="py-1 pr-3">When</th>
                      <th className="pr-3">Collateral / debt</th>
                      <th className="pr-3">Loan repaid</th>
                      <th className="pr-3">Result</th>
                      <th>Est. kept</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.recent.map((r, i) => (
                      <tr key={`${r.t}:${i}`} className="border-t">
                        <td className="whitespace-nowrap py-1 pr-3">{ago(r.t, now)}</td>
                        <td className="pr-3">{r.pair}</td>
                        <td className="pr-3 tabular-nums">{usd(r.repayUsd)}</td>
                        <td className="pr-3">{r.result}</td>
                        <td className="tabular-nums">
                          {r.keptUsd === null ? "—" : usd(r.keptUsd)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-muted-foreground">
                No results yet. The bot bids when a price update makes a loan liquidatable and the
                win would pay.
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              {s.borrowers.known.toLocaleString()} borrowers known ·{" "}
              {s.borrowers.withDebt.toLocaleString()} with debt ·{" "}
              {s.borrowers.watched.toLocaleString()} watched closely
              {s.borrowers.firstPassDone
                ? ""
                : " · first pass through all borrowers still running"}{" "}
              · last feed message {ago(s.lastMessageAt, now)}
            </p>
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}
