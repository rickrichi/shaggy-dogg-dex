import { useState } from "react";

import {
  Activity,
  AlertTriangle,
  Calculator,
  CheckCircle2,
  Loader2,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useRiskMonitor } from "@/hooks/useAdminData";

import type {
  CircuitBreakerState,
  CircuitBreakerType,
  RiskDataQuality,
  ShadowSizingEvaluateInput,
} from "@/lib/adminSchemas";

const BREAKER_LABELS: Record<CircuitBreakerType, string> = {
  win_rate: "Landing / Win Rate",
  drawdown: "Peak-to-Trough Drawdown",
  gas_cost: "Gas-to-Profit Ratio",
  consecutive_failures: "Consecutive Failures",
  volatility_spike: "Volatility Spike",
  execution_failures: "15m Failure Burst",
  anomalous_slippage: "Anomalous Slippage",
};

function breakerBadgeClass(state: CircuitBreakerState): string {
  switch (state) {
    case "open":
      return "border-rose-300 bg-rose-50 text-rose-800";
    case "half_open":
      return "border-amber-300 bg-amber-50 text-amber-900";
    default:
      return "border-emerald-200 bg-emerald-50 text-emerald-800";
  }
}

function qualityBadgeClass(quality: RiskDataQuality): string {
  switch (quality) {
    case "OK":
      return "border-emerald-200 bg-emerald-50 text-emerald-800";
    case "STALE_DATA":
      return "border-amber-200 bg-amber-50 text-amber-900";
    default:
      return "border-slate-200 bg-slate-100 text-slate-700";
  }
}

