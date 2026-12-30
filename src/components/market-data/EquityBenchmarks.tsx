import { useState } from "react";

import { AlertTriangle, BarChart3, Loader2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  type EquityBar,
  type EquityFreshness,
  useEquityHistory,
  useEquitySummary,
} from "@/hooks/useEquityBenchmarks";

const HISTORY_SESSIONS = 90;

function adjustmentLabel(basis: string): string {
  switch (basis) {
    case "split_and_dividend_adjusted":
      return "Adjusted for splits and dividends";
    case "split_adjusted":
      return "Adjusted for splits";
    case "provider_adjusted":
      return "Adjusted by data provider";
    case "unadjusted":
      return "Unadjusted closing prices";
    default:
      return "Adjustment details unavailable";
  }
}

function formatPrice(value: number | null, currency = "USD"): string {
  if (value === null) return "—";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function formatPct(value: number | null): string {
  if (value === null) return "—";
  return `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
}

function pctTone(value: number | null): string {
  if (value === null) return "text-slate-400";
  if (value > 0) return "text-emerald-700";
  if (value < 0) return "text-rose-700";
  return "text-slate-600";
}

function freshnessBadge(freshness: EquityFreshness): { label: string; className: string } {
  switch (freshness) {
    case "fresh":
      return {
        label: "Current session",
        className: "border-emerald-200 bg-emerald-50 text-emerald-800",
      };
    case "delayed":
      return {
        label: "Delayed",
        className: "border-amber-200 bg-amber-50 text-amber-900",
      };
    case "degraded":
      return {
        label: "Retained prior close",
        className: "border-amber-200 bg-amber-50 text-amber-900",
      };
    default:
      return {
        label: "Unavailable",
        className: "border-slate-200 bg-slate-100 text-slate-600",
      };
  }
}

function DailyCloseChart({ bars, currency }: { bars: EquityBar[]; currency: string }) {
  if (bars.length < 2) {
    return (
      <p className="py-8 text-center text-xs text-slate-500">
        Not enough daily sessions to plot a history chart.
      </p>
    );
  }
  const width = 520;
  const height = 140;
  const pad = 8;
  const closes = bars.map((bar) => bar.close);
  const min = Math.min(...closes);
  const max = Math.max(...closes);
  const span = max - min || 1;
  const stepX = (width - pad * 2) / (bars.length - 1);
  const points = bars
    .map((bar, index) => {
      const x = pad + index * stepX;
      const y = height - pad - ((bar.close - min) / span) * (height - pad * 2);
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");
  const first = bars[0]!;
  const last = bars[bars.length - 1]!;
  const up = last.close >= first.close;

  return (
    <div className="space-y-2">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-36 w-full overflow-visible rounded-lg bg-slate-50/80"
        role="img"
        aria-label={`Daily close history from ${first.date} to ${last.date}`}
      >
        <polyline
          fill="none"
          stroke={up ? "#059669" : "#e11d48"}
          strokeWidth="2"
          strokeLinejoin="round"
          points={points}
        />
      </svg>
      <div className="flex flex-wrap justify-between gap-2 text-[11px] text-slate-500">
        <span>
          Range: {formatPrice(min, currency)} – {formatPrice(max, currency)}
        </span>
        <span>
          {first.date} → {last.date} ({bars.length} sessions)
        </span>
      </div>
    </div>
  );
}

export function EquityBenchmarks() {
  const summary = useEquitySummary(true);
  const [selectedSymbol, setSelectedSymbol] = useState<string>("SPY");

  const instruments = summary.data?.instruments ?? [];
  const active =
    instruments.find((inst) => inst.symbol === selectedSymbol) ?? instruments[0] ?? null;
  const history = useEquityHistory(
    active?.symbol ?? null,
    HISTORY_SESSIONS,
    Boolean(summary.data && active && active.barCount > 0)
  );

  return (
    <Card id="equity-benchmarks" className="scroll-mt-40 bg-white/80 backdrop-blur-sm">
      <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <CardTitle className="flex items-center gap-2">
            <BarChart3 className="size-5 text-purple-600" />
            Macro &amp; Equity Benchmarks
          </CardTitle>
          <p className="mt-1 text-xs text-slate-600">
            Daily stock and ETF closes, checked every 5 minutes independently of live crypto.
            Informational benchmarks; these equities are not flash-borrowable EVM assets.
          </p>
        </div>
        {summary.data && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Badge variant="outline" className="border-purple-200 text-purple-800">
              Source: {summary.data.provider}
            </Badge>
            <Badge variant="secondary">
              {summary.data.availableCount}/{summary.data.watchlistCount} available
            </Badge>
          </div>
        )}
      </CardHeader>

      <CardContent className="space-y-5">
        {summary.isLoading && (
          <div className="flex items-center gap-2 py-6 text-sm text-slate-500" role="status">
            <Loader2 className="size-4 animate-spin" />
            Loading equity benchmarks…
          </div>
        )}

        {summary.isError && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"
          >
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            <div>
              <p className="font-medium">
                {summary.data
                  ? "Equity refresh unavailable. Showing the last available snapshot."
                  : "Equity benchmarks are currently unavailable."}
              </p>
              <p className="mt-0.5 text-amber-800">
                {summary.error instanceof Error
                  ? summary.error.message
                  : "Could not reach the equity snapshot endpoint."}{" "}
                Crypto pricing loads independently.
              </p>
            </div>
          </div>
        )}

        {summary.data && instruments.length === 0 && (
          <p
            role="status"
            className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600"
          >
            No equity benchmarks are available yet. Prices will appear when the next daily snapshot
            is available.
          </p>
        )}

        {summary.data && instruments.length > 0 && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="py-2 pr-3">Instrument</th>
                    <th className="py-2 pr-3 text-right">Daily close</th>
                    <th className="py-2 pr-3 text-right">Vs. prev session</th>
                    <th className="py-2 text-right">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {instruments.map((inst) => {
                    const badge = freshnessBadge(inst.freshness);
                    const isSelected = active?.symbol === inst.symbol;
                    return (
                      <tr
                        key={inst.symbol}
                        className={`border-t border-slate-100 transition-colors hover:bg-purple-50/70 ${
                          isSelected ? "bg-purple-50/60" : ""
                        }`}
                      >
                        <td className="py-2.5 pr-3">
                          <button
                            type="button"
                            onClick={() => setSelectedSymbol(inst.symbol)}
                            aria-pressed={isSelected}
                            className="rounded text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-purple-600"
                          >
                            <span className="block font-semibold text-slate-950">
                              {inst.symbol}
                            </span>
                            <span className="block text-[11px] text-slate-500">
                              {inst.name} · {inst.exchange}
                            </span>
                          </button>
                        </td>
                        <td className="py-2.5 pr-3 text-right font-mono">
                          <div>{formatPrice(inst.close, inst.currency)}</div>
                          <div className="text-[10px] text-slate-500">
                            {inst.sessionDate ? `Data as of ${inst.sessionDate}` : "No session"}
                          </div>
                        </td>
                        <td
                          className={`py-2.5 pr-3 text-right font-mono ${pctTone(inst.changePercent)}`}
                        >
                          {formatPct(inst.changePercent)}
                        </td>
                        <td className="py-2.5 text-right">
                          <Badge variant="outline" className={`text-[10px] ${badge.className}`}>
                            {badge.label}
                          </Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {active && (
              <div className="space-y-3 rounded-lg border border-slate-200 bg-white/70 p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h3 className="font-semibold text-slate-950">
                      {active.symbol} · {active.name}
                    </h3>
                    <p className="text-xs text-slate-500">
                      {active.exchange} · {active.currency} ·{" "}
                      {adjustmentLabel(active.adjustmentBasis)}
                    </p>
                  </div>
                  <div className="text-right font-mono">
                    <div className="text-base font-bold text-slate-950">
                      {formatPrice(active.close, active.currency)}
                    </div>
                    <div className={`text-xs ${pctTone(active.changePercent)}`}>
                      {formatPct(active.changePercent)} vs. previous trading session
                    </div>
                  </div>
                </div>

                {active.adjustedClose !== null && active.adjustedClose !== active.close && (
                  <p className="text-[11px] text-slate-600">
                    Adjusted close: {formatPrice(active.adjustedClose, active.currency)} (distinct
                    from raw daily close).
                  </p>
                )}

                {history.isLoading && (
                  <div className="flex items-center gap-2 py-8 text-xs text-slate-500">
                    <Loader2 className="size-3.5 animate-spin" />
                    Loading {HISTORY_SESSIONS}-session history…
                  </div>
                )}

                {history.isError && (
                  <p role="alert" className="text-xs text-amber-800">
                    {history.error instanceof Error
                      ? history.error.message
                      : "History unavailable."}
                  </p>
                )}

                {history.data && (
                  <DailyCloseChart bars={history.data.bars} currency={history.data.currency} />
                )}

                <p className="text-[11px] text-slate-500">
                  {active.sessionDate ? `Data as of ${active.sessionDate}` : "No session available"}
                  {active.lastSuccessfulFetchAt
                    ? ` · Last fetched ${new Date(active.lastSuccessfulFetchAt).toLocaleString()}`
                    : ""}
                </p>
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
