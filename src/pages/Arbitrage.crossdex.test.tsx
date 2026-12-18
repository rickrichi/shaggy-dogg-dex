import { Route, Routes } from "react-router-dom";

import { render, screen, waitFor } from "@testing-library/react";
import { parseEther } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppRouter } from "@/components/AppRouter";

import Arbitrage from "./Arbitrage";

import type { AtomicSpreadLoan } from "@/lib/amm/flash-routes";

const liveAtomicSpread = vi.fn<() => Promise<AtomicSpreadLoan | null>>();

vi.mock("viem", async (original) => {
  const actual = await original<typeof import("viem")>();
  return {
    ...actual,
    createPublicClient: (options: Parameters<typeof actual.createPublicClient>[0]) => ({
      ...actual.createPublicClient(options),
      getBlock: async () => ({
        number: 123n,
        hash: `0x${"11".repeat(32)}`,
        timestamp: BigInt(Math.floor(Date.now() / 1000)),
      }),
    }),
  };
});
vi.mock("@/lib/amm/profitability-forensics", async (original) => ({
  ...(await original<typeof import("@/lib/amm/profitability-forensics")>()),
  fetchForensicScanContext: async () => ({
    client: { multicall: async () => [], readContract: async () => 5n },
    blockNumber: 123n,
    blockHash: `0x${"11".repeat(32)}`,
    blockTimestamp: BigInt(Math.floor(Date.now() / 1000)),
    ethUsd: 2000,
    usdcUsd: 1,
    gasPriceWei: 6000000n,
  }),
}));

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
  useCeFiArbStream: () => ({ snapshot: null, venues: [] }),
}));
vi.mock("@/lib/amm/bot-market-snapshot", async (original) => ({
  ...(await original<typeof import("@/lib/amm/bot-market-snapshot")>()),
  fetchLiveBotQuotes: async () => null,
}));
vi.mock("@/lib/amm/flash-routes", async (original) => ({
  ...(await original<typeof import("@/lib/amm/flash-routes")>()),
  liveAtomicSpread: () => liveAtomicSpread(),
}));
vi.mock("@/components/launchpad/LaunchpadNav", () => ({ LaunchpadNav: () => null }));
vi.mock("@/components/arbitrage/PairMatrix100", () => ({
  PAIR_MATRIX_DATA: [],
  PairMatrix100: () => null,
}));
vi.mock("@/components/arbitrage/CeDeFiStudio", () => ({ CeDeFiStudio: () => null }));
vi.mock("@/components/arbitrage/LiveDeskTab", () => ({ LiveDeskTab: () => null }));

function showTab(tab: string) {
  window.history.replaceState(null, "", `/arbitrage/${tab}`);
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
  liveAtomicSpread.mockReset();
  const stored: Record<string, string> = {};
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

describe("Cross-DEX tab atomic route", () => {
  it("names the Aerodrome CL pool the atomic route would use and its result before gas", async () => {
    liveAtomicSpread.mockResolvedValue({
      sellVenue: "AERODROME_CL",
      buyVenue: "UNISWAP",
      uniswapFee: 500,
      aerodromeTickSpacing: 100,
      usdcMid: 4_780_000_000n,
      wethOut: parseEther("1.998"),
      principal: parseEther("2"),
      premium: parseEther("0.001"),
    });
    showTab("dualpool");
    const panel = await screen.findByTestId("atomic-route");
    await waitFor(() => expect(panel).toHaveTextContent("Aerodrome CL (tick spacing 100)"));
    expect(panel).toHaveTextContent("buy back on Uniswap V3 0.05%");
    expect(panel).toHaveTextContent("Returns 1.998000 WETH vs 2.001000 owed");
    expect(panel).toHaveTextContent("-0.003000 WETH before gas");
  });

  it("says so when no route quotes", async () => {
    liveAtomicSpread.mockResolvedValue(null);
    showTab("dualpool");
    const panel = await screen.findByTestId("atomic-route");
    await waitFor(() => expect(panel).toHaveTextContent("No atomic quote for this size."));
  });

  it("does not quote while another tab is open", async () => {
    liveAtomicSpread.mockResolvedValue(null);
    showTab("triangular");
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(liveAtomicSpread).not.toHaveBeenCalled();
  });
});

it("evaluates a valid Cross-DEX quote when triangular quotes are unavailable", async () => {
  liveAtomicSpread.mockResolvedValue({
    sellVenue: "AERODROME_CL",
    buyVenue: "UNISWAP",
    uniswapFee: 500,
    aerodromeTickSpacing: 100,
    usdcMid: 2000000000n,
    wethOut: parseEther("1.02"),
    principal: parseEther("1"),
    premium: parseEther("0.0005"),
  });
  showTab("autopilot");
  expect(
    await screen.findByText(/OPPORTUNITY QUALIFIED:.*Cross-DEX sell on Aerodrome CL/)
  ).toBeInTheDocument();
  expect(screen.queryByText(/No live Uniswap V3 \/ Aerodrome quote this tick/)).toBeNull();
});
