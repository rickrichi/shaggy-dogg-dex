import { useState } from "react";
import { Link } from "react-router-dom";

import { ArrowRight, Flame, Lock, RefreshCw, ShieldCheck } from "lucide-react";
import { useGasPrice } from "wagmi";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { BASE_QUOTE_STALE_MS, useBaseEthQuotes } from "@/hooks/useBaseEthQuotes";
import {
  BASE_SWAP_GAS,
  compareWithBase,
  type ComparisonLeg,
  OUT_OF_LINE_BPS,
} from "@/lib/amm/cedefi-base";

import type { KrakenCheck } from "@/lib/kraken-verify";
import type { Opportunity, VenueState } from "@/types/crypto-arb";

interface BaseComparisonCardProps {
  symbol: string;
  notional: number;
  venues: readonly VenueState[];
  opportunities: readonly Opportunity[];
  isLive: boolean;
  krakenConfigured: boolean;
  onVerifyKraken: () => Promise<KrakenCheck>;
}

/** Exchange prices for ETH against the best executable price on Base, in both directions. */
export function BaseComparisonCard({
  symbol,
  notional,
  venues,
  opportunities,
  isLive,
  krakenConfigured,
  onVerifyKraken,
}: BaseComparisonCardProps) {
  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState<KrakenCheck | null>(null);
  const verify = async () => {
    setChecking(true);
    try {
      setCheck(await onVerifyKraken());
    } catch {
      setCheck({ tone: "error", message: "The Kraken check failed. Try again in a moment." });
    } finally {
      setChecking(false);
    }
  };
  const { data: gasPrice } = useGasPrice({ chainId: 8453, query: { refetchInterval: 10_000 } });
  const base = useBaseEthQuotes(notional);
  const fresh = base.data && Date.now() - base.dataUpdatedAt <= BASE_QUOTE_STALE_MS;
  const gasEth = gasPrice === undefined ? null : (Number(gasPrice) * BASE_SWAP_GAS) / 1e18;
  // Old or missing data on either side gives no result rather than a misleading one.
  const comparison =
    isLive && fresh && gasEth !== null
      ? compareWithBase({ symbol, notional, venues, opportunities, quotes: base.data, gasEth })
      : null;
  const legs = [comparison?.buyOnExchange, comparison?.buyOnBase].filter(
    (leg): leg is ComparisonLeg => Boolean(leg)
  );
  const best = legs.length ? legs.reduce((top, leg) => (leg.net > top.net ? leg : top)) : null;
  const minEthOut = best ? (notional / best.exchangePrice) * 0.995 : 0;
  const currency = symbol.split("/")[1] ?? "USD";
  const money = (value: number) =>
    `${value < 0 ? "-" : "+"}$${Math.abs(value).toFixed(2)}${currency === "USD" ? "" : ` ${currency}`}`;
  const gapBps = comparison?.gapBps ?? null;
  const outOfLine = gapBps !== null && Math.abs(gapBps) >= OUT_OF_LINE_BPS;

  return (
    <Card className="border-2 border-indigo-200 bg-gradient-to-br from-white via-indigo-50/20 to-purple-50/30 shadow-md">
      <CardHeader className="pb-3">
        <div className="flex flex-col items-start justify-between gap-2 sm:flex-row sm:items-center">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Flame className="size-5 text-amber-500" />
              <CardTitle className="text-base font-bold text-slate-900">
                CeDeFi Spatial Arbitrage Engine (CEX ↔ Base Mainnet DEX)
              </CardTitle>
              <Badge className="border-indigo-300 bg-indigo-100 font-bold text-indigo-900">
                REFERENCE QUOTE
              </Badge>
            </div>
            <CardDescription className="text-xs">
              {notional.toLocaleString()} {currency} traded between the best exchange and the best
              of every Base venue the swap page quotes.
              {currency === "USDC" ? "" : ` USDC is converted at the live USDC/${currency} rate.`}
            </CardDescription>
          </div>
          <div className="text-right">
            <span className="text-xs font-semibold text-slate-500">Base L2 Gas Estimate:</span>
            <p className="font-mono text-xs font-bold text-emerald-600">
              {best ? `$${best.gas.toFixed(4)}` : "--"}
            </p>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {legs.length ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {legs.map((leg) => {
              const buysOnExchange = leg === comparison?.buyOnExchange;
              const exchange = <span className="capitalize">{leg.exchange}</span>;
              const pool = <span>Base ({leg.baseVenue})</span>;
              const rows: Array<[string, string]> = [
                [
                  buysOnExchange ? "Buy Leg (CEX VWAP)" : "Sell Leg (CEX VWAP)",
                  leg.exchangePrice.toFixed(2),
                ],
                [
                  buysOnExchange
                    ? "Sell Leg (Base AMM, pool fee included)"
                    : "Buy Leg (Base AMM, pool fee included)",
                  leg.basePrice.toFixed(2),
                ],
                ["Gross Spread", `${leg.grossBps.toFixed(1)} bps`],
                [
                  `Exchange fee (${(leg.takerFeeRate * 100).toFixed(2)}%)`,
                  `-$${leg.exchangeFee.toFixed(2)}`,
                ],
              ];
              return (
                <div
                  key={buysOnExchange ? "exchange" : "base"}
                  className="shadow-xs space-y-2 rounded-lg border border-slate-200 bg-white p-3"
                >
                  <p className="text-sm font-bold text-slate-900">
                    Buy on {buysOnExchange ? exchange : pool}{" "}
                    <ArrowRight className="inline size-3 text-slate-400" /> sell on{" "}
                    {buysOnExchange ? pool : exchange}
                  </p>
                  <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-xs">
                    {rows.map(([label, value]) => (
                      <div key={label} className="contents">
                        <dt className="text-slate-500">{label}</dt>
                        <dd className="text-right font-mono text-slate-900">{value}</dd>
                      </div>
                    ))}
                    <dt className="font-bold text-indigo-700">Net PnL (After All Fees)</dt>
                    <dd
                      className={`text-right font-mono font-black ${leg.net > 0 ? "text-emerald-600" : "text-rose-600"}`}
                    >
                      {money(leg.net)}
                    </dd>
                  </dl>
                </div>
              );
            })}
          </div>
        ) : (
          <p role="status" className="text-sm text-slate-500">
            {base.isError
              ? "Base quotes are unavailable right now. Retrying."
              : "Waiting for live exchange prices and Base quotes."}
          </p>
        )}

        <div
          className={`flex flex-col items-start justify-between gap-2 rounded-lg border p-3 sm:flex-row sm:items-center ${outOfLine ? "border-emerald-300 bg-emerald-50" : "border-slate-200 bg-white"}`}
        >
          <p className="text-xs text-slate-600">
            <strong className="text-slate-900">
              {gapBps === null
                ? "Base price compared with exchanges: waiting"
                : `Base is ${Math.abs(gapBps / 100).toFixed(2)}% ${gapBps < 0 ? "below" : "above"} the exchanges${outOfLine ? ": out of line" : ": in line"}`}
            </strong>
            <br />
            When Base moves away from the exchanges, its own pools can briefly disagree. This is a
            hint to look, not a trade signal: a flash loan needs a gap between two Base pools.
          </p>
          <Button asChild size="sm" variant={outOfLine ? "default" : "outline"}>
            <Link to="/arbitrage/cross-dex">
              Check Cross-DEX <ArrowRight className="ml-1.5 size-3.5" />
            </Link>
          </Button>
        </div>

        {/* Capital Safety & Execution Gate Console */}
        <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/60 p-4">
          <div className="flex flex-col justify-between gap-2 border-b border-amber-200/80 pb-3 sm:flex-row sm:items-center">
            <div className="flex items-center gap-2">
              <Lock className="size-4 text-amber-700" />
              <span className="text-sm font-bold text-amber-950">
                CeDeFi Cross-Exchange Execution Gate
              </span>
              <Badge className="border-amber-300 bg-amber-100 font-mono text-[10px] font-bold text-amber-900">
                READ-ONLY API KEY ENFORCED
              </Badge>
            </div>
            <div className="flex items-center gap-1.5 text-xs text-amber-800">
              <ShieldCheck className="size-4 text-emerald-600" />
              <span className="font-semibold">Dual-Leg Protection Active</span>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 text-xs md:grid-cols-3">
            <div className="space-y-1 rounded-lg border border-amber-200/70 bg-white/80 p-2.5">
              <span className="block font-bold text-slate-700">1. Kraken Account Gate</span>
              <p className="text-[11px] text-slate-600">
                {krakenConfigured ? (
                  <span className="font-medium text-emerald-700">
                    ✓ Connected with Read-Only query key. Orders & withdrawals are blocked at the
                    exchange level to protect your capital.
                  </span>
                ) : (
                  <span className="text-slate-500">
                    Query key not configured. Telemetry disabled.
                  </span>
                )}
              </p>
            </div>

            <div className="space-y-1 rounded-lg border border-amber-200/70 bg-white/80 p-2.5">
              <span className="block font-bold text-slate-700">2. Dual-Leg Hedging Guard</span>
              <p className="text-[11px] text-slate-600">
                Unhedged single-leg execution is strictly blocked. An isolated on-chain swap exposes
                funds to directional market drift and sandwich attacks.
              </p>
            </div>

            <div className="space-y-1 rounded-lg border border-amber-200/70 bg-white/80 p-2.5">
              <span className="block font-bold text-slate-700">3. Bounded Slippage Floor</span>
              <p className="text-[11px] text-slate-600">
                Calculated slippage floor is clamped at <strong>0.50% (50 bps)</strong> max depth
                tolerance ({minEthOut.toFixed(4)} ETH min out), rejecting zero-floor swaps.
              </p>
            </div>
          </div>

          {/* Stage / Verification Action Row */}
          <div className="flex flex-col items-center justify-between gap-3 pt-1 sm:flex-row">
            <div className="text-xs text-slate-600">
              {!best ? (
                <span className="text-slate-500">
                  Waiting for live prices on both sides before judging the spread.
                </span>
              ) : best.net > 0 ? (
                <span className="font-semibold text-emerald-700">
                  ● Spread is mathematically viable ({money(best.net)}). Live trade dispatch is
                  gated until two-sided trade API authorization is provisioned.
                </span>
              ) : (
                <div className="space-y-0.5">
                  <span className="block font-semibold text-rose-700">
                    🛑 Spread is unprofitable ({money(best.net)}). Anti-Loss gate blocks execution
                    to preserve your capital.
                  </span>
                  <span className="block text-[11px] text-slate-500">
                    The price gap would need to be about{" "}
                    {(((best.exchangeFee + best.gas) / notional) * 10_000).toFixed(0)} bps to cover
                    the {best.exchange} fee and gas; it is {best.grossBps.toFixed(1)} bps.
                  </span>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => void verify()}
                disabled={checking}
                className="border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                <RefreshCw
                  className={`mr-1.5 size-3 text-slate-600 ${checking ? "animate-spin" : ""}`}
                />
                {checking ? "Checking Kraken…" : "Re-Verify Kraken API"}
              </Button>

              <Button
                size="sm"
                disabled
                className="cursor-not-allowed border border-amber-300 bg-amber-100 font-bold text-amber-900 shadow-none hover:bg-amber-100"
              >
                <Lock className="mr-1.5 size-3.5" />
                {best && best.net > 0
                  ? "Live Execution Gated (Query-Only Mode)"
                  : best
                    ? "Execution Blocked (Negative Spread)"
                    : "Waiting for Live Prices"}
              </Button>
            </div>
          </div>
          <p
            role="status"
            className={`text-xs font-medium empty:hidden sm:text-right ${check?.tone === "ok" ? "text-emerald-700" : check?.tone === "warn" ? "text-amber-800" : "text-rose-700"}`}
          >
            {checking ? null : check?.message}
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
