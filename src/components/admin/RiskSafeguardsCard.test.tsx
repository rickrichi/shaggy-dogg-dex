import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { RiskSafeguardsCard } from "./RiskSafeguardsCard";

const SAMPLE_MONITOR = {
  mode: "shadow",
  executionAuthority: false,
  cannotOverrideExecution: true,
  timestamp: "2026-12-30T12:10:00.000Z",
  dataQuality: "OK",
  advisoryTradingAllowed: false,
  openBreakerCount: 1,
  halfOpenBreakerCount: 1,
  metrics: {
    sampleCount: 25,
    attemptedCount: 25,
    landedCount: 18,
    landingRate: 0.72,
    failureBurstCount: 2,
    failureBurstRate: 0.25,
    consecutiveFailures: 1,
    gasToProfitRatio: 0.18,
    totalProfitUsd: 240.5,
    totalGasUsd: 43.29,
    peakBalanceUsd: 210.0,
    currentBalanceUsd: 197.21,
    drawdownPct: 0.0106,
    meanSlippageDeviationBps: 4.2,
    maxSlippageDeviationBps: 18.5,
    latestOutcomeAt: "2026-12-30T12:09:30.000Z",
  },
  breakers: [
    {
      breaker_type: "win_rate",
      state: "closed",
      triggered_at: null,
      trigger_reason: null,
      trigger_value: null,
      threshold_value: null,
      recovery_attempts: 0,
      last_reset_at: null,
      updated_at: "2026-12-30T12:10:00.000Z",
    },
    {
      breaker_type: "drawdown",
      state: "closed",
      triggered_at: null,
      trigger_reason: null,
      trigger_value: null,
      threshold_value: null,
      recovery_attempts: 0,
      last_reset_at: null,
      updated_at: "2026-12-30T12:10:00.000Z",
    },
    {
      breaker_type: "gas_cost",
      state: "half_open",
      triggered_at: "2026-12-30T11:30:00.000Z",
      trigger_reason: "Gas-to-profit ratio exceeded 40%",
      trigger_value: 0.45,
      threshold_value: 0.4,
      recovery_attempts: 1,
      last_reset_at: "2026-12-30T12:00:00.000Z",
      updated_at: "2026-12-30T12:10:00.000Z",
    },
    {
      breaker_type: "consecutive_failures",
      state: "open",
      triggered_at: "2026-12-30T11:50:00.000Z",
      trigger_reason: "5 consecutive non-landed attempts",
      trigger_value: 5,
      threshold_value: 5,
      recovery_attempts: 0,
      last_reset_at: null,
      updated_at: "2026-12-30T12:10:00.000Z",
    },
    {
      breaker_type: "volatility_spike",
      state: "closed",
      triggered_at: null,
      trigger_reason: null,
      trigger_value: null,
      threshold_value: null,
      recovery_attempts: 0,
      last_reset_at: null,
      updated_at: "2026-12-30T12:10:00.000Z",
    },
    {
      breaker_type: "execution_failures",
      state: "closed",
      triggered_at: null,
      trigger_reason: null,
      trigger_value: null,
      threshold_value: null,
      recovery_attempts: 0,
      last_reset_at: null,
      updated_at: "2026-12-30T12:10:00.000Z",
    },
    {
      breaker_type: "anomalous_slippage",
      state: "closed",
      triggered_at: null,
      trigger_reason: null,
      trigger_value: null,
      threshold_value: null,
      recovery_attempts: 0,
      last_reset_at: null,
      updated_at: "2026-12-30T12:10:00.000Z",
    },
  ],
  advisoryKelly: {
    mode: "shadow",
    executionAuthority: false,
    cannotOverrideExecution: true,
    timestamp: "2026-12-30T12:10:00.000Z",
    dataQuality: "OK",
    rawFractionalKelly: 0.125,
    drawdownAdjustedKelly: 0.125,
    regimeMultiplier: 0.8,
    hardCapFraction: 0.3,
    recommendedFraction: 0.1,
    clampedByHardCap: false,
    clampedByDrawdown: false,
    explanation:
      "Shadow advisory 10.00% of reference capital; Advisory only — does not alter mev-authority bribes or execution sizing.",
  },
  explanation: "Shadow monitor flagged 1 OPEN breaker(s): consecutive_failures. Advisory only.",
};

function renderCard(signedIn = true) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchInterval: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <RiskSafeguardsCard signedIn={signedIn} />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.mocked(fetch).mockReset();
});

describe("RiskSafeguardsCard", () => {
  it("renders all 7 observability metrics, shadow-only guarantee, and Kelly explanation", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify(SAMPLE_MONITOR), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );

    renderCard(true);

    await waitFor(() => expect(screen.getByText("1 OPEN")).toBeVisible());
    expect(screen.getByText("Shadow Mode · Advisory Only")).toBeVisible();
    expect(screen.getByText("72.0%")).toBeVisible(); // Landing rate
    expect(screen.getByText("25.0%")).toBeVisible(); // 15m failure burst
    expect(screen.getByText("18.0%")).toBeVisible(); // Gas-to-profit
    expect(screen.getByText("1.1%")).toBeVisible(); // Drawdown
    expect(screen.getByText("4.2 bps")).toBeVisible(); // Slippage deviation
    expect(screen.getByText("10.00%")).toBeVisible(); // Advisory Kelly
    expect(screen.getByText(/does not alter mev-authority bribes/)).toBeVisible();
    expect(screen.getByText("HALF_OPEN")).toBeVisible();
    expect(screen.getByText("OPEN")).toBeVisible();
  });

  it("degrades gracefully when the shadow risk endpoint is not deployed yet", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ error: "Not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      })
    );

    renderCard(true);
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(/Existing DEX admin controls/)
    );
  });
});
