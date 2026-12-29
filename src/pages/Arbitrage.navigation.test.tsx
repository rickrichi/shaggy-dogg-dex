import { Route, Routes, useLocation, useNavigate } from "react-router-dom";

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
const scannerAccess = vi.hoisted(() => ({ owner: false }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey?: readonly string[] }) =>
    scannerAccess.owner && queryKey?.[0] === "private-arb-scanner"
      ? {
          data: {
            address: "0x9dc0a2e92cc1f08050d2c5f560a45229ccf47c98",
            expiresAt: Date.now() + 60_000,
          },
        }
      : {},
}));
vi.mock("@/hooks/useCeFiArbStream", () => ({ useCeFiArbStream: () => ({ snapshot: null }) }));
vi.mock("@/lib/amm/bot-market-snapshot", async (original) => ({
  ...(await original<typeof import("@/lib/amm/bot-market-snapshot")>()),
  fetchLiveBotQuotes: async () => null,
}));
vi.mock("@/lib/amm/profitability-forensics", async (original) => ({
  ...(await original<typeof import("@/lib/amm/profitability-forensics")>()),
  fetchForensicScanContext: async () => {
    throw new Error("Navigation test does not access live RPC.");
  },
}));
vi.mock("@/components/arbitrage/RecentWinners", () => ({ RecentWinners: () => null }));
vi.mock("@/components/launchpad/LaunchpadNav", () => ({ LaunchpadNav: () => null }));
vi.mock("@/components/arbitrage/PairMatrix100", () => ({
  PAIR_MATRIX_DATA: [],
  PairMatrix100: ({ onSelectPair }: { onSelectPair: (symbol: string) => void }) => (
    <button onClick={() => onSelectPair("BTC/USDC")}>Load BTC/USDC pair</button>
  ),
}));
vi.mock("@/components/arbitrage/CeDeFiStudio", () => ({
  CeDeFiStudio: ({
    initialSymbol,
    onSelectSymbol,
  }: {
    initialSymbol: string;
    onSelectSymbol: (symbol: string) => void;
  }) => (
    <div>
      <p>Order books for {initialSymbol}</p>
      <button onClick={() => onSelectSymbol("SOL/USDT")}>Choose SOL/USDT</button>
    </div>
  ),
}));
vi.mock("@/components/arbitrage/LiveDeskTab", () => ({
  LiveDeskTab: () => <p>Live desk panel loaded</p>,
}));

function LocationProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="route">
        {location.pathname}
        {location.search}
      </output>
      <button onClick={() => navigate(-1)}>Browser Back</button>
      <button onClick={() => navigate(1)}>Browser Forward</button>
    </>
  );
}
function show(path = "/arbitrage/matrix") {
  window.history.replaceState(null, "", path);
  render(
    <AppRouter>
      <LocationProbe />
      <Routes>
        {[
          "/arbitrage",
          "/arbitrage/:tab",
          "/arbitrage/:tab/:symbol",
          "/launchpad/arbitrage",
          "/launchpad/arbitrage/:tab",
          "/launchpad/arbitrage/:tab/:symbol",
        ].map((path) => (
          <Route key={path} path={path} element={<Arbitrage />} />
        ))}
      </Routes>
    </AppRouter>
  );
}
function clickTab(name: RegExp) {
  const tab = screen.getByRole("tab", { name });
  fireEvent.mouseDown(tab, { button: 0, ctrlKey: false });
  fireEvent.click(tab);
}
beforeEach(() => {
  scannerAccess.owner = false;
  window.scrollTo = vi.fn();
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
});
afterEach(() => vi.unstubAllGlobals());

describe("Arbitrage tab navigation", () => {
  it("keeps every website strategy available independently of the private local engine", async () => {
    show();
    expect(screen.queryByRole("tab", { name: /Private console/ })).not.toBeInTheDocument();
    const tabs: Array<[RegExp, string, RegExp]> = [
      [/CeDeFi L2 Books/, "/arbitrage/cedefi/ETH-USD", /CeDeFi L2 Scanner: ETH\/USD/],
      [/AI Auto-Pilot/, "/arbitrage/autopilot", /AI Autonomous Arbitrage Auto-Pilot/],
      [/1\. Triangular/, "/arbitrage/triangular", /3-Way Triangular Arbitrage Solver/],
      [/2\. Cross-DEX/, "/arbitrage/cross-dex", /Cross-DEX/],
      [/3\. Flash Loans/, "/arbitrage/flash-loans", /Flash/],
      [/Live Desk/, "/arbitrage/live-desk", /Live/],
      [/4\. Console/, "/arbitrage/console", /Console/],
      [/Pair Matrix/, "/arbitrage/matrix", /Spot Arbitrage Pair Matrix/],
    ];
    for (const [name, path, heading] of tabs) {
      clickTab(name);
      await waitFor(() => expect(screen.getByTestId("route")).toHaveTextContent(path));
      await waitFor(() =>
        expect(screen.getByRole("tab", { name })).toHaveAttribute("aria-selected", "true")
      );
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(heading);
      expect(screen.getByRole("tabpanel")).toHaveAccessibleName(name);
    }
  });

  it("adds a separate local-engine console link for a verified owner without replacing Auto-Pilot", () => {
    scannerAccess.owner = true;
    show();
    expect(screen.getByRole("link", { name: /Local engine/ })).toHaveAttribute("href", "/arbitrage/bot");
    expect(screen.getByRole("tab", { name: /AI Auto-Pilot/ })).toBeInTheDocument();
  });

  it("loads deep-linked pairs, updates selected pairs, and follows browser Back and Forward", async () => {
    show("/arbitrage/cedefi/ETH-USD");
    expect(await screen.findByText("Order books for ETH/USD")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Choose SOL/USDT" }));
    await screen.findByText("Order books for SOL/USDT");
    expect(screen.getByTestId("route")).toHaveTextContent("/arbitrage/cedefi/SOL-USDT");
    fireEvent.click(screen.getByRole("button", { name: "Browser Back" }));
    await screen.findByText("Order books for ETH/USD");
    fireEvent.click(screen.getByRole("button", { name: "Browser Forward" }));
    await screen.findByText("Order books for SOL/USDT");
  });

  it("opens the selected matrix pair under the launchpad route prefix", async () => {
    show("/launchpad/arbitrage/matrix");
    fireEvent.click(screen.getByRole("button", { name: "Load BTC/USDC pair" }));
    await screen.findByText("Order books for BTC/USDC");
    expect(screen.getByTestId("route")).toHaveTextContent("/launchpad/arbitrage/cedefi/BTC-USDC");
  });
});
