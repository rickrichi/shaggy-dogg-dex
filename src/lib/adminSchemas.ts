// src/lib/adminSchemas.ts
import { z } from "zod";

/**
 * Admin data schemas (rows served by the API server's local SQLite store)
 */

// Modern Zod v4 date coercion helper
const dateSchema = z.coerce.date();

// ============================================================================
// User Profiles
// ============================================================================

export const ProfileSchema = z.object({
  id: z.string().uuid(),
  username: z.string().min(3).max(30).nullable().optional(),
  full_name: z.string().nullable().optional(),
  avatar_url: z.string().url().nullable().optional(),
  website: z.string().url().nullable().optional(),
  bio: z.string().nullable().optional(),
  role: z.enum(["admin", "user"]).nullable().optional(),
  created_at: dateSchema.optional(),
  updated_at: dateSchema.optional(),
});
export type Profile = z.infer<typeof ProfileSchema>;

export const ProfileInputSchema = ProfileSchema.pick({
  username: true,
  full_name: true,
  avatar_url: true,
  website: true,
  bio: true,
});
export type ProfileInput = z.infer<typeof ProfileInputSchema>;

// ============================================================================
// DEX Settings (table: dex_settings)
// ============================================================================

export const DexSettingsSchema = z.object({
  id: z.string(), // Primary key (typically 'default')
  default_slippage_bps: z.number().int().min(0).max(10_000),
  max_gas_price_gwei: z.number().int().min(1).max(10_000),
  auto_refresh: z.boolean(),
  updated_at: dateSchema,
});
export type DexSettings = z.infer<typeof DexSettingsSchema>;

export const DexSettingsInputSchema = DexSettingsSchema.pick({
  default_slippage_bps: true,
  max_gas_price_gwei: true,
  auto_refresh: true,
});
export type DexSettingsInput = z.infer<typeof DexSettingsInputSchema>;

// ============================================================================
// Admin Chains (table: admin_chains)
// ============================================================================

export const AdminChainSchema = z.object({
  chain: z.string(), // Primary key
  enabled: z.boolean(),
  updated_at: dateSchema.optional(),
});
export type AdminChain = z.infer<typeof AdminChainSchema>;

export const AdminChainInputSchema = AdminChainSchema.pick({
  chain: true,
  enabled: true,
});
export type AdminChainInput = z.infer<typeof AdminChainInputSchema>;

// ============================================================================
// Featured Tokens (table: admin_featured_tokens)
// ============================================================================

export const FeaturedTokenSchema = z.object({
  id: z.string().uuid().optional(), // Auto-generated
  chain: z.string().min(1),
  address: z.string().regex(/^0x[a-fA-F0-9]{40}$/, "Invalid EVM address"),
  symbol: z.string().min(1).nullable().optional(),
  name: z.string().min(1).nullable().optional(),
  created_at: dateSchema.optional(),
});
export type FeaturedToken = z.infer<typeof FeaturedTokenSchema>;

export const FeaturedTokenInputSchema = FeaturedTokenSchema.pick({
  chain: true,
  address: true,
  symbol: true,
  name: true,
});
export type FeaturedTokenInput = z.infer<typeof FeaturedTokenInputSchema>;

// ============================================================================
// Token Lists (table: admin_token_lists)
// ============================================================================

export const TokenListSchema = z.object({
  id: z.string().uuid().optional(), // Auto-generated
  url: z.string().url(),
  name: z.string().min(1),
  enabled: z.boolean().optional(),
  created_at: dateSchema.optional(),
});
export type TokenList = z.infer<typeof TokenListSchema>;

export const TokenListInputSchema = TokenListSchema.pick({
  url: true,
  name: true,
  enabled: true,
});
export type TokenListInput = z.infer<typeof TokenListInputSchema>;

// ============================================================================
// Helper Types
// ============================================================================

/** Wallet-signed admin session (server/src/routes/admin.ts). */
export const AdminSessionSchema = z.object({
  address: z.string().regex(/^0x[a-f0-9]{40}$/),
  expiresAt: z.number().nullable(),
});
export type AdminSession = z.infer<typeof AdminSessionSchema>;

