import { beforeEach, describe, expect, it, vi } from "vitest";

import { AdminApiError } from "./adminApi";
import {
  fetchScannerSession,
  fetchScannerSummary,
  SCANNER_DATA_ERROR,
  scannerRouteSchema,
} from "./arbScannerApi";

describe("private scanner API", () => {
  beforeEach(() => {
    vi.mocked(fetch).mockReset();
  });

  it("uses a credentialed, uncached private API request", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ connected: false, receivedAt: null, snapshot: null }))
    );
    await expect(fetchScannerSummary()).resolves.toEqual({
      connected: false,
      receivedAt: null,
      snapshot: null,
    });
    expect(fetch).toHaveBeenCalledWith(
      "/api/admin/arb-scanner/summary",
      expect.objectContaining({ credentials: "same-origin", cache: "no-store" })
    );
  });

  it("treats a missing session as signed out but preserves owner denial", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response("{}", { status: 401 }));
    await expect(fetchScannerSession()).resolves.toBeNull();
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Owner access only" }), { status: 403 })
    );
    await expect(fetchScannerSession()).rejects.toMatchObject({
      status: 403,
      message: "Owner access only",
    });
  });

  it("rejects malformed successful responses instead of inventing empty data", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ connected: true, snapshot: { mode: "live" } }))
    );
    await expect(fetchScannerSummary()).rejects.toThrow(SCANNER_DATA_ERROR);
  });

  it("shows a readable version-mismatch message for malformed session responses", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ address: "not-a-wallet" })));
    await expect(fetchScannerSession()).rejects.toThrow(SCANNER_DATA_ERROR);
  });

  it("keeps unauthorized summary responses as authentication failures", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response("{}", { status: 401 }));
    await expect(fetchScannerSummary()).rejects.toBeInstanceOf(AdminApiError);
  });

  it("turns a timed-out connection into a useful retry message", async () => {
    vi.mocked(fetch).mockRejectedValue(
      Object.assign(new Error("aborted"), { name: "TimeoutError" })
    );
    await expect(fetchScannerSummary()).rejects.toThrow(
      "The scanner request timed out. Check the API connection and retry."
    );
  });

  it("preserves React Query cancellation alongside the request timeout", async () => {
    const controller = new AbortController();
    vi.mocked(fetch).mockImplementation(async (_url, init) => {
      expect(init?.signal).not.toBe(controller.signal);
      controller.abort();
      expect(init?.signal?.aborted).toBe(true);
      throw Object.assign(new Error("cancelled"), { name: "AbortError" });
    });
    await expect(fetchScannerSummary(controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
  });

  it("preserves engine loan, three-leg route and bid fields while rejecting invalid token units", () => {
    const route = {
      pair: "WETH/USDC",
      buyVenue: "A",
      sellVenue: "C",
      borrowUsdc: "150000000",
      grossUsdc: "200000",
      estimatedGasUsdc: "20000",
      estimatedNetUsdc: "80000",
      path: ["WETH", "USDC", "cbBTC", "WETH"],
      venues: ["A", "B", "C"],
      loanAsset: "WETH",
      loanAmount: "100000000000000000",
      loanDecimals: 18,
      estimatedBidUsdc: "100000",
    };
    expect(scannerRouteSchema.parse(route)).toEqual(route);
    expect(scannerRouteSchema.safeParse({ ...route, loanDecimals: 37 }).success).toBe(false);
    expect(scannerRouteSchema.safeParse({ ...route, estimatedBidUsdc: "-1" }).success).toBe(false);
  });
});
