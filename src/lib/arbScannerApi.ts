import { z } from "zod";

import { AdminApiError } from "./adminApi";

const rawAmount = z
  .string()
  .regex(/^-?\d+$/)
  .max(80);
const unsignedAmount = z.string().regex(/^\d+$/).max(80);
const timestamp = z.string().datetime();
const engineRouteFields = {
  path: z.array(z.string().max(120)).max(10).optional(),
  venues: z.array(z.string().max(120)).max(10).optional(),
  loanAsset: z.string().max(120).optional(),
  loanAmount: unsignedAmount.optional(),
  loanDecimals: z.number().int().min(0).max(36).optional(),
  estimatedBidUsdc: unsignedAmount.optional(),
  estimatedSlackUsdc: unsignedAmount.optional(),
};

export const scannerRouteSchema = z.object({
  ...engineRouteFields,
  pair: z.string().max(120),
  buyVenue: z.string().max(120),
  sellVenue: z.string().max(120),
  borrowUsdc: unsignedAmount,
  grossUsdc: rawAmount,
  estimatedGasUsdc: unsignedAmount,
  estimatedNetUsdc: rawAmount,
});

export const scannerTradeSchema = z.object({
  ...engineRouteFields,
  hash: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  status: z.enum(["submitted", "success", "reverted", "unresolved"]),
  submittedAt: timestamp,
  settledAt: timestamp.nullable(),
  pair: z.string().max(120),
  buyVenue: z.string().max(120),
  sellVenue: z.string().max(120),
  borrowUsdc: unsignedAmount,
  expectedNetUsdc: rawAmount,
  profitUsdc: rawAmount.nullable(),
  executionFeeWei: unsignedAmount.nullable(),
  l1FeeWei: unsignedAmount.nullable(),
  gasCostUsdcEstimate: unsignedAmount.nullable(),
  blockNumber: unsignedAmount.nullable(),
});

export const scannerSnapshotSchema = z.object({
  version: z.literal(1),
  runId: z.string().min(1).max(100),
  sequence: z.number().int().nonnegative(),
  sentAt: timestamp,
  startedAt: timestamp,
  source: z.enum(["arb-scanner.mjs", "arb-engine.mjs"]),
  mode: z.enum(["watch", "live"]),
  router: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  status: z.enum(["starting", "scanning", "reconnecting", "stopped"]),
  lastScanAt: timestamp.nullable(),
  lastBlock: unsignedAmount.nullable(),
  markets: z
    .array(z.object({ symbol: z.string().max(60), venues: z.number().int().nonnegative() }))
    .max(200),
  counters: z.object({
    scans: z.number().int().nonnegative(),
    opportunities: z.number().int().nonnegative(),
    sent: z.number().int().nonnegative(),
    confirmed: z.number().int().nonnegative(),
    reverted: z.number().int().nonnegative(),
    reportedProfitUsdc: rawAmount,
    estimatedGasSpentUsdc: unsignedAmount,
  }),
  limits: z.object({
    kind: z.enum(["gasBudget", "netLoss"]).optional(),
    maxBidUsdc: unsignedAmount.optional(),
    initialBidShareBps: z.number().nonnegative().optional(),
    minProfitUsdc: unsignedAmount,
    maxGasSpendUsdc: unsignedAmount,
    intervalMs: z.number().nonnegative(),
    sizesUsdc: z.array(unsignedAmount).max(100),
  }),
  engine: z
    .object({
      pools: z.number().int().nonnegative(),
      loops: z.number().int().nonnegative(),
      priceUpdates: z.number().int().nonnegative(),
      currentBidShareBps: z.number().nonnegative(),
    })
    .optional(),
  bestRoute: scannerRouteSchema.nullable(),
  trades: z.array(scannerTradeSchema).max(100),
});

export const scannerSummarySchema = z.object({
  connected: z.boolean(),
  receivedAt: timestamp.nullable(),
  snapshot: scannerSnapshotSchema.nullable(),
});

const scannerSessionSchema = z.object({
  address: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  expiresAt: z.number().finite(),
});

export type ScannerSession = z.infer<typeof scannerSessionSchema>;
export type ScannerRoute = z.infer<typeof scannerRouteSchema>;
export type ScannerTrade = z.infer<typeof scannerTradeSchema>;
export type ScannerSnapshot = z.infer<typeof scannerSnapshotSchema>;
export type ScannerSummary = z.infer<typeof scannerSummarySchema>;

export const SCANNER_QUERY_KEY = ["private-arb-scanner"] as const;
export const SCANNER_SESSION_KEY = [...SCANNER_QUERY_KEY, "session"] as const;
export const SCANNER_OWNER = "0x9dc0a2e92cc1f08050d2c5f560a45229ccf47c98";
export const SCANNER_DATA_ERROR =
  "The scanner sent data this console cannot read. Check that the scanner and server versions match, then retry.";

function readResponse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error(SCANNER_DATA_ERROR);
  return result.data;
}

async function request(path: string, signal?: AbortSignal): Promise<unknown> {
  let response: Response;
  const timeout = AbortSignal.timeout(15_000);
  try {
    response = await fetch(`/api/admin/arb-scanner${path}`, {
      credentials: "same-origin",
      cache: "no-store",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new Error("The scanner request timed out. Check the API connection and retry.");
    }
    throw error;
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = z.object({ error: z.string() }).safeParse(body);
    throw new AdminApiError(
      error.success ? error.data.error : `Scanner request failed (HTTP ${response.status}).`,
      response.status
    );
  }
  return body;
}

export async function fetchScannerSession(signal?: AbortSignal): Promise<ScannerSession | null> {
  try {
    return readResponse(scannerSessionSchema, await request("/session", signal));
  } catch (error) {
    if (error instanceof AdminApiError && error.status === 401) return null;
    throw error;
  }
}

export async function fetchScannerSummary(signal?: AbortSignal): Promise<ScannerSummary> {
  return readResponse(scannerSummarySchema, await request("/summary", signal));
}

export function isScannerAuthError(error: unknown): error is AdminApiError {
  return error instanceof AdminApiError && (error.status === 401 || error.status === 403);
}
