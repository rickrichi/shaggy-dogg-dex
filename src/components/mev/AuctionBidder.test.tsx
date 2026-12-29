import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AUCTION_BIDDER_PATH, AuctionBidderCard, type AuctionBidderSummary } from "./AuctionBidder";

const NOW = Date.parse("2026-12-26T03:00:00.000Z");
const at = (secondsAgo: number) => new Date(NOW - secondsAgo * 1000).toISOString();
const summary = (over: Partial<AuctionBidderSummary> = {}): AuctionBidderSummary => ({
  version: 1,
  mode: "live",
  updatedAt: at(3),
  startedAt: at(600),
  liveSince: at(7200),
  feedConnected: true,
  lastMessageAt: at(5),
  depositEth: 0.1,
  walletEth: 0.0061,
  needsEth: false,
  typicalDepositEth: 0.08,
  auctions: 12,
  liquidatable: 2,
  borrowers: { known: 221060, withDebt: 10413, watched: 132, firstPassDone: true },
  totals: { bids: 3, won: 1, keptUsd: 4.2 },
  recent: [{ t: at(60), pair: "WETH/USDC", repayUsd: 9000, result: "won", keptUsd: 4.2 }],
  ...over,
});

function show(response: () => Response) {
  const fetchMock = vi.fn(async (_url: string) => response());
  vi.stubGlobal("fetch", fetchMock);
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <AuctionBidderCard now={NOW} />
    </QueryClientProvider>
  );
  return fetchMock;
}
const ok = (over?: Partial<AuctionBidderSummary>) => () =>
  new Response(JSON.stringify(summary(over)));

describe("AuctionBidderCard", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows the live bidder's numbers and results", async () => {
    const f = show(ok());
    expect(await screen.findByText("LIVE — bids real ETH")).toBeTruthy();
    expect(f.mock.calls[0]?.[0]).toBe(AUCTION_BIDDER_PATH);
    expect(screen.getByText("Running")).toBeTruthy();
    expect(screen.getByText("Auction feed connected")).toBeTruthy();
    expect(screen.getByText("0.1000 ETH")).toBeTruthy();
    expect(screen.getByText("WETH/USDC")).toBeTruthy();
    expect(screen.getByText("est. $4.20 kept after gas and bids")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("asks for ETH when the deposit is too low to bid", async () => {
    show(ok({ needsEth: true, depositEth: 0.07 }));
    expect((await screen.findByRole("alert")).textContent).toContain("Needs ETH.");
  });

  it("says so when the report is old or the feed is down", async () => {
    show(ok({ updatedAt: at(300), feedConnected: false, recent: [] }));
    expect(await screen.findByText("Not responding, last report 5 min ago")).toBeTruthy();
    expect(screen.getByText("Auction feed disconnected")).toBeTruthy();
    expect(screen.getByText(/No results yet/)).toBeTruthy();
  });

  it("shows a server error instead of numbers", async () => {
    show(() => new Response("{}", { status: 503 }));
    expect(await screen.findByText("The auction bidder answered HTTP 503.")).toBeTruthy();
  });

  it("shows an error for an answer in another shape", async () => {
    show(() => new Response("{}"));
    expect(await screen.findByText("The auction bidder sent an unexpected answer.")).toBeTruthy();
  });
});
