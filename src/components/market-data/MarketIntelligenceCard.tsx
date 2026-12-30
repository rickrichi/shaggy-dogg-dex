import { useMemo, useState } from "react";

import { Activity, AlertTriangle, BrainCircuit, Loader2, ShieldCheck } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  type AssetIntelligence,
  type DataQualityStatus,
  type MarketRegime,
  useMarketIntelligence,
} from "@/hooks/useMarketIntelligence";

const REGIME_LABELS: Record<MarketRegime, { label: string; badge: string }> = {
  bull_low_vol: {
    label: "Bull · Low Vol",
    badge: "border-emerald-200 bg-emerald-50 text-emerald-800",
  },
  bull_high_vol: {
    label: "Bull · High Vol",
    badge: "border-teal-200 bg-teal-50 text-teal-800",
  },
  sideways: {
    label: "Sideways",
    badge: "border-slate-200 bg-slate-50 text-slate-700",
  },
  bear_low_vol: {
    label: "Bear · Low Vol",
    badge: "border-amber-200 bg-amber-50 text-amber-800",
  },
  bear_high_vol: {
    label: "Bear · High Vol",
    badge: "border-rose-200 bg-rose-50 text-rose-800",
  },
};

function qualityBadgeClass(status: DataQualityStatus): string {
  switch (status) {
    case "OK":
      return "border-emerald-200 bg-emerald-50 text-emerald-800";
    case "STALE_DATA":
      return "border-amber-200 bg-amber-50 text-amber-900";
    case "INVALID_DATA":
      return "border-rose-200 bg-rose-50 text-rose-800";
    default:
      return "border-slate-200 bg-slate-100 text-slate-700";
  }
}

function hurstDescription(label: string): string {
  switch (label) {
    case "trending":
      return "Persistent trend (H > 0.60)";
    case "mean_reverting":
      return "Mean-reverting (H < 0.45)";
    case "random_walk":
      return "Random walk (0.45 – 0.60)";
    default:
      return "Insufficient history";
  }
}

