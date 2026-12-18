import { Route, Routes } from "react-router-dom";

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { parseEther } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppRouter } from "@/components/AppRouter";

import Arbitrage from "./Arbitrage";

import type { AtomicSpreadLoan } from "@/lib/amm/flash-routes";

const liveAtomicSpread = vi.fn<() => Promise<AtomicSpreadLoan | null>>();
const canonicalBlock = vi.hoisted(() => vi.fn());
const wallet = vi.hoisted(() => ({ connected: false, write: vi.fn(), simulate: vi.fn() }));

vi.mock("viem", async (original) => {
  const actual = await original<typeof import("viem")>();
  return {
    ...actual,
    createPublicClient: (options: Parameters<typeof actual.createPublicClient>[0]) => ({
      ...actual.createPublicClient(options),
      getBlock: () => canonicalBlock(),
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
  useAccount: () => ({
    address: wallet.connected ? "0x9dC0a2E92cC1f08050D2c5F560A45229CcF47C98" : undefined,
    isConnected: wallet.connected,
    chainId: 8453,
  }),
  useSwitchChain: () => ({}),
  useWriteContract: () => ({ writeContractAsync: wallet.write }),
  usePublicClient: () => (wallet.connected ? { simulateContract: wallet.simulate } : undefined),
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
  feeCheckedFlashArgs: async () => [],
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
  wallet.connected = false;
  wallet.write.mockReset();
  wallet.simulate.mockReset();
  canonicalBlock.mockResolvedValue({
    number: 123n,
    hash: `0x${"11".repeat(32)}`,
    timestamp: BigInt(Math.floor(Date.now() / 1000)),
  });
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

it.each(["pause", "change target"])(
  "discards an in-flight positive result after %s",
  async (action) => {
    let release!: (block: unknown) => void;
    canonicalBlock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        })
    );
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
    await waitFor(() => expect(canonicalBlock).toHaveBeenCalled());
    if (action === "pause")
      fireEvent.click(screen.getByRole("button", { name: /PAUSE AI AUTO-PILOT/ }));
    else
      fireEvent.change(screen.getByRole("spinbutton", { name: "Min Net Profit Target (USD)" }), {
        target: { value: "1000" },
      });
    await act(async () => {
      release({
        number: 123n,
        hash: `0x${"11".repeat(32)}`,
        timestamp: BigInt(Math.floor(Date.now() / 1000)),
      });
    });
    expect(screen.queryByText(/OPPORTUNITY QUALIFIED:.*Cross-DEX/)).toBeNull();
  }
);

it("does not request a wallet signature if paused during final execution simulation", async () => {
  wallet.connected = true;
  let release!: (result: unknown) => void;
  wallet.simulate.mockImplementation(
    () =>
      new Promise((resolve) => {
        release = resolve;
      })
  );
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
  fireEvent.click(document.getElementById("autoSubmit")!);
  await waitFor(() => expect(wallet.simulate).toHaveBeenCalled(), { timeout: 5000 });
  fireEvent.click(screen.getByRole("button", { name: /PAUSE AI AUTO-PILOT/ }));
  await act(async () => {
    release({ request: {} });
  });
  expect(wallet.write).not.toHaveBeenCalled();
  expect(screen.getByText(/stopped or settings changed before wallet signing/)).toBeInTheDocument();
});
