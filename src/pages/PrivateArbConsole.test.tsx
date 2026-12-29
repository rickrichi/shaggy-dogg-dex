import { StrictMode } from "react";
import { MemoryRouter } from "react-router-dom";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AdminApiError, signOutAdmin } from "@/lib/adminApi";
import {
  fetchScannerSession,
  fetchScannerSummary,
  SCANNER_OWNER,
  SCANNER_QUERY_KEY,
} from "@/lib/arbScannerApi";

import PrivateArbConsole from "./PrivateArbConsole";

import type { ScannerSummary } from "@/lib/arbScannerApi";

const wallet = vi.hoisted(() => ({
  address: "0x9dc0a2e92cc1f08050d2c5f560a45229ccf47c98" as string | undefined,
}));
vi.mock("wagmi", () => ({
  useAccount: () => ({ address: wallet.address, chainId: 8453 }),
  useSignMessage: () => ({ signMessageAsync: vi.fn() }),
}));
vi.mock("@/lib/arbScannerApi", async (original) => ({
  ...(await original<typeof import("@/lib/arbScannerApi")>()),
  fetchScannerSession: vi.fn(),
  fetchScannerSummary: vi.fn(),
}));
vi.mock("@/lib/adminApi", async (original) => ({
  ...(await original<typeof import("@/lib/adminApi")>()),
  signOutAdmin: vi.fn(),
}));

const ownerSession = () => ({ address: SCANNER_OWNER, expiresAt: Date.now() + 60_000 });
const empty: ScannerSummary = { connected: false, receivedAt: null, snapshot: null };
const activity = (): ScannerSummary => ({
  connected: true,
  receivedAt: new Date().toISOString(),
  snapshot: {
    version: 1,
    runId: "test-run",
    sequence: 1,
    sentAt: new Date().toISOString(),
    startedAt: new Date().toISOString(),
    source: "arb-scanner.mjs",
    mode: "live",
    router: "0x67def53adffdbbce8d6f5c9761f91fb2258a5292",
    status: "scanning",
    lastScanAt: new Date().toISOString(),
    lastBlock: "1234",
    markets: [{ symbol: "WETH", venues: 4 }],
    counters: {
      scans: 12,
      opportunities: 2,
      sent: 1,
      confirmed: 1,
      reverted: 0,
      reportedProfitUsdc: "123456789",
      estimatedGasSpentUsdc: "2000",
    },
    limits: {
      minProfitUsdc: "50000",
      maxGasSpendUsdc: "500000",
      intervalMs: 1500,
      sizesUsdc: ["50000000"],
    },
    bestRoute: null,
    trades: [],
  },
});

let client: QueryClient;
function show(strict = false) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <PrivateArbConsole />
      </MemoryRouter>
    </QueryClientProvider>
  );
  return render(strict ? <StrictMode>{view}</StrictMode> : view);
}

beforeEach(() => {
  wallet.address = SCANNER_OWNER;
  vi.mocked(fetchScannerSession).mockReset();
  vi.mocked(fetchScannerSummary).mockReset();
  vi.mocked(signOutAdmin).mockReset();
});
afterEach(() => client?.clear());

