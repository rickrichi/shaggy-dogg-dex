import { Route, Routes } from "react-router-dom";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppRouter } from "@/components/AppRouter";

import Arbitrage from "./Arbitrage";

vi.mock("wagmi", () => ({
  useAccount: () => ({ address: undefined, isConnected: false, chainId: 8453 }),
  useSwitchChain: () => ({}),
  useWriteContract: () => ({}),
  usePublicClient: () => undefined,
  useWalletClient: () => ({}),
  useBlockNumber: () => ({}),
  useGasPrice: () => ({}),
}));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({}) }));
vi.mock("@/hooks/useCeFiArbStream", () => ({
  useCeFiArbStream: () => ({
    snapshot: null,
    venues: [
      { exchange: "kraken", symbol: "BTC/USD", status: "live" },
      { exchange: "binanceus", symbol: "BTC/USDT", status: "live" },
      { exchange: "coinbase", symbol: "BTC/USD", status: "live" },
      { exchange: "gemini", symbol: "BTC/USD", status: "error" },
    ],
  }),
}));
vi.mock("@/lib/amm/bot-market-snapshot", async (original) => ({
  ...(await original<typeof import("@/lib/amm/bot-market-snapshot")>()),
  fetchLiveBotQuotes: async () => null,
}));
vi.mock("@/lib/amm/profitability-forensics", async (original) => ({
  ...(await original<typeof import("@/lib/amm/profitability-forensics")>()),
  fetchForensicScanContext: async () => {
    throw new Error("Auto-pilot test does not access live RPC.");
  },
}));
vi.mock("@/components/launchpad/LaunchpadNav", () => ({ LaunchpadNav: () => null }));
vi.mock("@/components/arbitrage/PairMatrix100", () => ({
  PAIR_MATRIX_DATA: [
    { symbol: "BTC/USD", baseAsset: "BTC", quoteAsset: "USD", minNetEdgePct: "0.08%" },
    { symbol: "ETH/USD", baseAsset: "ETH", quoteAsset: "USD", minNetEdgePct: "0.25%" },
    { symbol: "ETH/USDC", baseAsset: "ETH", quoteAsset: "USDC", minNetEdgePct: "0.40%" },
  ],
  PairMatrix100: () => null,
}));
vi.mock("@/components/arbitrage/CeDeFiStudio", () => ({ CeDeFiStudio: () => null }));
vi.mock("@/components/arbitrage/LiveDeskTab", () => ({ LiveDeskTab: () => null }));

// The page's project router: the build's VITE_ATOMIC_ROUTER_ADDRESS, else the deployed default.
const PROJECT_ROUTER =
  (import.meta.env.VITE_ATOMIC_ROUTER_ADDRESS as string | undefined) ||
  "0xdF77eBFB6e0468aE4e94b13Fc9881427B82178Fd";
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const BROWSER_ROUTER = "0xf58f000000000000000000000000000000009396";
let stored: Record<string, string>;

function showAutopilot() {
  window.history.replaceState(null, "", "/arbitrage/autopilot");
  render(
    <AppRouter>
      <Routes>
        <Route path="/arbitrage/:tab" element={<Arbitrage />} />
      </Routes>
    </AppRouter>
  );
}

beforeEach(() => {
  window.scrollTo = vi.fn();
  stored = {};
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored[key] ?? null,
    setItem: (key: string, value: string) => {
      stored[key] = value;
    },
    removeItem: (key: string) => {
      delete stored[key];
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("auto-pilot page copy matches what the code does", () => {
  it("describes Sleep Mode as paper alerts and leaves it off by default", () => {
    showAutopilot();
    expect(screen.getByText(/Sleep Mode: Paper Alerts/)).toBeInTheDocument();
    expect(screen.getByText(/It never\s+places an order/)).toBeInTheDocument();
    expect(screen.queryByText(/snatches|Locks equity|deposits it directly/i)).toBeNull();
    expect(document.getElementById("sleepMode")).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByText(/SLEEP ALERTS: ON/)).toBeNull();
    expect(screen.queryByText(/background AI agent/)).toBeNull();
  });

  it("states the real scan interval once running", async () => {
    showAutopilot(); // the auto-pilot route starts scanning on its own
    expect(screen.getByRole("button", { name: /PAUSE AI AUTO-PILOT/ })).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByText("Scan starts every 2.8s unless the last is still running")
      ).toBeInTheDocument()
    );
    expect(screen.queryByText(/every 3\.5s/)).toBeNull();
    expect(screen.getByText("Scans started this session")).toBeInTheDocument();
  });

  it("names only exchanges with live books and counts only USD-quoted pairs", () => {
    showAutopilot();
    expect(screen.getByText("4. Spot Matrix (CeDeFi)")).toBeInTheDocument();
    const label = screen.getByText(/USD-quoted pairs can qualify/);
    expect(label).toHaveTextContent(
      "2 USD-quoted pairs can qualify (of 3) · Binance.US • Coinbase • Kraken · 0.08%–0.25% net-edge hurdles"
    );
    expect(label).not.toHaveTextContent(/Bybit|Gemini|Binance •/);
  });

  it("calls slippage an output tolerance, not an impact cap", () => {
    showAutopilot();
    expect(screen.getByText("0.2% below the quote; not a price-impact cap")).toBeInTheDocument();
    expect(screen.queryByText(/max impact/)).toBeNull();
  });
});

describe("router source", () => {
  it("does not flag the project router", () => {
    showAutopilot();
    expect(screen.queryByText(/this browser only/)).toBeNull();
  });

  it("flags a router saved in this browser and can switch back to the project router", () => {
    stored.shaggy_dogg_atomic_router = BROWSER_ROUTER;
    showAutopilot();
    expect(screen.getByText("(this browser only, not the project router)")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: new RegExp(short(BROWSER_ROUTER)) })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Use project router" }));
    expect(stored.shaggy_dogg_atomic_router).toBeUndefined();
    expect(screen.queryByText(/this browser only/)).toBeNull();
    expect(screen.getByRole("link", { name: new RegExp(short(PROJECT_ROUTER)) })).toHaveAttribute(
      "href",
      `https://basescan.org/address/${PROJECT_ROUTER}`
    );
  });
});
