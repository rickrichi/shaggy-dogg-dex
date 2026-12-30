import { useEffect, useState } from "react";

import { Activity, AlertTriangle, Bot, CheckCircle2, Loader2, ShieldAlert } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useBotTelemetry } from "@/hooks/useAdminData";

import type { BotRiskConfigInput } from "@/lib/adminSchemas";

const DEFAULT_RISK: BotRiskConfigInput = {
  trading_mode: "paper",
  signal_aggregation_strategy: "weighted",
  min_signal_confidence: 0.7,
  max_position_size_pct: 0.3,
  max_daily_loss_pct: 0.1,
  max_total_exposure_pct: 0.8,
  weight_arbitrage: 0.3,
  weight_stock_ml: 0.3,
  weight_stock_rl: 0.4,
  weight_custom: 0.25,
};

function clampNumber(raw: string, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function severityStyle(severity: "info" | "warning" | "error" | "critical"): string {
  switch (severity) {
    case "critical":
      return "border-red-300 bg-red-100 text-red-900";
    case "error":
      return "border-red-200 bg-red-50 text-red-800";
    case "warning":
      return "border-amber-200 bg-amber-50 text-amber-900";
    default:
      return "border-blue-200 bg-blue-50 text-blue-800";
  }
}

export function BotTelemetryCard({ signedIn }: { signedIn: boolean }) {
  const { overview, saveRiskConfig, ackAlert } = useBotTelemetry(signedIn);
  const [risk, setRisk] = useState<BotRiskConfigInput>(DEFAULT_RISK);

  useEffect(() => {
    const cfg = overview.data?.risk_config;
    if (!cfg) return;
    setRisk({
      trading_mode: cfg.trading_mode,
      signal_aggregation_strategy: cfg.signal_aggregation_strategy,
      min_signal_confidence: cfg.min_signal_confidence,
      max_position_size_pct: cfg.max_position_size_pct,
      max_daily_loss_pct: cfg.max_daily_loss_pct,
      max_total_exposure_pct: cfg.max_total_exposure_pct,
      weight_arbitrage: cfg.weight_arbitrage,
      weight_stock_ml: cfg.weight_stock_ml,
      weight_stock_rl: cfg.weight_stock_rl,
      weight_custom: cfg.weight_custom,
    });
  }, [overview.data?.risk_config]);

  const bots = overview.data?.bots ?? [];
  const aggregates = overview.data?.aggregates ?? [];
  const alerts = overview.data?.alerts ?? [];

  return (
    <Card className="bg-white/80 backdrop-blur-sm lg:col-span-2">
      <CardHeader className="flex flex-wrap items-start justify-between gap-3 sm:flex-row">
        <div>
          <CardTitle className="flex items-center gap-2">
            <Bot className="size-5 text-purple-600" />
            Bot Telemetry, Signals &amp; Risk Limits
          </CardTitle>
          <p className="mt-1 text-xs text-gray-500">
            Stored in the Hono API SQLite database. Bots push heartbeats, signals, and alerts to{" "}
            <code className="rounded bg-gray-100 px-1 py-0.5 font-mono">
              /api/arb-scanner/bots/*
            </code>{" "}
            using{" "}
            <code className="rounded bg-gray-100 px-1 py-0.5 font-mono">
              ARB_SCANNER_INGEST_TOKEN
            </code>
            .
          </p>
        </div>
        <Badge
          variant="outline"
          className={
            risk.trading_mode === "live"
              ? "border-red-300 bg-red-50 text-red-800"
              : "border-emerald-200 bg-emerald-50 text-emerald-800"
          }
        >
          Mode: {risk.trading_mode.toUpperCase()}
        </Badge>
      </CardHeader>

      <CardContent className="space-y-6">
        {overview.isLoading && (
          <div className="flex items-center gap-2 text-sm text-gray-500">
            <Loader2 className="size-4 animate-spin" />
            Loading bot telemetry…
          </div>
        )}

        {overview.isError && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"
          >
            <AlertTriangle className="size-4 shrink-0" />
            <span>
              {overview.error instanceof Error
                ? overview.error.message
                : "Could not load bot telemetry."}
            </span>
          </div>
        )}

        {/* Active Bots + Signal Ensemble */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="space-y-2 rounded-lg border border-gray-200 bg-white/70 p-4">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-gray-900">
              <Activity className="size-4 text-purple-600" />
              Bot Heartbeats ({bots.length})
            </h3>
            {bots.length === 0 ? (
              <p className="text-xs text-gray-500">
                No bots have reported a heartbeat yet. POST to{" "}
                <code className="font-mono">/api/arb-scanner/bots/heartbeat</code> to register a
                bot.
              </p>
            ) : (
              <ul className="divide-y divide-gray-100 text-xs">
                {bots.map((bot) => (
                  <li key={bot.bot_id} className="flex items-center justify-between gap-2 py-2">
                    <div className="min-w-0">
                      <p className="truncate font-mono font-semibold text-gray-900">{bot.bot_id}</p>
                      <p className="text-gray-500">
                        {bot.bot_type} · {bot.signals_generated_today} signals · {bot.errors_today}{" "}
                        errors
                      </p>
                    </div>
                    <Badge
                      variant="outline"
                      className={
                        bot.healthy
                          ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                          : "border-amber-200 bg-amber-50 text-amber-900"
                      }
                    >
                      {bot.healthy ? "Healthy" : bot.status}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="space-y-2 rounded-lg border border-gray-200 bg-white/70 p-4">
            <h3 className="text-sm font-semibold text-gray-900">
              Signal Ensemble (5-min window · {aggregates.length})
            </h3>
            {aggregates.length === 0 ? (
              <p className="text-xs text-gray-500">
                No recent trading signals in the last 5 minutes.
              </p>
            ) : (
              <ul className="divide-y divide-gray-100 text-xs">
                {aggregates.map((agg) => (
                  <li key={agg.symbol} className="flex items-center justify-between gap-2 py-2">
                    <div>
                      <span className="font-mono font-semibold text-gray-900">{agg.symbol}</span>
                      <span className="ml-2 text-gray-500">
                        {agg.bots_contributing} {agg.bots_contributing === 1 ? "bot" : "bots"} ·{" "}
                        {Math.round(agg.confidence * 100)}% conf
                      </span>
                    </div>
                    <Badge
                      variant="outline"
                      className={
                        agg.action === "buy"
                          ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                          : agg.action === "sell"
                            ? "border-red-200 bg-red-50 text-red-800"
                            : "border-gray-200 bg-gray-50 text-gray-700"
                      }
                    >
                      {agg.action.toUpperCase()}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* Unacknowledged Alerts */}
        <div className="space-y-2 rounded-lg border border-gray-200 bg-white/70 p-4">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-gray-900">
            <ShieldAlert className="size-4 text-amber-600" />
            Active Alerts ({alerts.length})
          </h3>
          {alerts.length === 0 ? (
            <p className="flex items-center gap-1.5 text-xs text-gray-500">
              <CheckCircle2 className="size-3.5 text-emerald-600" />
              No unacknowledged alerts.
            </p>
          ) : (
            <ul className="divide-y divide-gray-100 text-xs">
              {alerts.map((alert) => (
                <li
                  key={alert.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline" className={severityStyle(alert.severity)}>
                        {alert.severity}
                      </Badge>
                      <span className="font-semibold text-gray-900">{alert.alert_type}</span>
                      {alert.bot_id && (
                        <span className="font-mono text-gray-500">({alert.bot_id})</span>
                      )}
                      {alert.symbol && (
                        <span className="font-mono text-purple-700">{alert.symbol}</span>
                      )}
                    </div>
                    <p className="mt-1 text-gray-700">{alert.message}</p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={ackAlert.isPending}
                    onClick={() => ackAlert.mutate(alert.id)}
                  >
                    Acknowledge
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Risk Limits & Strategy */}
        <div className="space-y-3 rounded-lg border border-gray-200 bg-white/70 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-gray-900">
              Risk Limits &amp; Ensemble Weights
            </h3>
            <Button
              type="button"
              size="sm"
              disabled={saveRiskConfig.isPending}
              onClick={() => saveRiskConfig.mutate(risk)}
            >
              {saveRiskConfig.isPending ? "Saving…" : "Save Risk Limits"}
            </Button>
          </div>
          {saveRiskConfig.isError && (
            <p role="alert" className="text-xs text-red-700">
              {saveRiskConfig.error instanceof Error
                ? saveRiskConfig.error.message
                : "Failed to save risk limits."}
            </p>
          )}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <div className="space-y-1">
              <Label htmlFor="bot-trading-mode" className="text-xs">
                Trading Mode
              </Label>
              <select
                id="bot-trading-mode"
                className="h-9 w-full rounded-md border border-gray-200 bg-white px-2 text-xs text-gray-900"
                value={risk.trading_mode}
                onChange={(e) =>
                  setRisk((prev) => ({
                    ...prev,
                    trading_mode: e.target.value === "live" ? "live" : "paper",
                  }))
                }
              >
                <option value="paper">Paper (Safe)</option>
                <option value="live">Live</option>
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="bot-strategy" className="text-xs">
                Strategy
              </Label>
              <select
                id="bot-strategy"
                className="h-9 w-full rounded-md border border-gray-200 bg-white px-2 text-xs text-gray-900"
                value={risk.signal_aggregation_strategy}
                onChange={(e) =>
                  setRisk((prev) => ({
                    ...prev,
                    signal_aggregation_strategy:
                      e.target.value === "voting" ? "voting" : "weighted",
                  }))
                }
              >
                <option value="weighted">Weighted</option>
                <option value="voting">Voting</option>
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="bot-min-conf" className="text-xs">
                Min Confidence
              </Label>
              <Input
                id="bot-min-conf"
                type="number"
                step="0.05"
                min="0.1"
                max="1"
                className="h-9 text-xs"
                value={risk.min_signal_confidence}
                onChange={(e) =>
                  setRisk((prev) => ({
                    ...prev,
                    min_signal_confidence: clampNumber(
                      e.target.value,
                      prev.min_signal_confidence,
                      0.1,
                      1
                    ),
                  }))
                }
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="bot-max-pos" className="text-xs">
                Max Position %
              </Label>
              <Input
                id="bot-max-pos"
                type="number"
                step="0.05"
                min="0.01"
                max="1"
                className="h-9 text-xs"
                value={risk.max_position_size_pct}
                onChange={(e) =>
                  setRisk((prev) => ({
                    ...prev,
                    max_position_size_pct: clampNumber(
                      e.target.value,
                      prev.max_position_size_pct,
                      0.01,
                      1
                    ),
                  }))
                }
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="bot-max-loss" className="text-xs">
                Max Daily Loss %
              </Label>
              <Input
                id="bot-max-loss"
                type="number"
                step="0.01"
                min="0.005"
                max="1"
                className="h-9 text-xs"
                value={risk.max_daily_loss_pct}
                onChange={(e) =>
                  setRisk((prev) => ({
                    ...prev,
                    max_daily_loss_pct: clampNumber(
                      e.target.value,
                      prev.max_daily_loss_pct,
                      0.005,
                      1
                    ),
                  }))
                }
              />
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
