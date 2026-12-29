import { fireEvent, render, screen } from "@testing-library/react";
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

it("does not claim verified funds or overwrite the user's budget when selecting shortcuts", () => {
  render(
    <KrakenScannerProvider>
      <CeDeFiStudio initialSymbol="ETH/USD" />
    </KrakenScannerProvider>
  );
  expect(screen.getByText("Pair shortcuts")).toBeVisible();
  expect(screen.queryByText(/Your Funded Kraken Pairs/)).not.toBeInTheDocument();
  const budget = screen.getByRole("spinbutton", { name: "Trade notional in USD" });
  fireEvent.change(budget, { target: { value: "750" } });
  fireEvent.click(screen.getByRole("button", { name: "#50 ETH/USDC" }));
  expect(budget).toHaveValue(750);
  expect(screen.queryByText("Withdrawals OFF")).not.toBeInTheDocument();
});

it("shows the exact credential names required by the private live backend", () => {
  render(
    <KrakenScannerProvider>
      <CeDeFiStudio initialSymbol="ETH/USD" />
    </KrakenScannerProvider>
  );
  for (const name of [
    "ARB_KRAKEN_API_KEY",
    "ARB_KRAKEN_API_SECRET",
    "ARB_ALPACA_API_KEY",
    "ARB_ALPACA_SECRET_KEY",
  ]) {
    expect(screen.getByText(name)).toBeVisible();
  }
});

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
