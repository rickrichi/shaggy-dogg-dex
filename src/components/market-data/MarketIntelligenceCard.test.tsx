import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MarketIntelligenceCard } from "./MarketIntelligenceCard";

const SAMPLE_OVERVIEW = {
  version: 1,
  enabled: true,
  advisoryOnly: true,
  executionAuthority: false,
  hours: 24,
  generatedAtMs: 1_767_100_000_000,
  assetsAnalyzed: 2,
  healthyCount: 1,
  assets: [
    {
      asset: "ETH",
      assetClass: "crypto",
      status: "OK",
      timeframe: "60s (crypto)",
      analyzedAtMs: 1_767_100_000_000,
      quality: {
        status: "OK",
        rawCount: 120,
        validCount: 120,
        invalidValueCount: 0,
        duplicateTimestampCount: 0,
        missingObservationCount: 0,
        samplingIntervalSec: 60,
        latestTimestampMs: 1_767_099_990_000,
        ageMs: 10_000,
        maxAgeMs: 300_000,
        minSamples: 30,
        warnings: [],
      },
      advisoryOnly: true,
      metrics: {
        latestPrice: 3120.5,
        hurst: 0.712,
        hurstLabel: "trending",
        entropy: 0.341,
        hawkes: {
          eventCount: 6,
          mu: 6.0,
          alpha: 8.5,
          beta: 14.0,
          branchingRatio: 0.607,
          intensity: 11.4,
          excitationRatio: 1.9,
          jumpProbability: 0.43,
          regime: "MOMENTUM",
        },
        regime: {
          regime: "bull_low_vol",
          multiplier: 1.2,
          trend: 0.018,
          dailyVolatility: 0.011,
          isBull: true,
          isHighVol: false,
        },
        wavefunction: {
          state: "COLLAPSING",
          collapsed: true,
          volatilityRatio: 1.62,
          confidence: 0.68,
          isPersistent: true,
          isClean: true,
          isExpanding: true,
        },
      },
      explanation: "Regime bull_low_vol; Hurst=0.712 (trending); Hawkes=MOMENTUM.",
    },
    {
      asset: "BTC",
      assetClass: "crypto",
      status: "STALE_DATA",
      timeframe: "60s (crypto)",
      analyzedAtMs: 1_767_100_000_000,
      quality: {
        status: "STALE_DATA",
        rawCount: 60,
        validCount: 60,
        invalidValueCount: 0,
        duplicateTimestampCount: 0,
        missingObservationCount: 0,
        samplingIntervalSec: 60,
        latestTimestampMs: 1_767_090_000_000,
        ageMs: 10_000_000,
        maxAgeMs: 300_000,
        minSamples: 30,
        warnings: ["Feed is stale (age 10000000ms > max 300000ms)"],
      },
      advisoryOnly: true,
      metrics: null,
      explanation: "Feed is stale (age 10000000ms > max 300000ms)",
    },
  ],
};

function renderCard(selectedAsset?: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchInterval: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MarketIntelligenceCard selectedAsset={selectedAsset} />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.mocked(fetch).mockReset();
});

describe("MarketIntelligenceCard", () => {
  it("renders regime, Hurst, entropy, Hawkes metrics and switches to stale asset safely", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify(SAMPLE_OVERVIEW), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );

    renderCard("ETH");

    await waitFor(() => expect(screen.getByText("0.712")).toBeVisible());
    expect(screen.getByText("Advisory Only")).toBeVisible();
    expect(screen.getByText("Bull · Low Vol")).toBeVisible();
    expect(screen.getByText("0.341")).toBeVisible();
    expect(screen.getByText("MOMENTUM")).toBeVisible();

    // Switch to stale BTC asset -> metrics suppressed, STALE_DATA safeguard shown
    fireEvent.click(screen.getByRole("tab", { name: /BTC/ }));
    expect(screen.getByText(/Analytics withheld \(STALE_DATA\)/)).toBeVisible();
    expect(screen.queryByText("0.712")).toBeNull();
  });

  it("degrades gracefully without throwing when the intelligence endpoint is unavailable", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ detail: "Intelligence offline" }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      })
    );

    renderCard();
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(/Intelligence offline/)
    );
  });
});
