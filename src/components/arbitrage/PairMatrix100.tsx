import { useEffect, useMemo, useState } from "react";

import { ArrowUpRight, Coins, Search, Sparkles } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ARB_API_URL, ARB_PRIVATE_API } from "@/config/crypto-arb";
import thresholds from "@/config/market-pair-thresholds.json";
import MARKET_PAIRS from "@/config/market-pairs.json";
import { type MatrixCexPrice, useCeFiMatrixFeeds } from "@/hooks/useCeFiMatrixFeeds";
import { useMatrixDexQuotes } from "@/hooks/useMatrixDexQuotes";
import { MATRIX_QUOTE_MAX_AGE_MS, matrixRoute } from "@/lib/amm/matrix-quotes";

import type { Snapshot } from "@/types/crypto-arb";

export interface MatrixPair {
  id: number;
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  binance: string;
  bybit: string;
  okx: string;
  coinbase: string;
  kraken: string;
  minNetEdgePct: string;
  tier: string;
}

export const PAIR_MATRIX_DATA: MatrixPair[] = MARKET_PAIRS.map((symbol, index) => {
  const [baseAsset = "", quoteAsset = ""] = symbol.split("/");
  return {
    id: index + 1,
    symbol,
    baseAsset,
    quoteAsset,
    binance: "Unverified",
    bybit: "Unverified",
    okx: "Unverified",
    coinbase: "Unverified",
    kraken: "Unverified",
    minNetEdgePct:
      (thresholds as Record<string, { minNetEdgePct: string }>)[symbol]?.minNetEdgePct ?? "0.40%",
    tier: (thresholds as Record<string, { tier: string }>)[symbol]?.tier ?? "Requested market",
  };
});

const NON_BASE_L1_ASSETS = new Set([
  "ADA", "ALGO", "APT", "AR", "ATOM", "AVAX", "BCH", "BNB", "CELO", "DASH",
  "DOGE", "DOT", "EGLD", "EOS", "ETC", "FIL", "FLOW", "FTM", "HBAR", "ICP",
  "INJ", "IOTA", "KAVA", "KDA", "KSM", "LTC", "MINA", "NEAR", "NEO", "ONE",
  "ONT", "QTUM", "ROSE", "RUNE", "RVN", "SEI", "SOL", "STX", "SUI", "THETA",
  "TIA", "TON", "TRX", "VET", "WAVES", "XCH", "XEC", "XEM", "XLM", "XMR",
  "XRP", "XTZ", "ZEC", "ZEN", "ZIL",
]);

function isNonBaseL1(asset: string): boolean {
  return NON_BASE_L1_ASSETS.has(asset.toUpperCase());
}

interface PairMatrix100Props {
  snapshot?: Snapshot | null;
  onSelectPair?: (symbol: string) => void;
  krakenBalances?: {
    free?: Record<string, number>;
  };
}

