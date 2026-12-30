import { useQuery } from "@tanstack/react-query";
import { z } from "zod";

import { MARKET_DATA_URL } from "@/config/market-data";

export const DataQualityStatusSchema = z.enum([
  "OK",
  "STALE_DATA",
  "INSUFFICIENT_DATA",
  "INVALID_DATA",
]);
export type DataQualityStatus = z.infer<typeof DataQualityStatusSchema>;

export const MarketRegimeSchema = z.enum([
  "bull_low_vol",
  "bull_high_vol",
  "bear_low_vol",
  "bear_high_vol",
  "sideways",
]);
export type MarketRegime = z.infer<typeof MarketRegimeSchema>;

export const DataQualityReportSchema = z.object({
  status: DataQualityStatusSchema,
  rawCount: z.number().int().nonnegative(),
  validCount: z.number().int().nonnegative(),
  invalidValueCount: z.number().int().nonnegative(),
  duplicateTimestampCount: z.number().int().nonnegative(),
  missingObservationCount: z.number().int().nonnegative(),
  samplingIntervalSec: z.number().nullable(),
  latestTimestampMs: z.number().nullable(),
  ageMs: z.number().nullable(),
  maxAgeMs: z.number().int().nonnegative(),
  minSamples: z.number().int().nonnegative(),
  warnings: z.array(z.string()),
});

export const HawkesMetricsSchema = z.object({
  eventCount: z.number().int().nonnegative(),
  mu: z.number(),
  alpha: z.number(),
  beta: z.number(),
  branchingRatio: z.number(),
  intensity: z.number(),
  excitationRatio: z.number(),
  jumpProbability: z.number(),
  regime: z.enum(["STABLE", "MOMENTUM", "EXPLOSIVE"]),
});

export const RegimeMetricsSchema = z.object({
  regime: MarketRegimeSchema,
  multiplier: z.number(),
  trend: z.number(),
  dailyVolatility: z.number(),
  isBull: z.boolean(),
  isHighVol: z.boolean(),
});

export const WavefunctionMetricsSchema = z.object({
  state: z.enum(["COLLAPSED", "COLLAPSING", "DECOHERENT", "SUPERPOSITION"]),
  collapsed: z.boolean(),
  volatilityRatio: z.number(),
  confidence: z.number(),
  isPersistent: z.boolean(),
  isClean: z.boolean(),
  isExpanding: z.boolean(),
});

export const AssetIntelligenceMetricsSchema = z.object({
  latestPrice: z.number(),
  hurst: z.number().nullable(),
  hurstLabel: z.enum(["trending", "random_walk", "mean_reverting", "insufficient"]),
  entropy: z.number().nullable(),
  hawkes: HawkesMetricsSchema,
  regime: RegimeMetricsSchema,
  wavefunction: WavefunctionMetricsSchema,
});

export const AssetIntelligenceSchema = z.object({
  asset: z.string(),
  assetClass: z.string(),
  status: DataQualityStatusSchema,
  timeframe: z.string(),
  analyzedAtMs: z.number(),
  quality: DataQualityReportSchema,
  advisoryOnly: z.boolean(),
  metrics: AssetIntelligenceMetricsSchema.nullable(),
  explanation: z.string(),
});
export type AssetIntelligence = z.infer<typeof AssetIntelligenceSchema>;

export const MarketIntelligenceOverviewSchema = z.object({
  version: z.literal(1),
  enabled: z.boolean(),
  advisoryOnly: z.literal(true),
  executionAuthority: z.literal(false),
  hours: z.number(),
  generatedAtMs: z.number(),
  assetsAnalyzed: z.number().int().nonnegative(),
  healthyCount: z.number().int().nonnegative(),
  assets: z.array(AssetIntelligenceSchema),
});
export type MarketIntelligenceOverview = z.infer<typeof MarketIntelligenceOverviewSchema>;

// Refresh every 60 seconds (independent of crypto's 5-second live price polling).
export const INTELLIGENCE_REFRESH_INTERVAL_MS = 60_000;
const INTELLIGENCE_STALE_TIME_MS = 50_000;

async function fetchIntelligenceJson<T>(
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
    throw new Error("Market intelligence analytics are temporarily unavailable.");
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = (body as { detail?: unknown } | null)?.detail;
    throw new Error(
      typeof detail === "string"
        ? detail
        : `Market intelligence unavailable (HTTP ${response.status})`
    );
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new Error("Market intelligence response was invalid.");
  }
  return parsed.data;
}

export function useMarketIntelligence(hours = 24, enabled = true) {
  return useQuery({
    queryKey: ["md-intelligence-overview", hours],
    queryFn: ({ signal }) =>
      fetchIntelligenceJson(
        `/api/market-data/intelligence?hours=${hours}`,
        MarketIntelligenceOverviewSchema,
        signal
      ),
    enabled,
    staleTime: INTELLIGENCE_STALE_TIME_MS,
    refetchInterval: enabled ? INTELLIGENCE_REFRESH_INTERVAL_MS : false,
    retry: false,
  });
}