export function MarketIntelligenceCard({
  selectedAsset,
}: {
  selectedAsset?: string | undefined;
}) {
  const [hours, setHours] = useState<24 | 72>(24);
  const [manualAsset, setManualAsset] = useState<string | null>(null);
  const query = useMarketIntelligence(hours);

  const assets = query.data?.assets ?? [];
  const active: AssetIntelligence | undefined = useMemo(() => {
    if (assets.length === 0) return undefined;
    if (manualAsset) {
      const picked = assets.find((a) => a.asset === manualAsset);
      if (picked) return picked;
    }
    if (selectedAsset) {
      const synced = assets.find((a) => a.asset === selectedAsset.toUpperCase());
      if (synced) return synced;
    }
    return assets.find((a) => a.status === "OK") ?? assets[0];
  }, [assets, manualAsset, selectedAsset]);

  return (
    <Card id="market-intelligence" className="bg-white/80 backdrop-blur-sm">
      <CardHeader className="flex flex-col gap-3 space-y-0 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <CardTitle className="flex items-center gap-2 text-lg">
            <BrainCircuit className="size-5 text-purple-600" />
            Market Regime &amp; Microstructure Analytics
          </CardTitle>
          <p className="mt-1 text-xs text-slate-600">
            Read-only Hurst exponent, Shannon entropy, Hawkes jump clustering, and volatility-scaled
            regime classification. Advisory research only — no execution or signing authority.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className="border-purple-200 bg-purple-50 text-purple-800">
            <ShieldCheck className="mr-1 size-3" />
            Advisory Only
          </Badge>
          <div className="inline-flex rounded-md border border-slate-200 bg-white p-0.5 text-xs">
            {([24, 72] as const).map((h) => (
              <button
                key={h}
                type="button"
                onClick={() => setHours(h)}
                className={`rounded px-2 py-0.5 font-medium transition-colors ${
                  hours === h
                    ? "bg-purple-600 text-white"
                    : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                {h}h
              </button>
            ))}
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {query.isLoading && (
          <div className="flex items-center gap-2 text-sm text-slate-500">
            <Loader2 className="size-4 animate-spin" />
            Computing market regime &amp; microstructure metrics…
          </div>
        )}

        {query.isError && (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700"
          >
            <AlertTriangle className="size-4 shrink-0 text-amber-600" />
            <span>
              {query.error instanceof Error
                ? query.error.message
                : "Market intelligence analytics are currently unavailable."}{" "}
              Live crypto pricing and equity benchmarks continue operating independently.
            </span>
          </div>
        )}

        {!query.isLoading && !query.isError && assets.length === 0 && (
          <p className="text-xs text-slate-500">
            No historical series available yet for regime analysis.
          </p>
        )}

        {assets.length > 0 && active && (
          <>
            {/* Asset selector row */}
            <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Analyzed assets">
              {assets.map((item) => {
                const isSelected = item.asset === active.asset;
                const regimeInfo = item.metrics
                  ? REGIME_LABELS[item.metrics.regime.regime]
                  : null;
                return (
                  <button
                    key={item.asset}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => setManualAsset(item.asset)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                      isSelected
                        ? "border-purple-600 bg-purple-600 text-white"
                        : "border-slate-200 bg-white text-slate-700 hover:bg-purple-50"
                    }`}
                  >
                    <span className="font-mono">{item.asset}</span>
                    <span
                      className={`text-[10px] ${
                        isSelected
                          ? "text-purple-100"
                          : item.status === "OK"
                            ? "text-emerald-700"
                            : "text-amber-700"
                      }`}
                    >
                      {regimeInfo ? regimeInfo.label.split(" ")[0] : item.status}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Active asset header & data-quality metadata */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm font-semibold text-slate-900">
                  {active.asset}
                </span>
                <Badge variant="outline" className={qualityBadgeClass(active.status)}>
                  {active.status}
                </Badge>
                <span className="text-slate-600">{active.timeframe}</span>
                <span className="text-slate-500">
                  · {active.quality.validCount} valid samples
                </span>
              </div>
              <span className="text-[11px] text-slate-500">
                Updated {new Date(active.analyzedAtMs).toLocaleTimeString()} · 60s cache
              </span>
            </div>

            {/* Explicit safeguard banner when data quality is degraded */}
            {active.status !== "OK" || !active.metrics ? (
              <div
                role="status"
                className="space-y-1.5 rounded-lg border border-amber-200 bg-amber-50/80 p-3 text-xs text-amber-900"
              >
                <p className="font-semibold">
                  Analytics withheld ({active.status})
                </p>
                <p>{active.explanation}</p>
                <p className="text-[11px] text-amber-800">
                  Valid: {active.quality.validCount}/{active.quality.minSamples} min · Invalid:{" "}
                  {active.quality.invalidValueCount} · Duplicates:{" "}
                  {active.quality.duplicateTimestampCount} · Missing gaps:{" "}
                  {active.quality.missingObservationCount}
                </p>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {/* Regime */}
                  <div className="rounded-lg border border-slate-200 bg-white p-3">
                    <div className="text-[11px] font-medium text-slate-500">Market Regime</div>
                    <div className="mt-1.5">
                      <Badge
                        variant="outline"
                        className={REGIME_LABELS[active.metrics.regime.regime].badge}
                      >
                        {REGIME_LABELS[active.metrics.regime.regime].label}
                      </Badge>
                    </div>
                    <p className="mt-2 text-xs text-slate-600">
                      Trend:{" "}
                      <span className="font-mono font-medium">
                        {(active.metrics.regime.trend * 100).toFixed(2)}%
                      </span>{" "}
                      · Daily-eq vol:{" "}
                      <span className="font-mono font-medium">
                        {(active.metrics.regime.dailyVolatility * 100).toFixed(2)}%
                      </span>
                    </p>
                  </div>

                  {/* Hurst */}
                  <div className="rounded-lg border border-slate-200 bg-white p-3">
                    <div className="text-[11px] font-medium text-slate-500">
                      Hurst Exponent (R/S)
                    </div>
                    <div className="mt-1 font-mono text-xl font-bold text-slate-900">
                      {active.metrics.hurst !== null ? active.metrics.hurst.toFixed(3) : "—"}
                    </div>
                    <p className="mt-1 text-xs text-slate-600">
                      {hurstDescription(active.metrics.hurstLabel)}
                    </p>
                  </div>

                  {/* Shannon Entropy */}
                  <div className="rounded-lg border border-slate-200 bg-white p-3">
                    <div className="text-[11px] font-medium text-slate-500">
                      Shannon Entropy (Noise)
                    </div>
                    <div className="mt-1 font-mono text-xl font-bold text-slate-900">
                      {active.metrics.entropy !== null ? active.metrics.entropy.toFixed(3) : "—"}
                    </div>
                    <p className="mt-1 text-xs text-slate-600">
                      {active.metrics.entropy !== null && active.metrics.entropy < 0.4
                        ? "Low noise · structured returns"
                        : active.metrics.entropy !== null && active.metrics.entropy > 0.65
                          ? "High noise · dispersed returns"
                          : "Moderate return dispersion"}
                    </p>
                  </div>

                  {/* Hawkes Clustering */}
                  <div className="rounded-lg border border-slate-200 bg-white p-3">
                    <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
                      <span>Hawkes Clustering</span>
                      <Activity className="size-3.5 text-purple-600" />
                    </div>
                    <div className="mt-1 flex items-baseline gap-2">
                      <span className="font-mono text-lg font-bold text-slate-900">
                        {active.metrics.hawkes.regime}
                      </span>
                      <span className="font-mono text-xs text-slate-600">
                        {active.metrics.hawkes.excitationRatio.toFixed(2)}x
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-600">
                      {active.metrics.hawkes.eventCount} jumps · next-step jump prob{" "}
                      {(active.metrics.hawkes.jumpProbability * 100).toFixed(1)}%
                    </p>
                  </div>
                </div>

                {/* Explanation & wavefunction state */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-purple-100 bg-purple-50/50 px-3 py-2 text-xs text-slate-700">
                  <span>{active.explanation}</span>
                  <span className="font-mono text-[11px] text-purple-800">
                    State: {active.metrics.wavefunction.state} (vol ratio{" "}
                    {active.metrics.wavefunction.volatilityRatio.toFixed(2)}x)
                  </span>
                </div>
              </>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