describe("private scanner console", () => {
  it("finishes the owner session check under the app's StrictMode", async () => {
    vi.mocked(fetchScannerSession).mockResolvedValue(ownerSession());
    vi.mocked(fetchScannerSummary).mockResolvedValue(empty);
    show(true);
    expect(await screen.findByText("Waiting for scanner heartbeat")).toBeInTheDocument();
  });
  it("renders a sign-in state without fetching scanner data for an anonymous visitor", async () => {
    vi.mocked(fetchScannerSession).mockResolvedValue(null);
    show();
    expect(
      await screen.findByRole("button", { name: "Sign in with owner wallet" })
    ).toBeInTheDocument();
    expect(fetchScannerSummary).not.toHaveBeenCalled();
    expect(screen.queryByText("Execution ledger")).not.toBeInTheDocument();
  });

  it("denies another admin without fetching sensitive activity", async () => {
    vi.mocked(fetchScannerSession).mockRejectedValue(new AdminApiError("Owner access only", 403));
    show();
    expect(await screen.findByText("This console belongs to the owner")).toBeInTheDocument();
    expect(fetchScannerSummary).not.toHaveBeenCalled();
  });

  it("shows a useful empty state for an authenticated owner without telemetry", async () => {
    vi.mocked(fetchScannerSession).mockResolvedValue(ownerSession());
    vi.mocked(fetchScannerSummary).mockResolvedValue(empty);
    show();
    expect(await screen.findByText("Waiting for scanner heartbeat")).toBeInTheDocument();
    expect(
      screen.getByText(/Opening this console never starts a second scanner/)
    ).toBeInTheDocument();
  });

  it("labels stale telemetry and reported proceeds without inventing net profit", async () => {
    const data = activity();
    data.receivedAt = new Date(Date.now() - 60_000).toISOString();
    vi.mocked(fetchScannerSession).mockResolvedValue(ownerSession());
    vi.mocked(fetchScannerSummary).mockResolvedValue(data);
    show();
    expect(await screen.findByText("Heartbeat stale")).toBeInTheDocument();
    expect(screen.getByText("$123.4568")).toBeInTheDocument();
    expect(screen.getByText("Before wallet gas costs")).toBeInTheDocument();
    expect(screen.getByText(/No heartbeat for 1 min/)).toBeInTheDocument();
    expect(screen.getByText("Last mode: live")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Last known route" })).toBeInTheDocument();
  });

  it("accounts for unsettled sends using run counters and puts the ledger before route estimates", async () => {
    const data = activity();
    data.snapshot!.counters.sent = 4;
    data.snapshot!.counters.confirmed = 1;
    data.snapshot!.counters.reverted = 1;
    vi.mocked(fetchScannerSession).mockResolvedValue(ownerSession());
    vi.mocked(fetchScannerSummary).mockResolvedValue(data);
    show();
    const outcomes = await screen.findByRole("region", { name: "Execution outcomes" });
    expect(within(outcomes).getByText("Not yet settled")).toBeInTheDocument();
    expect(within(outcomes).getByText("2")).toBeInTheDocument();
    expect(
      screen
        .getByRole("heading", { name: "Execution ledger" })
        .compareDocumentPosition(screen.getByRole("heading", { name: "Best reported route" })) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("labels negative route estimates and distinguishes unknown receipts from in-flight trades", async () => {
    const data = activity();
    data.snapshot!.bestRoute = {
      pair: "WETH/USDC",
      buyVenue: "Venue A",
      sellVenue: "Venue B",
      borrowUsdc: "50000000",
      grossUsdc: "10000",
      estimatedGasUsdc: "25000",
      estimatedNetUsdc: "-15000",
    };
    data.snapshot!.trades = [
      {
        hash: `0x${"1".repeat(64)}`,
        status: "unresolved",
        submittedAt: "2026-12-25T12:00:00.000Z",
        settledAt: null,
        pair: "WETH/USDC",
        buyVenue: "Venue A",
        sellVenue: "Venue B",
        borrowUsdc: "50000000",
        expectedNetUsdc: "100000",
        profitUsdc: null,
        executionFeeWei: null,
        l1FeeWei: null,
        gasCostUsdcEstimate: null,
        blockNumber: null,
      },
      {
        hash: `0x${"2".repeat(64)}`,
        status: "success",
        submittedAt: "2026-12-25T13:00:00.000Z",
        settledAt: "2026-12-25T13:00:01.000Z",
        pair: "EURC/USDC",
        buyVenue: "Venue C",
        sellVenue: "Venue D",
        borrowUsdc: "50000000",
        expectedNetUsdc: "200000",
        profitUsdc: "300000",
        executionFeeWei: "100000000000000",
        l1FeeWei: "1000000000000",
        gasCostUsdcEstimate: "12000",
        blockNumber: "1234",
      },
    ];
    vi.mocked(fetchScannerSession).mockResolvedValue(ownerSession());
    vi.mocked(fetchScannerSummary).mockResolvedValue(data);
    show();
    expect(await screen.findByText("Below break-even")).toBeInTheDocument();
    expect(screen.getByText("Estimated net")).toBeInTheDocument();
    expect(screen.getByText("Receipt not found")).toBeInTheDocument();
    expect(screen.getByText("0.000001 ETH L1")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Scrollable execution details" })).toHaveAttribute(
      "tabindex",
      "0"
    );
    expect(screen.getAllByText(/Dec 25, 2026/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Scroll horizontally/)).toBeInTheDocument();
  });

  it.each(["starting", "reconnecting", "stopped"] as const)(
    "identifies the %s lifecycle state without presenting it as current live activity",
    async (status) => {
      const data = activity();
      data.snapshot!.status = status;
      vi.mocked(fetchScannerSession).mockResolvedValue(ownerSession());
      vi.mocked(fetchScannerSummary).mockResolvedValue(data);
      show();
      expect(await screen.findByText("Last mode: live")).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "Last known route" })).toBeInTheDocument();
      expect(screen.queryByText("Scanner connected")).not.toBeInTheDocument();
    }
  );

  it("renders the engine's full route, actual loan units, bids and loss limits", async () => {
    const data = activity();
    const snapshot = data.snapshot!;
    snapshot.source = "arb-engine.mjs";
    snapshot.counters.reportedProfitUsdc = "-25000";
    snapshot.engine = { pools: 213, loops: 45, priceUpdates: 678, currentBidShareBps: 6500 };
    snapshot.limits = {
      ...snapshot.limits,
      kind: "netLoss",
      maxBidUsdc: "500000",
      initialBidShareBps: 5000,
    };
    const routeFields = {
      pair: "WETH/USDC",
      buyVenue: "Venue A",
      sellVenue: "Venue C",
      borrowUsdc: "150000000",
      path: ["WETH", "USDC", "cbBTC", "WETH"],
      venues: ["Venue A", "Venue B", "Venue C"],
      loanAsset: "WETH",
      loanAmount: "100000000000000000",
      loanDecimals: 18,
      estimatedBidUsdc: "100000",
      estimatedSlackUsdc: "10000",
    };
    snapshot.bestRoute = {
      ...routeFields,
      grossUsdc: "200000",
      estimatedGasUsdc: "120000",
      estimatedNetUsdc: "70000",
    };
    snapshot.trades = [
      {
        ...routeFields,
        hash: `0x${"3".repeat(64)}`,
        status: "success",
        submittedAt: new Date().toISOString(),
        settledAt: new Date().toISOString(),
        expectedNetUsdc: "80000",
        profitUsdc: "-25000",
        executionFeeWei: null,
        l1FeeWei: null,
        gasCostUsdcEstimate: null,
        blockNumber: "1234",
      },
    ];
    vi.mocked(fetchScannerSession).mockResolvedValue(ownerSession());
    vi.mocked(fetchScannerSummary).mockResolvedValue(data);
    show();
    expect(await screen.findAllByText("arb-engine.mjs")).toHaveLength(2);
    expect(screen.getAllByText("WETH → USDC → cbBTC → WETH")).toHaveLength(2);
    expect(screen.getByText("Venue A → Venue B → Venue C")).toBeInTheDocument();
    expect(screen.getByText("Leg 3")).toBeInTheDocument();
    expect(screen.getAllByText("0.1 WETH")).toHaveLength(2);
    expect(screen.getByText(/USD equivalent \(estimate\)/)).toBeInTheDocument();
    expect(screen.getAllByText("Estimated bid")).toHaveLength(2);
    expect(screen.getByText("− Reserved route slack")).toBeInTheDocument();
    expect(screen.getByText("− Estimated gas + bid")).toBeInTheDocument();
    expect(screen.getByText("Net loss limit (estimate)")).toBeInTheDocument();
    expect(screen.queryByText("Gas threshold")).not.toBeInTheDocument();
    expect(screen.getByText("HTTP poll delay")).toBeInTheDocument();
    expect(screen.getByText("Maximum search size (USD estimate)")).toBeInTheDocument();
    expect(screen.queryByText("Borrow sizes")).not.toBeInTheDocument();
    expect(screen.getByText("Current bid share")).toBeInTheDocument();
    expect(screen.getByText("65%")).toBeInTheDocument();
    expect(screen.getAllByText("−$0.025")).toHaveLength(2);
  });

  it("removes private data immediately when a summary refresh loses authorization", async () => {
    vi.mocked(fetchScannerSession).mockResolvedValue(ownerSession());
    vi.mocked(fetchScannerSummary)
      .mockResolvedValueOnce(activity())
      .mockRejectedValue(new AdminApiError("Session expired", 401));
    show();
    expect(await screen.findByText("$123.4568")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(screen.queryByText("$123.4568")).not.toBeInTheDocument());
    expect(
      await screen.findByRole("button", { name: "Sign in with owner wallet" })
    ).toBeInTheDocument();
    expect(
      client
        .getQueriesData({ queryKey: [...SCANNER_QUERY_KEY, "summary"] })
        .every(([, data]) => data === undefined)
    ).toBe(true);
  });

  it("clears private content before an asynchronous logout completes", async () => {
    vi.mocked(fetchScannerSession).mockResolvedValue(ownerSession());
    vi.mocked(fetchScannerSummary).mockResolvedValue(activity());
    vi.mocked(signOutAdmin).mockImplementation(() => new Promise(() => {}));
    show();
    expect(await screen.findByText("$123.4568")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(screen.queryByText("$123.4568")).not.toBeInTheDocument());
  });
});
