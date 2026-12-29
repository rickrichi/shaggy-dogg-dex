// src/components/arbitrage/CeDeFiStudio.tsx
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Coins,
  Globe,
  Key,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { ARB_LIVE_API_URL, ARB_PRIVATE_API } from "@/config/crypto-arb";
import { useCeFiArbStream } from "@/hooks/useCeFiArbStream";
import { useLiveAccounts } from "@/hooks/useLiveAccounts";
import { BASE_COMPARABLE_PAIRS } from "@/lib/amm/cedefi-base";
import { verifyKraken } from "@/lib/kraken-verify";
import { type KrakenTriangularRoute, useKrakenScanner } from "@/providers/KrakenScannerProvider";

import { BaseComparisonCard } from "./BaseComparisonCard";
import { KrakenTriangleJournal } from "./KrakenTriangleJournal";
import { LiveVenueComparison } from "./LiveVenueComparison";
import { WorldExchangePrices } from "./WorldExchangePrices";

import type { Subscription, VenueState } from "@/types/crypto-arb";

const PAIR_THRESHOLDS: Record<string, { pct: string; bps: number }> = {
  "BTC/USDT": { pct: "0.10%", bps: 10 },
  "ETH/USDT": { pct: "0.10%", bps: 10 },
  "SOL/USDT": { pct: "0.12%", bps: 12 },
  "XRP/USDT": { pct: "0.12%", bps: 12 },
  "USDC/USDT": { pct: "0.08%", bps: 8 },
  "BNB/USDT": { pct: "0.15%", bps: 15 },
  "DOGE/USDT": { pct: "0.15%", bps: 15 },
  "ADA/USDT": { pct: "0.15%", bps: 15 },
  "LINK/USDT": { pct: "0.15%", bps: 15 },
  "AVAX/USDT": { pct: "0.15%", bps: 15 },
  "SUI/USDT": { pct: "0.18%", bps: 18 },
  "LTC/USDT": { pct: "0.15%", bps: 15 },
  "BCH/USDT": { pct: "0.15%", bps: 15 },
  "PEPE/USDT": { pct: "0.25%", bps: 25 },
  "ETH/USD": { pct: "0.10%", bps: 10 },
  "BTC/USD": { pct: "0.10%", bps: 10 },
  "SOL/USD": { pct: "0.12%", bps: 12 },
};

const POPULAR_PAIRS = [
  "BTC/USDT",
  "ETH/USDT",
  "SOL/USDT",
  "XRP/USDT",
  "USDC/USDT",
  "DOGE/USDT",
  "SUI/USDT",
  "PEPE/USDT",
  "ETH/USD",
];

interface CeDeFiStudioProps {
  initialSymbol?: string;
  onBackToMatrix?: () => void;
  onSelectSymbol?: (symbol: string) => void;
  onRecordTx?: (tx: {
    txHash: string;
    type: "CROSS_DEX_SPREAD" | "TRIANGULAR_ARB";
    summary: string;
    explorerUrl: string;
  }) => void;
}