export function PairMatrix100({ onSelectPair, krakenBalances, snapshot }: PairMatrix100Props) {
  const { quotes, now } = useMatrixDexQuotes(MARKET_PAIRS);
  const baseMappedCount = useMemo(
    () => PAIR_MATRIX_DATA.filter((p) => Boolean(matrixRoute(p.symbol))).length,
    []
  );
  const {
    coinbaseConnected,
    krakenConnected,
    binanceConnected,
    bybitConnected,
    okxConnected,
    getCoinbaseQuote,
    getKrakenQuote,
    getBinanceQuote,
    getBybitQuote,
    getOkxQuote,
  } = useCeFiMatrixFeeds();
  const [dexOnly, setDexOnly] = useState(false);
  const venueIndex = useMemo(
    () => new Map(snapshot?.venues.map((v) => [`${v.exchange}:${v.symbol}`, v]) ?? []),
    [snapshot]
  );
  const [search, setSearch] = useState("");
  const [filterFundedOnly, setFilterFundedOnly] = useState(false);
  const [internalBalances, setInternalBalances] = useState<Record<string, number>>({});

  useEffect(() => {
    let active = true;
    if (ARB_PRIVATE_API && !krakenBalances?.free) {
      const load = async () => {
        try {
          if (typeof fetch === "function") {
            const res = await fetch(`${ARB_API_URL}/api/kraken/account`, {
              signal: AbortSignal.timeout(2500),
            });
            if (res && res.ok && active) {
              const data = await res.json();
              if (data && data.free && active) {
                setInternalBalances(data.free);
              }
            }
          }
        } catch {
          // Ignore fetch errors
        }
      };
      load();
    }
    return () => {
      active = false;
    };
  }, [krakenBalances]);

  const freeAssets: Record<string, number> = useMemo(() => {
    return krakenBalances?.free || internalBalances || {};
  }, [krakenBalances, internalBalances]);

  // Check if user holds the asset in Kraken
  const getHoldingStatus = (p: MatrixPair) => {
    const assets = freeAssets || {};
    const baseHolding = Number(assets[p.baseAsset] || 0);
    const quoteHolding = Number(assets[p.quoteAsset] || 0);
    if (baseHolding > 0 && quoteHolding > 0) {
      return {
        isFunded: true,
        summary: `Base and quote held: ${baseHolding < 1 ? baseHolding.toFixed(4) : baseHolding.toFixed(2)} ${p.baseAsset} + ${quoteHolding.toFixed(6)} ${p.quoteAsset}`,
        color: "bg-emerald-100 text-emerald-900 border-emerald-300",
      };
    }
    if (baseHolding > 0) {
      return {
        isFunded: true,
        summary: `${baseHolding < 1 ? baseHolding.toFixed(4) : baseHolding.toFixed(2)} ${p.baseAsset} Ready to Sell`,
        color: "bg-purple-100 text-purple-900 border-purple-300",
      };
    }
    if (quoteHolding > 0) {
      return {
        isFunded: true,
        summary: `${quoteHolding.toFixed(6)} ${p.quoteAsset} Available`,
        color: "bg-blue-100 text-blue-900 border-blue-300",
      };
    }
    return {
      isFunded: false,
      summary: "No Kraken Balance",
      color: "bg-slate-100 text-slate-500 border-slate-200",
    };
  };

  const filteredPairs = useMemo(() => {
    return PAIR_MATRIX_DATA.filter((p) => {
      const matchesSearch =
        p.symbol.toLowerCase().includes(search.toLowerCase()) ||
        p.baseAsset.toLowerCase().includes(search.toLowerCase()) ||
        p.tier.toLowerCase().includes(search.toLowerCase());

      if (!matchesSearch) return false;
      if (dexOnly && !matrixRoute(p.symbol)) return false;
      if (filterFundedOnly) {
        return getHoldingStatus(p).isFunded;
      }
      return true;
    });
  }, [search, filterFundedOnly, freeAssets, dexOnly]);

  const cexQuote = (exchange: string, symbol: string) => {
    const fmt = (live: MatrixCexPrice) =>
      `Bid ${live.bid.toLocaleString(undefined, { maximumSignificantDigits: 7 })} / Ask ${live.ask.toLocaleString(undefined, { maximumSignificantDigits: 7 })}`;

    // 1. Direct live feed, one per venue
    const liveGetter = {
      coinbase: getCoinbaseQuote,
      kraken: getKrakenQuote,
      binance: getBinanceQuote,
      bybit: getBybitQuote,
      okx: getOkxQuote,
    }[exchange];
    if (liveGetter) {
      const live = liveGetter(symbol);
      if (live) return fmt(live);
    }

    // 2. Fall back to snapshot venueIndex if present (mapping binanceus -> binance column)
    const venue =
      venueIndex.get(`${exchange}:${symbol}`) ??
      (exchange === "binance" ? venueIndex.get(`binanceus:${symbol}`) : undefined);
    if (!venue) return "Unverified";
    if (venue.status === "error") return "Reconnecting";
    if (venue.status !== "live" && venue.status !== "stale") return venue.status;
    if (venue.bid == null || venue.ask == null) return "Awaiting book";
    const bookText = `Bid ${venue.bid.toLocaleString(undefined, { maximumSignificantDigits: 8 })} / Ask ${venue.ask.toLocaleString(undefined, { maximumSignificantDigits: 8 })}`;
    const age = (venue.ageMs ?? Infinity) + Math.max(0, now - (snapshot?.ts ?? now));
    if (venue.status === "live" && age <= 15_000) return bookText;
    if (!venue.error && age <= 120_000) return `${bookText} · Quiet (socket live)`;
    return "Stale";
  };

  return (
    <Card className="border-slate-200 shadow-sm">
      <CardHeader className="border-b border-slate-100 bg-slate-50/60 pb-4">
        <div className="flex flex-col items-start justify-between gap-3 md:flex-row md:items-center">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <Sparkles className="size-4 text-purple-600" />
              <CardTitle className="text-base font-bold text-slate-900">
                {PAIR_MATRIX_DATA.length}-Pair Spot Arbitrage Matrix
              </CardTitle>
              <div className="flex flex-wrap items-center gap-1.5 pl-2">
                {(
                  [
                    {
                      label: "Coinbase",
                      connected: coinbaseConnected,
                      pill: "border-emerald-200 bg-emerald-50 text-emerald-800",
                      dotColor: "bg-emerald-500",
                    },
                    {
                      label: "Kraken",
                      connected: krakenConnected,
                      pill: "border-purple-200 bg-purple-50 text-purple-800",
                      dotColor: "bg-purple-500",
                    },
                    {
                      label: "Binance",
                      connected: binanceConnected,
                      pill: "border-amber-200 bg-amber-50 text-amber-800",
                      dotColor: "bg-amber-500",
                    },
                    {
                      label: "Bybit",
                      connected: bybitConnected,
                      pill: "border-orange-200 bg-orange-50 text-orange-800",
                      dotColor: "bg-orange-500",
                    },
                    {
                      label: "OKX",
                      connected: okxConnected,
                      pill: "border-sky-200 bg-sky-50 text-sky-800",
                      dotColor: "bg-sky-500",
                    },
                  ] as const
                ).map(({ label, connected, pill, dotColor }) => (
                  <span
                    key={label}
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                      connected ? pill : "border-slate-200 bg-slate-100 text-slate-600"
                    }`}
                  >
                    <span
                      className={`size-1.5 rounded-full ${connected ? `animate-pulse ${dotColor}` : "bg-slate-400"}`}
                    />
                    {label}: {connected ? "Streaming Live" : "Connecting…"}
                  </span>
                ))}
              </div>
            </div>
            <CardDescription className="text-xs">
              CeDeFi comparison: Shaggy-Dogg-Dex routed sell quotes on Base alongside centralized
              exchange bid/ask prices streamed directly from Coinbase, Kraken, Binance, Bybit &amp;
              OKX public WebSockets.
            </CardDescription>
          </div>

          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant={filterFundedOnly ? "default" : "outline"}
              onClick={() => setFilterFundedOnly(!filterFundedOnly)}
              className={
                filterFundedOnly
                  ? "bg-emerald-600 text-white hover:bg-emerald-700"
                  : "border-slate-300 text-slate-700"
              }
            >
              <Coins className="mr-1.5 size-3.5" />
              {filterFundedOnly
                ? "Showing Funded Only"
                : `Show All (${PAIR_MATRIX_DATA.length} Pairs)`}
            </Button>
          </div>
        </div>

        {/* Search & Quick Filter Pills */}
        <div className="space-y-2 pt-2">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="absolute left-2.5 top-2.5 size-3.5 text-slate-400" />
              <Input
                placeholder="Filter by symbol (e.g. SEI, ETH, BTC, SOL)..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="h-8 pl-8 font-mono text-xs font-semibold"
              />
            </div>
            <span className="text-xs font-semibold text-slate-500">
              Showing {filteredPairs.length} of {PAIR_MATRIX_DATA.length} pairs
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <span className="mr-1 text-[11px] font-bold text-slate-500">Quick Filters:</span>
            <Button
              size="sm"
              variant={dexOnly ? "default" : "outline"}
              onClick={() => {
                setDexOnly(!dexOnly);
                setSearch("");
                setFilterFundedOnly(false);
              }}
              className="h-6 px-2 text-[10px] font-bold"
            >
              Shaggy-Dogg-Dex · Base mappings ({baseMappedCount})
            </Button>
            {[
              { label: "🟢 My Funded Pairs", query: "", fundedOnly: true },
              { label: "ETH Pairs", query: "ETH", fundedOnly: false },
              { label: "SEI Pairs", query: "SEI", fundedOnly: false },
              { label: "USDC Pairs", query: "USDC", fundedOnly: false },
              { label: "BTC Pairs", query: "BTC", fundedOnly: false },
              { label: `Show All (${PAIR_MATRIX_DATA.length})`, query: "", fundedOnly: false },
            ].map((pill, idx) => (
              <Button
                key={idx}
                size="sm"
                variant={
                  !dexOnly && search === pill.query && filterFundedOnly === pill.fundedOnly
                    ? "default"
                    : "outline"
                }
                onClick={() => {
                  setDexOnly(false);
                  setSearch(pill.query);
                  setFilterFundedOnly(pill.fundedOnly);
                }}
                className={`h-6 px-2 text-[10px] font-bold ${
                  !dexOnly && search === pill.query && filterFundedOnly === pill.fundedOnly
                    ? "bg-purple-600 text-white hover:bg-purple-700"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                }`}
              >
                {pill.label}
              </Button>
            ))}
          </div>
        </div>
      </CardHeader>

      <CardContent className="p-0">
        <div className="max-h-[600px] overflow-auto">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-100 text-slate-600">
              <tr>
                <th className="px-3 py-2 font-bold">#</th>
                <th className="px-3 py-2 font-bold">Pair Symbol</th>
                <th className="px-3 py-2 font-bold text-purple-700">Shaggy-Dogg-Dex</th>
                <th className="px-3 py-2 font-bold">Binance</th>
                <th className="px-3 py-2 font-bold">Bybit</th>
                <th className="px-3 py-2 font-bold">OKX</th>
                <th className="px-3 py-2 font-bold">Coinbase</th>
                <th className="px-3 py-2 font-bold">Kraken</th>
                <th className="px-3 py-2 font-bold">Min Net Edge</th>
                <th className="px-3 py-2 font-bold">Your Kraken Capital Status</th>
                <th className="px-3 py-2 text-right font-bold">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono">
              {filteredPairs.map((pair) => {
                const holding = getHoldingStatus(pair);
                return (
                  <tr
                    key={pair.id}
                    className={`hover:bg-slate-50/80 ${holding.isFunded ? "bg-emerald-50/20" : ""}`}
                  >
                    <td className="px-3 py-2 font-bold text-slate-400">{pair.id}</td>
                    <td className="px-3 py-2 font-bold text-slate-900">
                      {pair.symbol}
                      <span className="ml-1.5 rounded bg-slate-100 px-1 py-0.5 text-[9px] font-normal text-slate-500">
                        {pair.tier}
                      </span>
                    </td>
                    <td className="min-w-48 px-3 py-2 text-purple-700">
                      {!matrixRoute(pair.symbol) ? (
                        <span className="font-normal text-slate-400">
                          {isNonBaseL1(pair.baseAsset)
                            ? `Non-Base L1 (${pair.baseAsset})`
                            : "No Base token mapping"}
                        </span>
                      ) : (
                        <>
                          <div className="font-semibold">
                            {(() => {
                              const quote = quotes[pair.symbol];
                              if (!quote) return <span className="font-normal text-slate-400">Checking route…</span>;
                              if (now - quote.checkedAt > MATRIX_QUOTE_MAX_AGE_MS)
                                return <span className="font-normal text-amber-600">Stale quote</span>;
                              if (quote.status === "rpc-error")
                                return <span className="font-normal text-rose-500">RPC unavailable</span>;
                              if (quote.status === "unavailable")
                                return <span className="font-normal text-slate-400">Pool unquoted</span>;

                              // Illiquidity / Deviation Guard against ghost pools
                              const cbQuote = getCoinbaseQuote(pair.symbol);
                              const krQuote = getKrakenQuote(pair.symbol);
                              const refPrice = cbQuote?.bid ?? krQuote?.bid;
                              const dexNum = parseFloat(quote.output || "0");
                              const isUsdQuote = ["USD", "USDC", "USDT"].includes(pair.quoteAsset);

                              if (refPrice && refPrice > 0 && dexNum > 0 && isUsdQuote) {
                                const deviation = Math.abs(dexNum - refPrice) / refPrice;
                                if (deviation > 0.15) {
                                  return (
                                    <div className="space-y-0.5">
                                      <div className="flex items-center gap-1 font-semibold text-amber-600">
                                        <span className="inline-block size-1.5 rounded-full bg-amber-500 animate-pulse" />
                                        <span>⚠️ Low Depth / Out of Range</span>
                                      </div>
                                      <div className="text-[10px] text-slate-400 font-normal">
                                        1 {quote.inputSymbol} → {quote.output} {quote.outputSymbol} ({(deviation * 100).toFixed(0)}% slippage)
                                      </div>
                                    </div>
                                  );
                                }
                              }

                              return (
                                <div>
                                  <span>{`1 ${quote.inputSymbol} → ${quote.output} ${quote.outputSymbol}`}</span>
                                  {quote.feeTier && (
                                    <span className="ml-1 text-[9px] font-normal text-purple-600">
                                      ({quote.feeTier})
                                    </span>
                                  )}
                                </div>
                              );
                            })()}
                          </div>
                          <span className="text-[10px] text-slate-500">
                            {quotes[pair.symbol]?.venueLabel ?? "Base route"}
                          </span>
                        </>
                      )}
                    </td>
                    {(["binance", "bybit", "okx", "coinbase", "kraken"] as const).map((venue) => {
                      const quote = cexQuote(venue, pair.symbol);
                      const isLive =
                        quote !== "Unverified" &&
                        quote !== "Stale" &&
                        quote !== "Awaiting book";
                      const colorClass = isLive
                        ? venue === "coinbase"
                          ? "text-emerald-700 font-semibold bg-emerald-50/30"
                          : venue === "kraken"
                            ? "text-purple-700 font-semibold bg-purple-50/30"
                            : "text-slate-800"
                        : "text-slate-400";
                      return (
                        <td
                          key={venue}
                          className={`px-3 py-2 text-center text-xs transition-colors ${colorClass}`}
                        >
                          {quote}
                        </td>
                      );
                    })}
                    <td className="px-3 py-2 font-bold text-emerald-600">{pair.minNetEdgePct}</td>
                    <td className="px-3 py-2">
                      <span
                        className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-bold ${holding.color}`}
                      >
                        {holding.summary}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right">
                      <Button
                        size="sm"
                        variant={holding.isFunded ? "default" : "outline"}
                        onClick={() => onSelectPair?.(pair.symbol)}
                        className={`h-6 px-2 text-[10px] font-bold ${
                          holding.isFunded
                            ? "bg-purple-600 text-white hover:bg-purple-700"
                            : "border-slate-200 text-slate-700 hover:bg-slate-100"
                        }`}
                      >
                        Load Pair <ArrowUpRight className="ml-1 size-3" />
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}
