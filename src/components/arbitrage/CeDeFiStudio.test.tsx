import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { KrakenScannerProvider } from "@/providers/KrakenScannerProvider";

import { CeDeFiStudio } from "./CeDeFiStudio";

const stream = vi.hoisted(() => ({ isLive: false }));

vi.mock("./BaseComparisonCard", () => ({
  BaseComparisonCard: ({ symbol }: { symbol: string }) => <p>Base comparison for {symbol}</p>,
}));
vi.mock("./WorldExchangePrices", () => ({ WorldExchangePrices: () => null }));
vi.mock("@/hooks/useLiveAccounts", () => ({
  useLiveAccounts: () => ({
    krakenAccount: null,
    alpacaAccount: null,
    connected: false,
    refresh: vi.fn(),
  }),
}));
vi.mock("@/hooks/useCeFiArbStream", () => ({
  useCeFiArbStream: () => ({
    lagMs: 0,
    venues: [
      {
        symbol: "ETH/USD",
        exchange: "kraken",
        status: "connecting",
        bid: null,
        ask: null,
        bidSize: null,
        askSize: null,
        ageMs: null,
        takerFee: null,
        error: null,
      },
    ],
    opportunities: [],
    isLive: stream.isLive,
    refetchSnapshot: vi.fn(),
  }),
}));
vi.mock("./LiveVenueComparison", () => ({ LiveVenueComparison: () => null }));
vi.mock("./KrakenTriangleJournal", () => ({ KrakenTriangleJournal: () => null }));

beforeEach(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  stream.isLive = false;
});

afterEach(() => vi.unstubAllGlobals());

it("says a live stream has no quotes for an unlisted pair instead of spinning forever", () => {
  stream.isLive = true;
  render(
    <KrakenScannerProvider>
      <CeDeFiStudio initialSymbol="DOGE/XYZ" />
    </KrakenScannerProvider>
  );
  expect(
    screen.getByText(/No exchange is streaming DOGE\/XYZ\. Choose one of the listed pairs\./)
  ).toBeVisible();
  expect(screen.queryByText("Connecting to exchange WebSockets...")).toBeNull();
});

it("keeps the connecting state until the stream is live", () => {
  render(
    <KrakenScannerProvider>
      <CeDeFiStudio initialSymbol="DOGE/XYZ" />
    </KrakenScannerProvider>
  );
  expect(screen.getByText("Connecting to exchange WebSockets...")).toBeVisible();
});

it.each([
  ["ETH/USD", true],
  ["ETH/USDC", true],
  ["BTC/USD", false],
])("compares %s with Base: %s", (symbol, shown) => {
  render(
    <KrakenScannerProvider>
      <CeDeFiStudio initialSymbol={symbol} />
    </KrakenScannerProvider>
  );
  expect(screen.queryByText(`Base comparison for ${symbol}`) !== null).toBe(shown);
});