export function CeDeFiStudio({
  onRecordTx: _onRecordTx,
  initialSymbol,
  onBackToMatrix,
  onSelectSymbol,
}: CeDeFiStudioProps) {
  const [notional, setNotional] = useState<number>(1000);
  const [selectedSymbol, setSelectedSymbol] = useState<string>(initialSymbol || "ETH/USD");

  const handleSetSymbol = useCallback(
    (sym: string) => {
      setSelectedSymbol(sym);
      onSelectSymbol?.(sym);
    },
    [onSelectSymbol]
  );

  useEffect(() => {
    if (initialSymbol && initialSymbol !== selectedSymbol) {
      setSelectedSymbol(initialSymbol);
    }
  }, [initialSymbol, selectedSymbol]);

  const {
    krakenAccount,
    alpacaAccount,
    connected: accountsConnected,
    connectionError: accountConnectionError,
    refresh: refreshAccounts,
  } = useLiveAccounts();
  const fetchKrakenAccount = refreshAccounts;

  const {
    enabled: isAutoSnipeKraken,
    setEnabled: setIsAutoSnipeKraken,
    capital: snipeCapitalUsdc,
    setCapital: setSnipeCapitalUsdc,
    opportunities: krakenTriangularOpps,
    scanning: isScanningTriangular,
    error: scanError,
    lastSuccessAt,
    takerFee,
    scan: scanKrakenTriangular,
  } = useKrakenScanner();
  const [isExecutingKrakenTrade, setIsExecutingKrakenTrade] = useState(false);
  const triangleIntent = useRef<{ routeId: string; requestId: string } | null>(null);
  const triangleInFlight = useRef(false);
  const [lastSnipeLog, setLastSnipeLog] = useState<string | null>(null);
  const [krakenTradingPerm, setKrakenTradingPerm] = useState<{
    trading_enabled: boolean;
    reason: string;
    details?: string;
  } | null>(null);

  const fetchTradingPermissions = useCallback(async () => {
    try {
      const res = await fetch(`${ARB_LIVE_API_URL}/api/kraken/trading-permissions`);
      if (res.ok) {
        const json = await res.json();
        setKrakenTradingPerm(json);
      }
    } catch {
      // quiet fail
    }
  }, []);

  const handleExecuteKrakenTrade = useCallback(
    async (route: KrakenTriangularRoute) => {
      if (triangleInFlight.current) return;
      if (triangleIntent.current && triangleIntent.current.routeId !== route.id) {
        toast.error(
          "Retry the pending triangle or check its broker status before selecting another route."
        );
        return;
      }
      if (!krakenTradingPerm?.trading_enabled) {
        toast.error(
          krakenTradingPerm?.reason || "Trading permission not enabled on Kraken API key."
        );
        return;
      }
      if (!route.isProfitable) {
        toast.warning(
          `Anti-Loss Guard: Trade held because net return is negative (${route.netProfitPct}).`
        );
        return;
      }
      if (
        !triangleIntent.current &&
        !window.confirm(
          `Execute ${route.route} using up to $${route.capitalUsdc.toFixed(2)} USD on Kraken? Three real orders will be submitted. Partial fills can leave currency exposure.`
        )
      )
        return;
      setIsExecutingKrakenTrade(true);
      triangleInFlight.current = true;
      triangleIntent.current ??= { routeId: route.id, requestId: crypto.randomUUID() };
      try {
        const res = await fetch(`${ARB_LIVE_API_URL}/api/kraken/triangular/execute`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Trade-Intent": "live" },
          body: JSON.stringify({
            ...route,
            confirmLive: true,
            requestId: triangleIntent.current.requestId,
          }),
          signal: AbortSignal.timeout(45000),
        });
        const data = await res.json();
        if (res.ok || (res.status >= 400 && res.status < 500)) triangleIntent.current = null;
        if (data.success) {
          toast.success(`🎉 Real trade executed on Kraken! ${data.summary}`);
          setLastSnipeLog(`✅ Executed ${route.asset} triangle on Kraken (+${route.netProfitPct})`);
          fetchKrakenAccount();
          scanKrakenTriangular();
        } else {
          toast.error(`Kraken trade failed: ${data.error || data.detail}`);
        }
      } catch (err) {
        toast.error(`Execution error: ${String(err)}`);
      } finally {
        triangleInFlight.current = false;
        setIsExecutingKrakenTrade(false);
      }
    },
    [krakenTradingPerm, fetchKrakenAccount, scanKrakenTriangular]
  );

  useEffect(() => {
    // Kraken permissions and scans come from the local crypto-arb backend only.
    if (!ARB_PRIVATE_API && !accountsConnected) return;
    fetchTradingPermissions();
  }, [fetchTradingPermissions, accountsConnected]);

  const quoteAsset = selectedSymbol.split("/")[1] || "USD";
  const sub: Subscription = useMemo(
    () => ({
      notional,
      minNetBps: -1e9,
      symbols: [selectedSymbol],
    }),
    [notional, selectedSymbol]
  );

  const { lagMs, venues, opportunities, isLive, refetchSnapshot } = useCeFiArbStream(sub);

  // Filter venues by selected asset
  const filteredVenues = useMemo(
    () => venues.filter((v: VenueState) => v.symbol === selectedSymbol),
    [venues, selectedSymbol]
  );

  return (
    <div className="space-y-6">
      {/* ── KRAKEN INTRA-EXCHANGE TRIANGULAR ARBITRAGE (REAL SPOT EXECUTION) ── */}
      <Card className="border-2 border-emerald-400/80 bg-gradient-to-r from-emerald-950 via-slate-900 to-indigo-950 text-white shadow-xl">
        <CardHeader className="pb-3">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div className="flex items-center gap-3">
              <div className="flex size-10 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-400 ring-2 ring-emerald-500/50">
                <Coins className="size-6" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <CardTitle className="text-lg font-black text-white">
                    Kraken Intra-Exchange Arbitrage (Real Spot Execution)
                  </CardTitle>
                  <Badge className="border-emerald-500/30 bg-emerald-500/20 font-mono text-[10px] text-emerald-300">
                    100% On-Exchange • Zero Bridge Risk
                  </Badge>
                </div>
                <CardDescription className="text-xs text-slate-300">
                  Scan USD ➔ BTC ➔ asset ➔ USD routes and their reverse using live Kraken books.
                  Each execution requires your confirmation. Partial fills can leave currency
                  exposure.
                </CardDescription>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="shadow-xs flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800/90 px-3 py-1.5">
                <Switch
                  checked={isAutoSnipeKraken}
                  onCheckedChange={setIsAutoSnipeKraken}
                  id="auto-snipe-kraken"
                />
                <label
                  htmlFor="auto-snipe-kraken"
                  className="cursor-pointer select-none text-xs font-bold text-white"
                >
                  {isAutoSnipeKraken ? "🟢 Automatic scanning ON" : "⚪ Automatic scanning OFF"}
                </label>
              </div>

              <Button
                variant="outline"
                size="sm"
                onClick={scanKrakenTriangular}
                disabled={isScanningTriangular}
                className="border-emerald-400/50 bg-emerald-950/60 text-xs font-bold text-emerald-300 hover:bg-emerald-900/80"
              >
                {isScanningTriangular ? (
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="mr-1.5 size-3.5" />
                )}
                Scan Live Kraken Order Books
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          <p className="text-xs text-slate-300">
            Automatic scanning keeps your setting and continues across pages while this app is open.
            Browser suspension or closing the app stops browser-based scans. Trades require
            confirmation.
          </p>
          {takerFee !== null && (
            <p className="text-xs text-slate-300">
              Public scan estimates apply {(takerFee * 100).toFixed(2)}% taker fees to each leg.
              Your account fee tier, exchange minimums and actual fills need verification before
              trading.
            </p>
          )}
          {scanError && (
            <p role="alert" className="text-xs text-amber-200">
              {scanError}{" "}
              {isAutoSnipeKraken
                ? "Automatic scanning remains ON and will retry."
                : "Try again when the scanner service is available."}
            </p>
          )}
          {/* Permission Status Alert */}
          {krakenTradingPerm && !krakenTradingPerm.trading_enabled ? (
            <div className="rounded-xl border border-amber-500/40 bg-amber-950/40 p-3.5 text-xs text-amber-200">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="mt-0.5 size-5 shrink-0 text-amber-400" />
                <div className="space-y-1">
                  <div className="font-bold text-amber-100">
                    Kraken API Key Permission Required for Real Trades
                  </div>
                  <p className="text-[11px] text-amber-200/90">{krakenTradingPerm.reason}</p>
                  <div className="mt-2 rounded bg-black/40 p-2 font-mono text-[11px] text-amber-300">
                    Add your Kraken key through the desktop app's exchange settings, then restart.
                    Reading balances requires query permissions. Executing and settling orders also
                    requires create and cancel permissions and live trading enabled locally.
                  </div>
                </div>
              </div>
            </div>
          ) : krakenTradingPerm?.trading_enabled ? (
            <div className="flex items-center justify-between rounded-lg border border-emerald-500/40 bg-emerald-950/40 px-3 py-2 text-xs font-semibold text-emerald-200">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="size-4 text-emerald-400" />
                <span>
                  Kraken order queries available. Each real trade requires confirmation and a fresh
                  balance check.
                </span>
              </div>
              {lastSnipeLog && (
                <span className="font-mono text-[11px] text-emerald-300">{lastSnipeLog}</span>
              )}
            </div>
          ) : null}

          {/* Scanned Live Triangular Routes Table */}
          <div className="space-y-2">
            <div className="flex flex-col justify-between gap-2 text-xs font-bold text-slate-300 sm:flex-row sm:items-center">
              <div className="flex items-center gap-2">
                <span>
                  Live Scanned Kraken Triangular Loops ({krakenTriangularOpps.length} Routes)
                </span>
                <Badge className="border-emerald-500/40 bg-emerald-950/60 font-mono text-[10px] text-emerald-300">
                  {scanError
                    ? "Scan unavailable"
                    : isAutoSnipeKraken
                      ? lastSuccessAt
                        ? "⚡ 3.5s Scan Active"
                        : "Waiting for first scan"
                      : "Manual scan"}
                </Badge>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-slate-400">Capital:</span>
                <Button
                  size="sm"
                  variant={snipeCapitalUsdc === 25 ? "default" : "outline"}
                  onClick={() => setSnipeCapitalUsdc(25.0)}
                  className={`h-6 px-2 font-mono text-[10px] ${
                    snipeCapitalUsdc === 25
                      ? "bg-emerald-600 text-white hover:bg-emerald-500"
                      : "border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700"
                  }`}
                >
                  $25.00 USD
                </Button>
                <Button
                  size="sm"
                  variant={snipeCapitalUsdc === 100 ? "default" : "outline"}
                  onClick={() => setSnipeCapitalUsdc(100)}
                  className={`h-6 px-2 font-mono text-[10px] ${
                    snipeCapitalUsdc === 100
                      ? "bg-emerald-600 text-white hover:bg-emerald-500"
                      : "border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700"
                  }`}
                >
                  $100.00 USD
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {krakenTriangularOpps.slice(0, 6).map((opp) => (
                <div
                  key={opp.id}
                  className="flex flex-col justify-between rounded-lg border border-slate-700/80 bg-slate-800/60 p-3 transition-colors hover:border-emerald-500/50"
                >
                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs font-bold text-white">
                        {opp.asset} Triangle ({opp.direction})
                      </span>
                      <Badge
                        className={`font-mono text-[10px] font-bold ${
                          opp.isProfitable
                            ? "border-emerald-500 bg-emerald-500/20 text-emerald-300"
                            : "border-slate-600 bg-slate-700 text-slate-300"
                        }`}
                      >
                        Net: {opp.netProfitPct}
                      </Badge>
                    </div>
                    <p className="font-mono text-[11px] text-slate-300">{opp.route}</p>
                    <div className="flex items-center gap-3 pt-1 text-[10px] text-slate-400">
                      <span>
                        Capital: <strong>${opp.capitalUsdc} USD</strong>
                      </span>
                      <span>
                        Est Return:{" "}
                        <strong
                          className={opp.isProfitable ? "text-emerald-400" : "text-slate-300"}
                        >
                          ${opp.expectedUsdcOut} USD
                        </strong>
                      </span>
                    </div>
                  </div>

                  <div className="mt-2.5 flex items-center justify-between border-t border-slate-700/60 pt-2">
                    <span className="font-mono text-[10px] text-slate-400">
                      Legs: {opp.legs.map((l) => `${l.action} ${l.pair}`).join(" ➔ ")}
                    </span>
                    <Button
                      size="sm"
                      onClick={() => handleExecuteKrakenTrade(opp)}
                      disabled={
                        isExecutingKrakenTrade ||
                        !krakenTradingPerm?.trading_enabled ||
                        !opp.isProfitable
                      }
                      className={`h-7 px-2.5 text-[11px] font-bold ${
                        opp.isProfitable && krakenTradingPerm?.trading_enabled
                          ? "shadow-xs animate-pulse cursor-pointer bg-emerald-600 text-white hover:bg-emerald-500"
                          : "cursor-not-allowed bg-slate-700/60 text-slate-400"
                      }`}
                    >
                      {isExecutingKrakenTrade ? (
                        <Loader2 className="mr-1 size-3 animate-spin" />
                      ) : null}
                      {!krakenTradingPerm?.trading_enabled
                        ? "Permission Required"
                        : opp.isProfitable
                          ? `Review trade (+$${opp.netProfitUsdc} estimated)`
                          : "Anti-Loss Lock (Spread Negative)"}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Top Banner: Engine Feed Status & Health */}
      <Card className="border border-purple-200 bg-gradient-to-r from-purple-50/70 via-indigo-50/40 to-white shadow-sm">
        <CardContent className="flex flex-col items-start justify-between gap-4 p-5 md:flex-row md:items-center">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Globe className="size-5 text-purple-600" />
              <h3 className="font-black text-slate-900">
                Institutional CeFi Order Book Scanner (CCXT Pro L2 Feeds)
              </h3>
              <Badge
                className={`font-mono text-xs font-bold ${
                  isLive
                    ? "border-emerald-300 bg-emerald-100 text-emerald-800"
                    : "border-amber-300 bg-amber-100 text-amber-800"
                }`}
              >
                {isLive ? "● LIVE FEED" : "○ CONNECTING"}
              </Badge>
            </div>
            <p className="text-xs text-slate-600">
              Streaming real Level-2 order books directly from institutional exchanges (Coinbase,
              Kraken, Bitstamp, Gemini) with exact VWAP depth depletion and taker-fee math.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="shadow-xs flex items-center gap-2 rounded-lg border border-purple-200 bg-white px-3 py-1.5">
              <span className="text-xs font-semibold text-slate-500">Latency:</span>
              <span className="font-mono text-xs font-bold text-slate-900">
                {lagMs !== null ? `${lagMs}ms` : "--"}
              </span>
            </div>

            <div className="shadow-xs flex items-center gap-2 rounded-lg border border-purple-200 bg-white px-3 py-1.5">
              <span className="text-xs font-semibold text-slate-500">Live Venues:</span>
              <span className="font-mono text-xs font-bold text-emerald-600">
                {venues.filter((v: VenueState) => v.status === "live").length} /{" "}
                {venues.length || 12}
              </span>
            </div>

            {onBackToMatrix && (
              <Button
                variant="outline"
                size="sm"
                onClick={onBackToMatrix}
                className="shadow-xs border-emerald-300 bg-emerald-50 font-black text-emerald-800 hover:bg-emerald-100"
              >
                <ArrowLeft className="mr-1.5 size-4 text-emerald-600" />
                📊 Return to Pair Matrix
              </Button>
            )}

            <Button
              variant="outline"
              size="sm"
              onClick={refetchSnapshot}
              className="border-purple-200 text-purple-700 hover:bg-purple-50"
            >
              <RefreshCw className="mr-1.5 size-3.5" /> Refresh
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Control Strip: Asset Selection & Trade Size Notional */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
        <Card className="border-slate-200 shadow-sm md:col-span-1">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-xs font-bold uppercase tracking-wider text-slate-500">
                1. Select Asset Pair
              </CardTitle>
              {PAIR_THRESHOLDS[selectedSymbol] && (
                <Badge
                  variant="outline"
                  className="border-purple-200 font-mono text-[10px] text-purple-700"
                >
                  Min Edge: {PAIR_THRESHOLDS[selectedSymbol].pct} (
                  {PAIR_THRESHOLDS[selectedSymbol].bps} bps)
                </Badge>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-2">
            {/* Shortcuts select a market; funding is verified by the live account backend. */}
            <div className="rounded-md border border-slate-200 bg-slate-50 p-1.5">
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-700">
                Pair shortcuts
              </span>
              <div className="flex flex-wrap gap-1">
                {[
                  { sym: "ETH/USDC", label: "#50 ETH/USDC" },
                  { sym: "SEI/USD", label: "#31 SEI/USD" },
                  { sym: "USDC/USDT", label: "#5 USDC/USDT" },
                  { sym: "ETH/USD", label: "#2 ETH/USD" },
                  { sym: "BTC/USDC", label: "#49 BTC/USDC" },
                ].map((p) => (
                  <Button
                    key={p.sym}
                    size="sm"
                    variant={selectedSymbol === p.sym ? "default" : "outline"}
                    onClick={() => handleSetSymbol(p.sym)}
                    className={`h-6 px-1.5 text-[10px] font-bold ${
                      selectedSymbol === p.sym
                        ? "bg-emerald-600 text-white hover:bg-emerald-700"
                        : "border-emerald-300 bg-white text-emerald-900 hover:bg-emerald-100"
                    }`}
                  >
                    {p.label}
                  </Button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5 pt-1">
              {POPULAR_PAIRS.map((sym) => (
                <Button
                  key={sym}
                  size="sm"
                  variant={selectedSymbol === sym ? "default" : "outline"}
                  onClick={() => handleSetSymbol(sym)}
                  className={`h-7 px-2 text-[11px] font-bold ${
                    selectedSymbol === sym
                      ? "bg-purple-600 text-white hover:bg-purple-700"
                      : "border-slate-200 text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  {sym}
                </Button>
              ))}
            </div>
            <div className="flex items-center gap-2 pt-1">
              <Input
                placeholder="Custom Pair (e.g. ADA/USDT)"
                value={selectedSymbol}
                onChange={(e) => handleSetSymbol(e.target.value.toUpperCase())}
                className="h-8 font-mono text-xs font-bold"
              />
            </div>
            {onBackToMatrix && (
              <Button
                variant="outline"
                size="sm"
                onClick={onBackToMatrix}
                className="mt-1 h-auto min-h-9 w-full whitespace-normal border-emerald-200 bg-emerald-50/70 py-1.5 text-center text-xs font-bold text-emerald-800 hover:bg-emerald-100"
              >
                <ArrowLeft className="mr-1.5 size-3.5 shrink-0 text-emerald-600" />← Browse Other
                Pairs in Pair Matrix
              </Button>
            )}
          </CardContent>
        </Card>

        <Card className="border-slate-200 shadow-sm">
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-bold uppercase tracking-wider text-slate-500">
              2. Trade Notional (Depth Walking Budget)
            </CardTitle>
          </CardHeader>
          <CardContent className="flex items-center gap-2">
            <Input
              type="number"
              aria-label="Trade notional in USD"
              value={notional}
              onChange={(e) =>
                setNotional(Math.max(0.000001, parseFloat(e.target.value) || 0.000001))
              }
              className="font-mono font-bold"
            />
            <span className="text-xs font-bold text-slate-500">{quoteAsset}</span>
          </CardContent>
        </Card>

        <Card className="border-slate-200 shadow-sm">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-xs font-bold uppercase tracking-wider text-slate-500">
                3. Kraken Live Account
              </CardTitle>
              {krakenAccount?.configured ? (
                <Badge className="border-emerald-200 bg-emerald-100 font-bold text-emerald-800">
                  <Coins className="mr-1 size-3" /> CONNECTED
                </Badge>
              ) : (
                <Badge
                  variant="outline"
                  className="border-amber-200 bg-amber-50 font-bold text-amber-800"
                >
                  <Key className="mr-1 size-3" /> NOT CONNECTED
                </Badge>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-2">
            {krakenAccount?.configured ? (
              <div className="space-y-1.5">
                <div className="flex items-baseline justify-between">
                  <span className="font-mono text-base font-black text-slate-900">
                    ${krakenAccount.totalUsdEst.toFixed(2)} USD
                  </span>
                  <span className="text-[11px] font-bold text-emerald-600">● Live balances</span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {krakenAccount.breakdown?.map((b) => (
                    <button
                      key={b.asset}
                      type="button"
                      onClick={() => {
                        if (b.asset === "SEI") {
                          handleSetSymbol("SEI/USD");
                          setNotional(10);
                        } else if (b.asset === "USDC") {
                          handleSetSymbol("ETH/USDC");
                          setNotional(Math.max(10, Math.floor(b.usdValue ?? 0)));
                        } else if (b.asset === "ETH") {
                          handleSetSymbol("ETH/USDC");
                          setNotional(Math.max(10, Math.floor(b.usdValue ?? 0)));
                        } else if (b.asset === "USD") {
                          handleSetSymbol("ETH/USD");
                        }
                      }}
                      title={`Click to wire ${b.asset} to active trading pair`}
                      className="cursor-pointer rounded border border-purple-200 bg-purple-50/80 px-1.5 py-0.5 font-mono text-[10px] font-bold text-purple-900 transition-colors hover:border-purple-400 hover:bg-purple-100"
                    >
                      {b.asset}: {b.free < 0.1 ? b.free.toFixed(4) : b.free.toFixed(2)} (
                      {b.usdValue == null ? "Unpriced" : `$${b.usdValue.toFixed(2)}`})
                    </button>
                  ))}
                </div>
                <p className="text-[10px] text-slate-500">
                  Click any asset badge to load its pair & trade budget
                </p>
              </div>
            ) : (
              <div>
                <div className="flex items-baseline justify-between">
                  <span className="text-xs font-bold text-slate-800">
                    {krakenAccount?.error ?? accountConnectionError ?? "Connect Kraken Account"}
                  </span>
                  <span className="text-[11px] text-slate-400">Account verification required</span>
                </div>
                <p className="text-[11px] text-slate-500">
                  Add{" "}
                  <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[10px]">
                    ARB_KRAKEN_API_KEY
                  </code>{" "}
                  and{" "}
                  <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[10px]">
                    ARB_KRAKEN_API_SECRET
                  </code>{" "}
                  to{" "}
                  <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[10px]">
                    crypto-arb/backend/.env
                  </code>{" "}
                  for live execution
                </p>
                {!ARB_PRIVATE_API && (
                  <p className="mt-1 text-[11px] text-slate-500">
                    <a href="/arbitrage/bot" className="font-medium text-purple-700 underline">
                      Sign in with your owner wallet
                    </a>{" "}
                    to connect this website to your private live desk.
                  </p>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Card 4: Verified live Alpaca account */}
        <Card className="border-slate-200 shadow-sm">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-xs font-bold uppercase tracking-wider text-slate-500">
                4. Alpaca Live Account
              </CardTitle>
              {alpacaAccount?.configured && alpacaAccount.endpointVerified ? (
                <Badge className="border-emerald-200 bg-emerald-100 font-bold text-emerald-800">
                  LIVE VERIFIED
                </Badge>
              ) : (
                <Badge
                  variant="outline"
                  className="border-slate-300 font-mono text-[10px] text-slate-500"
                >
                  NOT CONNECTED
                </Badge>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-2">
            {alpacaAccount?.configured && alpacaAccount.endpointVerified ? (
              <div className="space-y-1.5">
                <div className="flex items-baseline justify-between">
                  <span className="font-mono text-base font-black text-slate-900">
                    $
                    {alpacaAccount.totalUsdEst.toLocaleString(undefined, {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}{" "}
                    USD
                  </span>
                  <span className="text-[11px] font-bold text-emerald-600">● Account equity</span>
                </div>
                <div className="flex items-center justify-between text-xs text-slate-600">
                  <span>
                    Buying Power:{" "}
                    <strong className="font-mono text-slate-900">
                      ${alpacaAccount.buyingPower.toLocaleString()}
                    </strong>
                  </span>
                  <span>
                    Cash:{" "}
                    <strong className="font-mono text-slate-900">
                      ${alpacaAccount.cash.toLocaleString()}
                    </strong>
                  </span>
                </div>
                <p className="text-[10px] text-slate-600">
                  Available USD: ${(alpacaAccount.free.USD ?? 0).toLocaleString()} · Tier{" "}
                  {alpacaAccount.cryptoTier ?? "—"}
                </p>
                <p className="text-[10px] text-slate-600">
                  Maker {((alpacaAccount.makerFee ?? 0.0015) * 100).toFixed(3)}% · Taker{" "}
                  {((alpacaAccount.takerFee ?? 0.0025) * 100).toFixed(3)}%
                </p>
                <p className="text-[10px] text-slate-500">
                  {alpacaAccount.feeSource} · {accountsConnected ? "Updating live" : "Reconnecting"}
                </p>
                {alpacaAccount.breakdown && alpacaAccount.breakdown.length > 1 ? (
                  <div className="flex flex-wrap gap-1 pt-1">
                    {alpacaAccount.breakdown.map((b) => (
                      <span
                        key={b.asset}
                        className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-800"
                      >
                        {b.asset}: {b.free < 0.1 ? b.free.toFixed(4) : b.free.toFixed(2)} (
                        {b.usdValue == null ? "Unpriced" : `$${b.usdValue.toFixed(2)}`})
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="text-[10px] text-slate-500">No additional positions reported</p>
                )}
              </div>
            ) : (
              <div>
                <div className="flex items-baseline justify-between">
                  <span className="text-xs font-bold text-slate-800">
                    {alpacaAccount?.error ?? accountConnectionError ?? "Connect Alpaca API"}
                  </span>
                  <span className="text-[11px] text-slate-400">Live endpoint required</span>
                </div>
                <p className="text-[11px] text-slate-500">
                  Add{" "}
                  <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[10px]">
                    ARB_ALPACA_API_KEY
                  </code>{" "}
                  and{" "}
                  <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[10px]">
                    ARB_ALPACA_SECRET_KEY
                  </code>{" "}
                  to{" "}
                  <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[10px]">
                    crypto-arb/backend/.env
                  </code>{" "}
                  for live trading
                </p>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <KrakenTriangleJournal connected={accountsConnected} />
      {quoteAsset === "USD" && (
        <LiveVenueComparison
          symbol={selectedSymbol}
          notional={notional}
          onExecuted={refreshAccounts}
          accountConnection={{
            connected: accountsConnected,
            connectionError: accountConnectionError,
          }}
        />
      )}

      {/* Real-Time Live Order Books Grid */}
      <Card className="border-slate-200 shadow-sm">
        <CardHeader className="border-b border-slate-100 bg-slate-50/50 pb-3">
          <div className="flex items-center justify-between">
            <div className="space-y-1">
              <CardTitle className="text-base font-bold text-slate-900">
                Institutional Level-2 Live Order Books ({selectedSymbol})
              </CardTitle>
              <CardDescription className="text-xs">
                Real-time best bid, best ask, top size, book age, and exchange taker fee tier.
              </CardDescription>
            </div>
            <Badge variant="outline" className="font-mono text-xs">
              Tick Interval: 250ms
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 font-bold">Exchange</th>
                  <th className="px-4 py-2.5 font-bold">Status</th>
                  <th className="px-4 py-2.5 font-bold text-emerald-600">Best Bid</th>
                  <th className="px-4 py-2.5 font-bold text-emerald-600">Bid Size</th>
                  <th className="px-4 py-2.5 font-bold text-rose-600">Best Ask</th>
                  <th className="px-4 py-2.5 font-bold text-rose-600">Ask Size</th>
                  <th className="px-4 py-2.5 font-bold">Taker Fee</th>
                  <th className="px-4 py-2.5 font-bold">Book Age</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono">
                {filteredVenues.length === 0 ? (
                  <tr>
                    <td colSpan={8} role="status" className="px-4 py-8 text-center text-slate-500">
                      {isLive ? (
                        <>
                          No exchange is streaming {selectedSymbol}. Choose one of the listed pairs.
                        </>
                      ) : (
                        <>
                          <Loader2 className="mx-auto mb-2 size-5 animate-spin text-purple-600" />
                          Connecting to exchange WebSockets...
                        </>
                      )}
                    </td>
                  </tr>
                ) : (
                  filteredVenues.map((v: VenueState) => (
                    <tr key={`${v.exchange}-${v.symbol}`} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-bold capitalize text-slate-900">
                        {v.exchange}
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            v.status === "live"
                              ? "bg-emerald-100 text-emerald-700"
                              : "bg-amber-100 text-amber-700"
                          }`}
                        >
                          <span
                            className={`size-1.5 rounded-full ${
                              v.status === "live" ? "bg-emerald-600" : "bg-amber-600"
                            }`}
                          />
                          {v.status}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-bold text-emerald-700">
                        {v.bid !== null
                          ? `${v.bid.toLocaleString(undefined, { maximumFractionDigits: 10 })} ${quoteAsset}`
                          : "--"}
                      </td>
                      <td className="px-4 py-2.5 text-slate-600">
                        {v.bidSize !== null ? v.bidSize.toFixed(4) : "--"}
                      </td>
                      <td className="px-4 py-2.5 font-bold text-rose-700">
                        {v.ask !== null
                          ? `${v.ask.toLocaleString(undefined, { maximumFractionDigits: 10 })} ${quoteAsset}`
                          : "--"}
                      </td>
                      <td className="px-4 py-2.5 text-slate-600">
                        {v.askSize !== null ? v.askSize.toFixed(4) : "--"}
                      </td>
                      <td className="px-4 py-2.5 text-slate-600">
                        {v.takerFee !== null ? `${(v.takerFee * 100).toFixed(2)}%` : "--"}
                      </td>
                      <td className="px-4 py-2.5 text-slate-500">
                        {v.ageMs !== null ? `${v.ageMs}ms` : "--"}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <WorldExchangePrices symbol={selectedSymbol} venues={venues} />

      {BASE_COMPARABLE_PAIRS.includes(selectedSymbol) && (
        <BaseComparisonCard
          symbol={selectedSymbol}
          notional={notional}
          venues={venues}
          opportunities={opportunities}
          isLive={isLive}
          krakenConfigured={Boolean(krakenAccount?.configured)}
          onVerifyKraken={() => verifyKraken(refreshAccounts)}
        />
      )}
      {/* Pure CEX-to-CEX Spatial Arbitrage Spreads */}
      <Card className="border-slate-200 shadow-sm">
        <CardHeader className="border-b border-slate-100 bg-slate-50/50 pb-3">
          <div className="flex items-center justify-between">
            <div className="space-y-1">
              <CardTitle className="text-base font-bold text-slate-900">
                CEX-to-CEX Spatial Arbitrage Matrix ({notional.toLocaleString()} {quoteAsset}{" "}
                Notional)
              </CardTitle>
              <CardDescription className="text-xs">
                Real-time VWAP spread walked through book depth net of taker fees (
                {opportunities.length} pairs evaluated).
              </CardDescription>
            </div>
            <Badge variant="outline" className="font-mono text-xs">
              Fee-Adjusted VWAP
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 font-bold">Route</th>
                  <th className="px-4 py-2.5 font-bold">Buy Leg</th>
                  <th className="px-4 py-2.5 font-bold">Sell Leg</th>
                  <th className="px-4 py-2.5 font-bold">Base Qty</th>
                  <th className="px-4 py-2.5 font-bold">Gross Spread</th>
                  <th className="px-4 py-2.5 font-bold">Net BPS</th>
                  <th className="px-4 py-2.5 font-bold">Net Profit ({quoteAsset})</th>
                  <th className="px-4 py-2.5 font-bold">Max Age</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono">
                {opportunities.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-6 text-center text-slate-500">
                      Scanning order book depth for {selectedSymbol}...
                    </td>
                  </tr>
                ) : (
                  opportunities.slice(0, 8).map((opp, idx) => (
                    <tr
                      key={`${opp.buyExchange}-${opp.sellExchange}-${idx}`}
                      className="hover:bg-slate-50/70"
                    >
                      <td className="px-4 py-2.5 font-bold capitalize text-slate-900">
                        {opp.buyExchange} <ArrowRight className="inline size-3 text-slate-400" />{" "}
                        {opp.sellExchange}
                      </td>
                      <td className="px-4 py-2.5 text-slate-700">
                        {opp.buyVwap.toLocaleString(undefined, { maximumFractionDigits: 10 })}{" "}
                        {quoteAsset}
                      </td>
                      <td className="px-4 py-2.5 text-slate-700">
                        {opp.sellVwap.toLocaleString(undefined, { maximumFractionDigits: 10 })}{" "}
                        {quoteAsset}
                      </td>
                      <td className="px-4 py-2.5 text-slate-600">{opp.qtyBase.toFixed(4)}</td>
                      <td
                        className={`px-4 py-2.5 font-bold ${
                          opp.grossBps > 0 ? "text-emerald-600" : "text-slate-600"
                        }`}
                      >
                        {opp.grossBps > 0 ? `+${opp.grossBps.toFixed(2)}` : opp.grossBps.toFixed(2)}{" "}
                        bps
                      </td>
                      <td
                        className={`px-4 py-2.5 font-bold ${
                          opp.netBps > 0 ? "text-emerald-600" : "text-rose-600"
                        }`}
                      >
                        {opp.netBps > 0 ? `+${opp.netBps.toFixed(2)}` : opp.netBps.toFixed(2)} bps
                      </td>
                      <td
                        className={`px-4 py-2.5 font-bold ${
                          opp.netPnlQuote > 0 ? "text-emerald-600" : "text-slate-600"
                        }`}
                      >
                        {opp.netPnlQuote > 0
                          ? `+${opp.netPnlQuote.toFixed(8)}`
                          : `${opp.netPnlQuote.toFixed(8)}`}{" "}
                        {quoteAsset}
                      </td>
                      <td className="px-4 py-2.5 text-slate-500">{opp.maxAgeMs}ms</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
