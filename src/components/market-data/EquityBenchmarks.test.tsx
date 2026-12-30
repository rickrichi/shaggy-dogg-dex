import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EquityBenchmarks } from "./EquityBenchmarks";

const summaryPayload = {
  version: 1,
  enabled: true,
  status: "ok",
  provider: "stooq",
  generatedAt: "2026-12-29T23:00:00+00:00",
  lastAttemptAt: "2026-12-29T23:00:00+00:00",
  lastSuccessfulFetchAt: "2026-12-29T23:00:00+00:00",
  expectedSessionDate: "2026-12-29",
  watchlistCount: 2,
  availableCount: 2,
  instruments: [
    {
      symbol: "SPY",
      name: "SPDR S&P 500 ETF Trust",
      providerSymbol: "spy.us",
      exchange: "NYSE Arca",
      currency: "USD",
      source: "stooq",
      adjustmentBasis: "split_and_dividend_adjusted",
      sessionDate: "2026-12-29",
      close: 592.5,
      adjustedClose: null,
      previousClose: 590.0,
      change: 2.5,
      changePercent: 0.4237,
      volume: 42000000,
      lastSuccessfulFetchAt: "2026-12-29T23:00:00+00:00",
      lastAttemptAt: "2026-12-29T23:00:00+00:00",
      freshness: "fresh",
      error: null,
      barCount: 2,
    },
    {
      symbol: "COIN",
      name: "Coinbase Global, Inc.",
      providerSymbol: "coin.us",
      exchange: "NASDAQ",
      currency: "USD",
      source: "stooq",
      adjustmentBasis: "provider_adjusted",
      sessionDate: "2026-12-29",
      close: 278.0,
      adjustedClose: null,
      previousClose: 275.0,
      change: 3.0,
      changePercent: 1.0909,
      volume: 7000000,
      lastSuccessfulFetchAt: "2026-12-29T23:00:00+00:00",
      lastAttemptAt: "2026-12-29T23:00:00+00:00",
      freshness: "fresh",
      error: null,
      barCount: 2,
    },
  ],
};

const historyFor = (symbol: string) => ({
  symbol,
  name: symbol === "SPY" ? "SPDR S&P 500 ETF Trust" : "Coinbase Global, Inc.",
  providerSymbol: `${symbol.toLowerCase()}.us`,
  exchange: symbol === "SPY" ? "NYSE Arca" : "NASDAQ",
  currency: "USD",
  source: "stooq",
  adjustmentBasis: "provider_adjusted",
  sessionDate: "2026-12-29",
  lastSuccessfulFetchAt: "2026-12-29T23:00:00+00:00",
  lastAttemptAt: "2026-12-29T23:00:00+00:00",
  freshness: "fresh",
  limit: 90,
  bars: [
    {
      date: "2026-12-28",
      open: 589,
      high: 591,
      low: 588,
      close: 590,
      adjustedClose: null,
      volume: 40000000,
    },
    {
      date: "2026-12-29",
      open: 590.5,
      high: 593,
      low: 590,
      close: 592.5,
      adjustedClose: null,
      volume: 42000000,
    },
  ],
});

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <EquityBenchmarks />
    </QueryClientProvider>
  );
  return { ...view, client };
}

beforeEach(() => {
  vi.mocked(fetch).mockReset();
});

describe("EquityBenchmarks", () => {
  it("renders daily close, session date, and switches history when selecting another instrument", async () => {
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/market-data/equities")) {
        return new Response(JSON.stringify(summaryPayload), {
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/market-data/equities/COIN/history")) {
        return new Response(JSON.stringify(historyFor("COIN")), {
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify(historyFor("SPY")), {
        headers: { "Content-Type": "application/json" },
      });
    });

    renderPanel();
    await waitFor(() => expect(screen.getByText("SPY")).toBeVisible());
    expect(screen.getAllByText(/Data as of 2026-12-29/).length).toBeGreaterThan(0);
    expect(screen.getByText(/vs\. previous trading session/)).toBeVisible();
    expect(screen.getByText(/Adjusted for splits and dividends/)).toBeVisible();

    fireEvent.click(screen.getByText("COIN"));
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: /COIN · Coinbase Global, Inc\./ })).toBeVisible()
    );
    expect(screen.getByText(/Adjusted by data provider/)).toBeVisible();
  });

  it("degrades gracefully without throwing when the equity feed is unavailable", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ detail: "Equity benchmarks are currently disabled" }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      })
    );
    renderPanel();
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Equity benchmarks are currently disabled"
      )
    );
    expect(screen.getByText(/Crypto pricing loads independently/)).toBeVisible();
  });

  it("retains a prior close with its degraded freshness label", async () => {
    vi.mocked(fetch).mockImplementation(
      async (input) =>
        new Response(
          JSON.stringify(
            String(input).endsWith("/api/market-data/equities")
              ? {
                  ...summaryPayload,
                  status: "degraded",
                  availableCount: 1,
                  instruments: [
                    {
                      ...summaryPayload.instruments[0],
                      freshness: "degraded",
                      adjustmentBasis: "unknown_basis",
                    },
                  ],
                }
              : historyFor("SPY")
          ),
          { headers: { "Content-Type": "application/json" } }
        )
    );
    renderPanel();
    await waitFor(() => expect(screen.getByText("Retained prior close")).toBeVisible());
    expect(screen.getAllByText("$592.50")[0]).toBeVisible();
    expect(screen.getAllByText(/Data as of 2026-12-29/).length).toBeGreaterThan(0);
    expect(screen.queryByText("Current session")).toBeNull();
    expect(screen.getByText(/Adjustment details unavailable/)).toBeVisible();
    expect(screen.queryByText(/unknown_basis/)).toBeNull();
  });

  it("uses a user-facing availability message for network failures", async () => {
    vi.mocked(fetch).mockRejectedValue(new TypeError("Failed to fetch"));
    renderPanel();
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Equity data is temporarily unavailable. Please try again shortly."
      )
    );
    expect(screen.queryByText(/Failed to fetch/)).toBeNull();
  });

  it("keeps prior prices visible when a background refresh has a network failure", async () => {
    vi.mocked(fetch).mockImplementation(
      async (input) =>
        new Response(
          JSON.stringify(
            String(input).endsWith("/api/market-data/equities") ? summaryPayload : historyFor("SPY")
          ),
          { headers: { "Content-Type": "application/json" } }
        )
    );
    const { client } = renderPanel();
    await waitFor(() => expect(screen.getByText("SPY")).toBeVisible());
    vi.mocked(fetch).mockRejectedValue(new TypeError("Failed to fetch"));
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["md-equities-summary"] });
    });
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("Showing the last available snapshot.")
    );
    expect(screen.getAllByText("$592.50")[0]).toBeVisible();
    expect(screen.queryByText(/Failed to fetch/)).toBeNull();
  });
});