function fmtPct(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${(v * 100).toFixed(1)}%`;
}

export function RiskSafeguardsCard({ signedIn }: { signedIn: boolean }) {
  const { monitor, resetBreaker, evaluateSizing } = useRiskMonitor(signedIn);
  const [simInput, setSimInput] = useState<ShadowSizingEvaluateInput>({
    edge: 0.02,
    variance: 0.04,
    sampleCount: 30,
    kellyFraction: 0.25,
    maxDrawdownPct: 0.15,
    regime: "sideways",
  });

  const data = monitor.data;
  const activeKelly = evaluateSizing.data ?? data?.advisoryKelly ?? null;

  return (
    <Card className="bg-white/80 backdrop-blur-sm lg:col-span-2">
      <CardHeader className="flex flex-wrap items-start justify-between gap-3 sm:flex-row">
        <div>
          <CardTitle className="flex items-center gap-2">
            <ShieldAlert className="size-5 text-purple-600" />
            MEV Risk Safeguards &amp; Shadow Kelly Monitor
          </CardTitle>
          <p className="mt-1 text-xs text-gray-500">
            Strictly advisory shadow-mode monitoring. Has zero signing, private-key, transaction, or{" "}
            <code className="rounded bg-gray-100 px-1 py-0.5 font-mono">mev-authority</code>{" "}
            configuration authority. Live execution remains governed by{" "}
            <code className="rounded bg-gray-100 px-1 py-0.5 font-mono">mev-authority</code> hard
            limits and on-chain guards.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className="border-purple-200 bg-purple-50 text-purple-800">
            <ShieldCheck className="mr-1 size-3" />
            Shadow Mode · Advisory Only
          </Badge>
          {data && (
            <Badge variant="outline" className={qualityBadgeClass(data.dataQuality)}>
              Data: {data.dataQuality}
            </Badge>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-6">
        {monitor.isLoading && (
          <div className="flex items-center gap-2 text-sm text-gray-500">
            <Loader2 className="size-4 animate-spin" />
            Loading shadow risk monitor…
          </div>
        )}

        {monitor.isError && (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"
          >
            <AlertTriangle className="size-4 shrink-0" />
            <span>
              {monitor.error instanceof Error
                ? monitor.error.message
                : "Shadow risk monitor endpoint unavailable."}{" "}
              Existing DEX admin controls and live mev-authority guards are unaffected.
            </span>
          </div>
        )}

        {data && (
          <>
            {/* Observability Summary Grid: all 6 operational risk metrics */}
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
              <div className="rounded-lg border border-gray-200 bg-white/80 p-3">
                <div className="text-[11px] font-medium text-gray-500">Circuit Breakers</div>
                <div className="mt-1 font-mono text-base font-bold text-gray-900">
                  {data.openBreakerCount > 0
                    ? `${data.openBreakerCount} OPEN`
                    : data.halfOpenBreakerCount > 0
                      ? `${data.halfOpenBreakerCount} HALF-OPEN`
                      : "ALL CLOSED"}
                </div>
                <div className="text-[11px] text-gray-500">7 shadow guards</div>
              </div>

              <div className="rounded-lg border border-gray-200 bg-white/80 p-3">
                <div className="text-[11px] font-medium text-gray-500">Landing Rate</div>
                <div className="mt-1 font-mono text-base font-bold text-gray-900">
                  {fmtPct(data.metrics.landingRate)}
                </div>
                <div className="text-[11px] text-gray-500">
                  {data.metrics.landedCount}/{data.metrics.attemptedCount} landed
                </div>
              </div>

              <div className="rounded-lg border border-gray-200 bg-white/80 p-3">
                <div className="text-[11px] font-medium text-gray-500">15m Failure Burst</div>
                <div className="mt-1 font-mono text-base font-bold text-gray-900">
                  {fmtPct(data.metrics.failureBurstRate)}
                </div>
                <div className="text-[11px] text-gray-500">
                  {data.metrics.failureBurstCount} failed · streak {data.metrics.consecutiveFailures}
                </div>
              </div>

              <div className="rounded-lg border border-gray-200 bg-white/80 p-3">
                <div className="text-[11px] font-medium text-gray-500">Gas-to-Profit</div>
                <div className="mt-1 font-mono text-base font-bold text-gray-900">
                  {fmtPct(data.metrics.gasToProfitRatio)}
                </div>
                <div className="text-[11px] text-gray-500">
                  ${data.metrics.totalGasUsd.toFixed(2)} gas / ${data.metrics.totalProfitUsd.toFixed(2)}
                </div>
              </div>

              <div className="rounded-lg border border-gray-200 bg-white/80 p-3">
                <div className="text-[11px] font-medium text-gray-500">Drawdown</div>
                <div className="mt-1 font-mono text-base font-bold text-gray-900">
                  {fmtPct(data.metrics.drawdownPct)}
                </div>
                <div className="text-[11px] text-gray-500">
                  Peak ${data.metrics.peakBalanceUsd.toFixed(2)}
                </div>
              </div>

              <div className="rounded-lg border border-gray-200 bg-white/80 p-3">
                <div className="text-[11px] font-medium text-gray-500">Slippage Deviation</div>
                <div className="mt-1 font-mono text-base font-bold text-gray-900">
                  {data.metrics.meanSlippageDeviationBps != null
                    ? `${data.metrics.meanSlippageDeviationBps.toFixed(1)} bps`
                    : "—"}
                </div>
                <div className="text-[11px] text-gray-500">
                  Max{" "}
                  {data.metrics.maxSlippageDeviationBps != null
                    ? `${data.metrics.maxSlippageDeviationBps.toFixed(1)} bps`
                    : "—"}
                </div>
              </div>
            </div>

            {/* Circuit Breaker Table */}
            <div className="space-y-2 rounded-lg border border-gray-200 bg-white/70 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-sm font-semibold text-gray-900">
                  <Activity className="size-4 text-purple-600" />
                  Shadow Circuit Breakers ({data.breakers.length})
                </h3>
                <span className="text-[11px] text-gray-500">
                  Evaluated {new Date(data.timestamp).toLocaleTimeString()}
                </span>
              </div>
              <p className="text-xs text-gray-600">{data.explanation}</p>

              <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                {data.breakers.map((b) => (
                  <div
                    key={b.breaker_type}
                    className="flex items-start justify-between gap-2 rounded-md border border-gray-100 bg-white p-2.5 text-xs"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-gray-900">
                          {BREAKER_LABELS[b.breaker_type]}
                        </span>
                        <Badge variant="outline" className={breakerBadgeClass(b.state)}>
                          {b.state.toUpperCase()}
                        </Badge>
                      </div>
                      <p className="text-[11px] text-gray-600">
                        {b.trigger_reason ?? "Within configured monitoring threshold"}
                      </p>
                      {b.triggered_at && (
                        <p className="font-mono text-[10px] text-gray-400">
                          Triggered {new Date(b.triggered_at).toLocaleString()}
                        </p>
                      )}
                    </div>
                    {b.state !== "closed" && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 shrink-0 px-2 text-[11px]"
                        disabled={resetBreaker.isPending}
                        onClick={() =>
                          resetBreaker.mutate({
                            breakerType: b.breaker_type,
                            targetState: b.state === "open" ? "half_open" : "closed",
                          })
                        }
                      >
                        <RotateCcw className="mr-1 size-3" />
                        {b.state === "open" ? "Half-Open" : "Close"}
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* Advisory Fractional Kelly Sizing (Shadow-Only) */}
            <div className="space-y-3 rounded-lg border border-purple-200 bg-purple-50/40 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-sm font-semibold text-gray-900">
                  <Calculator className="size-4 text-purple-600" />
                  Advisory Fractional Kelly Sizing (Shadow Only)
                </h3>
                {activeKelly && (
                  <div className="flex items-center gap-2">
                    <Badge variant="outline" className={qualityBadgeClass(activeKelly.dataQuality)}>
                      {activeKelly.dataQuality}
                    </Badge>
                    <span className="font-mono text-[11px] text-gray-500">
                      {new Date(activeKelly.timestamp).toLocaleTimeString()}
                    </span>
                  </div>
                )}
              </div>

              {activeKelly && (
                <div className="rounded-md border border-purple-100 bg-white p-3 text-xs">
                  <div className="flex flex-wrap items-baseline gap-4">
                    <div>
                      <span className="text-gray-500">Advisory Allocation: </span>
                      <span className="font-mono text-lg font-bold text-purple-900">
                        {(activeKelly.recommendedFraction * 100).toFixed(2)}%
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-gray-600">
                      Raw Kelly: {(activeKelly.rawFractionalKelly * 100).toFixed(2)}% · DD-Adjusted:{" "}
                      {(activeKelly.drawdownAdjustedKelly * 100).toFixed(2)}% · Hard Cap:{" "}
                      {(activeKelly.hardCapFraction * 100).toFixed(1)}%
                    </div>
                  </div>
                  <p className="mt-1.5 text-gray-700">{activeKelly.explanation}</p>
                </div>
              )}

              {/* What-If Shadow Evaluator */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                <div className="space-y-1">
                  <Label htmlFor="kelly-edge" className="text-[11px]">
                    Edge (μ)
                  </Label>
                  <Input
                    id="kelly-edge"
                    type="number"
                    step="0.005"
                    value={simInput.edge}
                    onChange={(e) =>
                      setSimInput((s) => ({ ...s, edge: Number(e.target.value) || 0 }))
                    }
                    className="h-8 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="kelly-var" className="text-[11px]">
                    Variance (σ²)
                  </Label>
                  <Input
                    id="kelly-var"
                    type="number"
                    step="0.01"
                    min={0}
                    value={simInput.variance}
                    onChange={(e) =>
                      setSimInput((s) => ({ ...s, variance: Math.max(0, Number(e.target.value) || 0) }))
                    }
                    className="h-8 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="kelly-frac" className="text-[11px]">
                    Kelly Fraction
                  </Label>
                  <Input
                    id="kelly-frac"
                    type="number"
                    step="0.05"
                    min={0.05}
                    max={1}
                    value={simInput.kellyFraction}
                    onChange={(e) =>
                      setSimInput((s) => ({
                        ...s,
                        kellyFraction: Math.min(1, Math.max(0.01, Number(e.target.value) || 0.25)),
                      }))
                    }
                    className="h-8 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="kelly-regime" className="text-[11px]">
                    Regime
                  </Label>
                  <select
                    id="kelly-regime"
                    value={simInput.regime}
                    onChange={(e) =>
                      setSimInput((s) => ({
                        ...s,
                        regime: e.target.value as ShadowSizingEvaluateInput["regime"],
                      }))
                    }
                    className="h-8 w-full rounded-md border border-gray-200 bg-white px-2 text-xs"
                  >
                    <option value="bull_low_vol">Bull · Low Vol (1.2x)</option>
                    <option value="bull_high_vol">Bull · High Vol (1.0x)</option>
                    <option value="sideways">Sideways (0.8x)</option>
                    <option value="bear_low_vol">Bear · Low Vol (0.6x)</option>
                    <option value="bear_high_vol">Bear · High Vol (0.3x)</option>
                  </select>
                </div>
                <div className="flex items-end">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 w-full text-xs"
                    disabled={evaluateSizing.isPending}
                    onClick={() => evaluateSizing.mutate(simInput)}
                  >
                    {evaluateSizing.isPending ? (
                      <Loader2 className="mr-1 size-3 animate-spin" />
                    ) : (
                      <CheckCircle2 className="mr-1 size-3" />
                    )}
                    Simulate Shadow
                  </Button>
                </div>
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
