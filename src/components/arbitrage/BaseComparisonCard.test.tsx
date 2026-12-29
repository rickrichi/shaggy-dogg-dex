import { MemoryRouter } from "react-router-dom";

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { BaseComparisonCard } from "./BaseComparisonCard";

import type { VenueState } from "@/types/crypto-arb";

const base = vi.hoisted(() => ({ price: 2000, updatedAt: 0 }));
vi.mock("wagmi", () => ({ useGasPrice: () => ({ data: 6_000_000n }) }));
vi.mock("@/hooks/useBaseEthQuotes", () => ({
  BASE_QUOTE_STALE_MS: 30_000,
  useBaseEthQuotes: () => ({
    data: {
      buy: { usdc: 1000, eth: 1000 / base.price, venue: "Aerodrome" },
      sell: { eth: 1, usdc: base.price, venue: "Uniswap V3" },
    },
    dataUpdatedAt: base.updatedAt,
    isError: false,
  }),
}));

const book = (symbol: string, bid: number, ask: number): VenueState => ({
  exchange: "kraken",
  symbol,
  status: "live",
  bid,
  ask,
  bidSize: 5000,
  askSize: 5000,
  ageMs: 50,
  takerFee: 0.0026,
  error: null,
});
const verify = vi.fn();
const show = () =>
  render(
    <MemoryRouter>
      <BaseComparisonCard
        symbol="ETH/USD"
        notional={1000}
        venues={[book("ETH/USD", 1999.9, 2000.1), book("USDC/USD", 1, 1)]}
        opportunities={[]}
        isLive
        krakenConfigured={false}
        onVerifyKraken={verify}
      />
    </MemoryRouter>
  );

beforeEach(() => {
  base.price = 2000;
  base.updatedAt = Date.now();
});

it("compares ETH/USD with Base in both directions and links to Cross-DEX", () => {
  show();
  expect(screen.getAllByText("Net PnL (After All Fees)")).toHaveLength(2);
  expect(screen.getByText(/Base is 0\.00% .* the exchanges: in line/)).toBeVisible();
  expect(screen.getByRole("link", { name: /Check Cross-DEX/ })).toHaveAttribute(
    "href",
    "/arbitrage/cross-dex"
  );
  // Orders stay gated exactly as before.
  expect(screen.getByRole("button", { name: /Execution Blocked/ })).toBeDisabled();
});

it("says when Base is out of line with the exchanges", () => {
  base.price = 2010;
  show();
  expect(screen.getByText(/Base is 0\.50% above the exchanges: out of line/)).toBeVisible();
});

it("runs the Kraken check on click and shows what it found", async () => {
  let finish!: (result: { tone: "ok"; message: string }) => void;
  verify.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  show();
  const button = screen.getByRole("button", { name: "Re-Verify Kraken API" });
  expect(button).toBeEnabled();
  fireEvent.click(button);
  expect(screen.getByRole("button", { name: "Checking Kraken…" })).toBeDisabled();
  finish({ tone: "ok", message: "Kraken's API is online." });
  expect(await screen.findByText("Kraken's API is online.")).toBeVisible();
  verify.mockRejectedValueOnce(new Error("offline"));
  fireEvent.click(screen.getByRole("button", { name: "Re-Verify Kraken API" }));
  expect(await screen.findByText(/check failed/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Re-Verify Kraken API" })).toBeEnabled();
});

it("shows no result from an old Base quote", () => {
  base.updatedAt = Date.now() - 31_000;
  show();
  expect(screen.queryByText("Net PnL (After All Fees)")).toBeNull();
  expect(screen.getByText(/Waiting for live exchange prices/)).toBeVisible();
});
