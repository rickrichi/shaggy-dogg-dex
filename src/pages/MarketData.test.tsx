import { MemoryRouter } from "react-router-dom";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import MarketData from "./MarketData";

const summary = {
  version: 1,
  enabled: true,
  status: "unavailable",
  provider: "stooq",
  generatedAt: "2026-12-30T00:00:00Z",
  lastAttemptAt: "2026-12-30T00:00:00Z",
  lastSuccessfulFetchAt: null,
  watchlistCount: 0,
  availableCount: 0,
  instruments: [],
};
const crypto = {
  prices: [
    {
      symbol: "ETH",
      priceUsd: 3000,
      change24hPercent: null,
      change24hSource: null,
      volume24hUsd: null,
      sourceCount: 0,
      sources: [],
      rejected: [],
      maxAgeMs: null,
      method: "median",
    },
  ],
  updatedAt: Date.now(),
};

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
function mockFeeds(equityStatus = 200) {
  vi.mocked(fetch).mockImplementation(async (input) => {
    const url = String(input);
    if (url.endsWith("/api/market-data/equities"))
      return equityStatus === 200
        ? json(summary)
        : json({ detail: "Equity feed unavailable" }, equityStatus);
    if (url.endsWith("/api/market-data/prices")) return json(crypto);
    if (url.includes("/api/market-data/history/")) return json({ asset: "ETH", points: [] });
    if (url.includes("/api/market-data/tokens/base/"))
      return json({
        address: "0x940181a94a35a4569e4529a3cdfb74e38fd98631",
        symbol: "AERO",
        priceUsd: 1,
        change24hPercent: null,
        method: "pool",
      });
    return json({
      assetsPriced: 1,
      venues: [],
      onchain: { minPoolLiquidityUsd: 1000, dexes: [], trackedTokens: 1 },
      coverage: null,
    });
  });
}
function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchInterval: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <MarketData />
      </MemoryRouter>
    </QueryClientProvider>
  );
}
beforeEach(() => {
  vi.mocked(fetch).mockReset();
});

describe("market opportunities visibility", () => {
  it("shows equity benchmarks by default before the long crypto table and links to real tools", async () => {
    mockFeeds();
    renderPage();
    const equity = screen.getByRole("heading", { name: "Macro & Equity Benchmarks" });
    const live = screen.getByRole("heading", { name: "Live prices" });
    expect(equity.compareDocumentPosition(live) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("link", { name: /Equity benchmarks/ })).toHaveAttribute(
      "href",
      "#equity-benchmarks"
    );
    expect(screen.getByRole("link", { name: /Flash-loan opportunities/ })).toHaveAttribute(
      "href",
      "/arbitrage/flash-loans"
    );
    expect(screen.getByRole("link", { name: /Confirmed activity/ })).toHaveAttribute(
      "href",
      "/activity"
    );
    await waitFor(() =>
      expect(screen.getByText(/No equity benchmarks are available yet/)).toBeVisible()
    );
    expect(screen.getByText(/not flash-borrowable EVM assets/)).toBeVisible();
    expect(screen.getByText(/Review estimated route economics/)).toBeVisible();
  });

  it("keeps real crypto prices visible when the equity feed fails", async () => {
    mockFeeds(503);
    renderPage();
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("Equity feed unavailable")
    );
    expect(screen.getAllByText("$3,000.00")[0]).toBeVisible();
    expect(screen.getByText(/Crypto pricing loads independently/)).toBeVisible();
    expect(screen.queryByText(/uv run|uvicorn|C:\\/)).toBeNull();
  });
});