// ============================================================================
// Bot Telemetry & Signal Ensemble (server/src/routes/bots.ts)
// ============================================================================

export const BotStatusSchema = z.object({
  bot_id: z.string(),
  bot_type: z.enum(["arbitrage", "stock_ml", "stock_rl", "custom"]),
  status: z.enum(["running", "stopped", "error"]),
  last_signal_at: z.string().nullable(),
  last_heartbeat_at: z.string(),
  signals_generated_today: z.number().int().nonnegative(),
  errors_today: z.number().int().nonnegative(),
  healthy: z.boolean(),
});
export type BotStatus = z.infer<typeof BotStatusSchema>;

export const BotSignalSchema = z.object({
  id: z.string(),
  timestamp: z.string(),
  bot_id: z.string(),
  bot_type: z.enum(["arbitrage", "stock_ml", "stock_rl", "custom"]),
  symbol: z.string(),
  action: z.enum(["buy", "sell", "hold"]),
  confidence: z.number().min(0).max(1),
  signal_weight: z.number().min(0).max(1),
  price: z.number().nullable(),
  size: z.number().nullable(),
});
export type BotSignal = z.infer<typeof BotSignalSchema>;

export const AggregatedSignalSchema = z.object({
  symbol: z.string(),
  action: z.enum(["buy", "sell", "hold"]),
  confidence: z.number().min(0).max(1),
  strategy: z.enum(["weighted", "voting"]),
  signal_count: z.number().int().nonnegative(),
  bots_contributing: z.number().int().nonnegative(),
  window_seconds: z.number().int().positive(),
  reason: z.string().optional(),
});
export type AggregatedSignal = z.infer<typeof AggregatedSignalSchema>;

export const BotAlertSchema = z.object({
  id: z.string(),
  timestamp: z.string(),
  severity: z.enum(["info", "warning", "error", "critical"]),
  alert_type: z.string(),
  message: z.string(),
  bot_id: z.string().nullable(),
  symbol: z.string().nullable(),
  acknowledged: z.boolean(),
  acknowledged_at: z.string().nullable(),
});
export type BotAlert = z.infer<typeof BotAlertSchema>;

export const BotRiskConfigInputSchema = z.object({
  trading_mode: z.enum(["paper", "live"]),
  signal_aggregation_strategy: z.enum(["weighted", "voting"]),
  min_signal_confidence: z.number().min(0.1).max(1),
  max_position_size_pct: z.number().min(0.01).max(1),
  max_daily_loss_pct: z.number().min(0.005).max(1),
  max_total_exposure_pct: z.number().min(0.05).max(1),
  weight_arbitrage: z.number().min(0).max(1),
  weight_stock_ml: z.number().min(0).max(1),
  weight_stock_rl: z.number().min(0).max(1),
  weight_custom: z.number().min(0).max(1),
});
export type BotRiskConfigInput = z.infer<typeof BotRiskConfigInputSchema>;

export const BotRiskConfigSchema = BotRiskConfigInputSchema.extend({
  updated_at: z.string(),
});
export type BotRiskConfig = z.infer<typeof BotRiskConfigSchema>;

export const BotTelemetryOverviewSchema = z.object({
  bots: z.array(BotStatusSchema),
  signals: z.array(BotSignalSchema),
  alerts: z.array(BotAlertSchema),
  aggregates: z.array(AggregatedSignalSchema),
  risk_config: BotRiskConfigSchema,
});
export type BotTelemetryOverview = z.infer<typeof BotTelemetryOverviewSchema>;

// ============================================================================
// Shadow Risk Monitoring, Circuit Breakers & Advisory Kelly Sizing
// ============================================================================

export const CircuitBreakerTypeSchema = z.enum([
  "win_rate",
  "drawdown",
  "gas_cost",
  "consecutive_failures",
  "volatility_spike",
  "execution_failures",
  "anomalous_slippage",
]);
export type CircuitBreakerType = z.infer<typeof CircuitBreakerTypeSchema>;

