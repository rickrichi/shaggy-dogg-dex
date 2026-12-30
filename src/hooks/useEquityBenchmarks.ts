import { useQuery } from "@tanstack/react-query";
import { z } from "zod";

import { MARKET_DATA_URL } from "@/config/market-data";

export const EquityFreshnessSchema = z.enum(["fresh", "delayed", "degraded", "unavailable"]);
export type EquityFreshness = z.infer<typeof EquityFreshnessSchema>;

export const EquityBarSchema = z.object({
  date: z.string(),
  open: z.number(),
  high: z.number(),
  low: z.number(),
  close: z.number(),
  adjustedClose: z.number().nullable(),
  volume: z.number().nullable(),
});
export type EquityBar = z.infer<typeof EquityBarSchema>;

export const EquityInstrumentSummarySchema = z.object({
  symbol: z.string(),
  name: z.string(),
  providerSymbol: z.string(),
  exchange: z.string(),
  currency: z.string(),
  source: z.string(),
  adjustmentBasis: z.string(),
  sessionDate: z.string().nullable(),
  close: z.number().nullable(),
  adjustedClose: z.number().nullable(),
  previousClose: z.number().nullable(),
  change: z.number().nullable(),
  changePercent: z.number().nullable(),
  volume: z.number().nullable(),
  lastSuccessfulFetchAt: z.string().nullable(),
  lastAttemptAt: z.string(),
  freshness: EquityFreshnessSchema,
  error: z.string().nullable(),
  barCount: z.number().int().nonnegative(),
});
export type EquityInstrumentSummary = z.infer<typeof EquityInstrumentSummarySchema>;

export const EquitySummarySchema = z.object({
  version: z.literal(1),
  enabled: z.boolean(),
  status: z.enum(["ok", "degraded", "unavailable"]),
  provider: z.string(),
  generatedAt: z.string(),
  lastAttemptAt: z.string(),
  lastSuccessfulFetchAt: z.string().nullable(),
  expectedSessionDate: z.string().nullable().optional(),
  watchlistCount: z.number().int().nonnegative(),
  availableCount: z.number().int().nonnegative(),
  instruments: z.array(EquityInstrumentSummarySchema),
});
export type EquitySummary = z.infer<typeof EquitySummarySchema>;

export const EquityHistorySchema = z.object({
  symbol: z.string(),
  name: z.string(),
  providerSymbol: z.string(),
  exchange: z.string(),
  currency: z.string(),
  source: z.string(),
  adjustmentBasis: z.string(),
  sessionDate: z.string().nullable(),
  lastSuccessfulFetchAt: z.string().nullable(),
  lastAttemptAt: z.string(),
  freshness: EquityFreshnessSchema,
  limit: z.number().int().positive(),
  bars: z.array(EquityBarSchema),
});
export type EquityHistory = z.infer<typeof EquityHistorySchema>;

// Refresh equity benchmarks every 5 minutes (independent of crypto's 5-second polling).
export const EQUITY_REFRESH_INTERVAL_MS = 5 * 60_000;
const EQUITY_STALE_TIME_MS = 4 * 60_000;

async function fetchEquityJson<T>(
  path: string,
  schema: z.ZodType<T>,
  signal?: AbortSignal
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${MARKET_DATA_URL}${path}`, {
      signal: signal ?? AbortSignal.timeout(15_000),
      credentials: "same-origin",
    });
  } catch (error: unknown) {
    if (signal?.aborted) throw error;
    throw new Error("Equity data is temporarily unavailable. Please try again shortly.");
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = (body as { detail?: unknown } | null)?.detail;
    throw new Error(
      typeof detail === "string" ? detail : `Equity feed unavailable (HTTP ${response.status})`
    );
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new Error("Equity benchmark snapshot response was invalid.");
  }
  return parsed.data;
}

export function useEquitySummary(enabled = true) {
  return useQuery({
    queryKey: ["md-equities-summary"],
    queryFn: ({ signal }) =>
      fetchEquityJson("/api/market-data/equities", EquitySummarySchema, signal),
    enabled,
    staleTime: EQUITY_STALE_TIME_MS,
    refetchInterval: enabled ? EQUITY_REFRESH_INTERVAL_MS : false,
    retry: false,
  });
}

export function useEquityHistory(symbol: string | null, limit = 90, enabled = true) {
  const clean = symbol?.trim().toUpperCase() ?? "";
  return useQuery({
    queryKey: ["md-equities-history", clean, limit],
    queryFn: ({ signal }) =>
      fetchEquityJson(
        `/api/market-data/equities/${encodeURIComponent(clean)}/history?limit=${limit}`,
        EquityHistorySchema,
        signal
      ),
    enabled: enabled && Boolean(clean),
    staleTime: EQUITY_STALE_TIME_MS,
    refetchInterval: enabled && Boolean(clean) ? EQUITY_REFRESH_INTERVAL_MS : false,
    retry: false,
  });
}