export const CircuitBreakerStateSchema = z.enum(["closed", "open", "half_open"]);
export type CircuitBreakerState = z.infer<typeof CircuitBreakerStateSchema>;

export const RiskDataQualitySchema = z.enum(["OK", "INSUFFICIENT_DATA", "STALE_DATA"]);
export type RiskDataQuality = z.infer<typeof RiskDataQualitySchema>;

export const CircuitBreakerRowSchema = z.object({
  breaker_type: CircuitBreakerTypeSchema,
  state: CircuitBreakerStateSchema,
  triggered_at: z.string().nullable(),
  trigger_reason: z.string().nullable(),
  trigger_value: z.number().nullable(),
  threshold_value: z.number().nullable(),
  recovery_attempts: z.number().int().nonnegative(),
  last_reset_at: z.string().nullable(),
  updated_at: z.string(),
});
export type CircuitBreakerRow = z.infer<typeof CircuitBreakerRowSchema>;

export const ShadowKellyRecommendationSchema = z.object({
  mode: z.literal("shadow"),
  executionAuthority: z.literal(false),
  cannotOverrideExecution: z.literal(true),
  timestamp: z.string(),
  dataQuality: RiskDataQualitySchema,
  rawFractionalKelly: z.number(),
  drawdownAdjustedKelly: z.number(),
  regimeMultiplier: z.number(),
  hardCapFraction: z.number(),
  recommendedFraction: z.number(),
  clampedByHardCap: z.boolean(),
  clampedByDrawdown: z.boolean(),
  explanation: z.string(),
});
export type ShadowKellyRecommendation = z.infer<typeof ShadowKellyRecommendationSchema>;

export const RiskObservabilityMetricsSchema = z.object({
  sampleCount: z.number().int().nonnegative(),
  attemptedCount: z.number().int().nonnegative(),
  landedCount: z.number().int().nonnegative(),
  landingRate: z.number().nullable(),
  failureBurstCount: z.number().int().nonnegative(),
  failureBurstRate: z.number().nullable(),
  consecutiveFailures: z.number().int().nonnegative(),
  gasToProfitRatio: z.number().nullable(),
  totalProfitUsd: z.number(),
  totalGasUsd: z.number(),
  peakBalanceUsd: z.number(),
  currentBalanceUsd: z.number(),
  drawdownPct: z.number(),
  meanSlippageDeviationBps: z.number().nullable(),
  maxSlippageDeviationBps: z.number().nullable(),
  latestOutcomeAt: z.string().nullable(),
});

export const ShadowRiskMonitorSchema = z.object({
  mode: z.literal("shadow"),
  executionAuthority: z.literal(false),
  cannotOverrideExecution: z.literal(true),
  timestamp: z.string(),
  dataQuality: RiskDataQualitySchema,
  advisoryTradingAllowed: z.boolean(),
  openBreakerCount: z.number().int().nonnegative(),
  halfOpenBreakerCount: z.number().int().nonnegative(),
  metrics: RiskObservabilityMetricsSchema,
  breakers: z.array(CircuitBreakerRowSchema),
  advisoryKelly: ShadowKellyRecommendationSchema,
  explanation: z.string(),
});
export type ShadowRiskMonitor = z.infer<typeof ShadowRiskMonitorSchema>;

export const ShadowSizingEvaluateInputSchema = z.object({
  edge: z.number().finite().min(-10).max(10),
  variance: z.number().finite().min(0).max(100),
  sampleCount: z.number().int().min(0).max(1_000_000),
  kellyFraction: z.number().finite().min(0.01).max(1),
  maxDrawdownPct: z.number().finite().min(0.01).max(0.5),
  regime: z.enum(["bull_low_vol", "bull_high_vol", "sideways", "bear_low_vol", "bear_high_vol"]),
});
export type ShadowSizingEvaluateInput = z.infer<typeof ShadowSizingEvaluateInputSchema>;
