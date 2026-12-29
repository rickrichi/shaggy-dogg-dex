import { Route, Routes } from "react-router-dom";

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { decodeFunctionData, parseEther } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppRouter } from "@/components/AppRouter";
import { AERODROME_CL_SWAP_ROUTER_ABI, UNISWAP_V3_SWAP_ROUTER_02_ABI } from "@/config/abis";

import Arbitrage from "./Arbitrage";

import type { AtomicSpreadLoan } from "@/lib/amm/flash-routes";

const liveAtomicSpread = vi.fn<() => Promise<AtomicSpreadLoan | null>>();
const liveSizedSpread = vi.fn<(...args: unknown[]) => Promise<AtomicSpreadLoan | null>>();
const canonicalBlock = vi.hoisted(() => vi.fn());
const wallet = vi.hoisted(() => ({ connected: false, write: vi.fn(), simulate: vi.fn() }));

vi.mock("@/lib/amm/trade-guards", async (original) => ({
  ...(await original<typeof import("@/lib/amm/trade-guards")>()),
  checkTrade: async () => ({ hold: null, usdcUsd: 1, balanceWei: 10n ** 18n }),
}));
vi.mock("viem", async (original) => {
  const actual = await original<typeof import("viem")>();
  return {
    ...actual,
    createPublicClient: (options: Parameters<typeof actual.createPublicClient>[0]) => ({
      ...actual.createPublicClient(options),
      getBlock: () => canonicalBlock(),
      getBlockNumber: async () => 123n,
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

// The router's own setting, read from the chain in the app.
vi.mock("@/lib/amm/loan-pool", () => ({
  routerLoanPool: async (_client: unknown, _router: string, pools: { aavePool: string }) => ({
    address: pools.aavePool,
    lender: "Aave",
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
  usePublicClient: () =>
    wallet.connected
      ? {
          simulateContract: wallet.simulate,
          readContract: async () => 0n, // no USDC allowance yet
          waitForTransactionReceipt: async () => ({ status: "success" }),
        }
      : undefined,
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
vi.mock("@/lib/amm/spread-sizing", () => ({
  liveSizedSpread: (...args: unknown[]) => liveSizedSpread(...args),
}));
vi.mock("@/lib/amm/flash-routes", async (original) => ({
  ...(await original<typeof import("@/lib/amm/flash-routes")>()),
  liveAtomicSpread: () => liveAtomicSpread(),
  feeCheckedFlashArgs: async () => [],
}));
const legs = vi.hoisted(() => ({ quote: vi.fn(), fee: vi.fn() }));
vi.mock("@/lib/amm/cross-dex-legs", async (original) => ({
  ...(await original<typeof import("@/lib/amm/cross-dex-legs")>()),
  quoteSpreadLeg: (...args: unknown[]) => legs.quote(...args),
  readSpreadLegFeeRate: (...args: unknown[]) => legs.fee(...args),
}));
vi.mock("@/components/arbitrage/RecentWinners", () => ({ RecentWinners: () => null }));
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
  // The Auto-Pilot's sized scan finds whatever each test's spread quote is.
  liveSizedSpread.mockReset();
  liveSizedSpread.mockImplementation(() => liveAtomicSpread());
  legs.quote.mockReset();
  legs.fee.mockReset();
  // Live pool fees: Uniswap 0.05% on the sell side, Aerodrome CL 0.0177% on the buy side.
  legs.fee.mockImplementation(async (...args: unknown[]) =>
    args[3] === "SELL" ? 0.0005 : 0.000177
  );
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

  it("prices the round trip from the live quote and points both buttons at its pools", async () => {
    liveAtomicSpread.mockResolvedValue({
      sellVenue: "UNISWAP",
      buyVenue: "AERODROME_CL",
      uniswapFee: 500,
      aerodromeTickSpacing: 100,
      usdcMid: 2_877_977_996n,
      wethOut: parseEther("1.995"),
      principal: parseEther("2"),
      premium: parseEther("0.001"),
    });
    showTab("dualpool");
    const trip = await screen.findByTestId("live-round-trip");
    expect(trip).toHaveTextContent("Sell on Uniswap V3 0.05%:2877.98 USDC");
    expect(trip).toHaveTextContent("Buy back on Aerodrome CL (tick spacing 100):1.995000 ETH");
    // 2 - 1.995 = -0.005 ETH at 1,438.99 USDC per ETH, plus the 1.44 USDC leg 2 leaves unspent.
    expect(trip).toHaveTextContent("ETH back vs sold:-0.005000 ETH");
    expect(trip).toHaveTextContent("USDC kept (0.05% buffer):+1.44 USDC");
    expect(trip).toHaveTextContent("Net Before Gas:-$5.76");
    expect(trip).toHaveTextContent("block #123");
    expect(screen.getByText("⚠️ SPREAD BELOW PROFIT THRESHOLD")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "⚡ Leg 1: Sell 2 ETH → USDC on Uniswap V3 0.05%" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "⚡ Leg 2: Buy ETH with USDC on Aerodrome CL (tick spacing 100)",
      })
    ).toBeInTheDocument();
    // The what-if model starts from the same round trip, in the same direction, and agrees with it.
    const model = await screen.findByTestId("what-if-model");
    await waitFor(() => expect(model).toHaveTextContent("Sell on Uniswap at:$1439.71"));
    expect(model).toHaveTextContent("Buy back on Aerodrome at:$1441.62");
    expect(model).toHaveTextContent("Pool fees (0.0500% / 0.0177%)");
    expect(model).toHaveTextContent(/Modelled net:-\$5\.7\d/);
    expect(screen.getByLabelText("Uniswap V3 Price ($)")).toHaveValue(1439.71);
    expect(screen.getByLabelText("Aerodrome Price ($)")).toHaveValue(1441.62);
    // Typing a better buy price shows what it would take; nothing trades from it.
    fireEvent.change(screen.getByLabelText("Aerodrome Price ($)"), { target: { value: "1430" } });
    expect(model).toHaveTextContent(/Modelled net:\+\$1\d\.\d\d/);
  });

  it("refills the what-if model when a refresh picks different pools", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      liveAtomicSpread.mockResolvedValueOnce({
        sellVenue: "AERODROME_CL",
        buyVenue: "UNISWAP",
        uniswapFee: 3000,
        aerodromeTickSpacing: 100,
        usdcMid: 2_868_330_000n,
        wethOut: parseEther("1.99"),
        principal: parseEther("2"),
        premium: parseEther("0.001"),
      });
      liveAtomicSpread.mockResolvedValue({
        sellVenue: "AERODROME_CL",
        buyVenue: "UNISWAP",
        uniswapFee: 500,
        aerodromeTickSpacing: 100,
        usdcMid: 2_868_330_000n,
        wethOut: parseEther("1.995493"),
        principal: parseEther("2"),
        premium: parseEther("0.001"),
      });
      legs.fee.mockImplementation(async (...args: unknown[]) => {
        const quote = args[2] as { uniswapFee: number };
        return args[3] === "SELL" ? 0.000247 : quote.uniswapFee / 1_000_000;
      });
      showTab("dualpool");
      const model = await screen.findByTestId("what-if-model");
      await waitFor(() => expect(model).toHaveTextContent("Pool fees (0.0247% / 0.3000%)"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000);
      });
      await waitFor(() => expect(model).toHaveTextContent("Pool fees (0.0247% / 0.0500%)"));
      // Refilled from the new quote, the model agrees with the live box again.
      const trip = screen.getByTestId("live-round-trip");
      const liveNet = /Net Before Gas:-\$(\d+\.\d\d)/.exec(trip.textContent ?? "")?.[1];
      const modelNet = /Modelled net:-\$(\d+\.\d\d)/.exec(model.textContent ?? "")?.[1];
      expect(Math.abs(Number(modelNet) - Number(liveNet))).toBeLessThan(0.1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("follows the live direction when Aerodrome pays more", async () => {
    liveAtomicSpread.mockResolvedValue({
      sellVenue: "AERODROME_CL",
      buyVenue: "UNISWAP",
      uniswapFee: 500,
      aerodromeTickSpacing: 100,
      usdcMid: 2_900_000_000n,
      wethOut: parseEther("2.004"),
      principal: parseEther("2"),
      premium: parseEther("0.001"),
    });
    showTab("dualpool");
    await screen.findByTestId("live-round-trip");
    expect(
      screen.getByText("🛒 SELL ON AERODROME CL (TICK SPACING 100) ➔ BUY ON UNISWAP V3 0.05%")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "⚡ Leg 1: Sell 2 ETH → USDC on Aerodrome CL (tick spacing 100)",
      })
    ).toBeInTheDocument();
  });

  it("sends leg 1 on the quoted pool with a minimum from the click-time quote, not the typed price", async () => {
    wallet.connected = true;
    wallet.simulate.mockResolvedValue({ request: {} });
    wallet.write.mockResolvedValue(`0x${"33".repeat(32)}`);
    liveAtomicSpread.mockResolvedValue({
      sellVenue: "AERODROME_CL",
      buyVenue: "UNISWAP",
      uniswapFee: 500,
      aerodromeTickSpacing: 100,
      usdcMid: 2_900_000_000n,
      wethOut: parseEther("2.004"),
      principal: parseEther("2"),
      premium: parseEther("0.001"),
    });
    legs.quote.mockResolvedValue(2_870_000_000n); // the pool at click time
    showTab("dualpool");
    await screen.findByTestId("live-round-trip");
    // A typed model price must not reach the trade.
    fireEvent.change(screen.getByLabelText("Aerodrome Price ($)"), { target: { value: "1000" } });
    fireEvent.click(screen.getByRole("button", { name: /Leg 1: Sell 2 ETH/ }));
    await waitFor(() => expect(wallet.write).toHaveBeenCalled());
    const call = wallet.write.mock.calls[0]?.[0] as {
      address: string;
      functionName: string;
      args: readonly [ReadonlyArray<`0x${string}`>];
      value: bigint;
    };
    expect(call.address).toBe("0xBE6D8f0d05cC4be24d5167a3eF062215bE6D18a5");
    expect(call.functionName).toBe("multicall");
    expect(call.value).toBe(parseEther("2"));
    const swap = decodeFunctionData({ abi: AERODROME_CL_SWAP_ROUTER_ABI, data: call.args[0][0]! });
    const params = swap.args?.[0] as { tickSpacing: number; amountOutMinimum: bigint };
    expect(params.tickSpacing).toBe(100);
    expect(params.amountOutMinimum).toBe((2_870_000_000n * 9_950n) / 10_000n);
  });

  it("sends leg 2 on Uniswap, spending what leg 1 returns now and unwrapping to ETH", async () => {
    wallet.connected = true;
    wallet.simulate.mockResolvedValue({ request: {} });
    wallet.write.mockResolvedValue(`0x${"33".repeat(32)}`);
    liveAtomicSpread.mockResolvedValue({
      sellVenue: "AERODROME_CL",
      buyVenue: "UNISWAP",
      uniswapFee: 500,
      aerodromeTickSpacing: 100,
      usdcMid: 2_900_000_000n,
      wethOut: parseEther("2.004"),
      principal: parseEther("2"),
      premium: parseEther("0.001"),
    });
    legs.quote.mockImplementation(async (...args: unknown[]) =>
      args[3] === "SELL" ? 2_870_000_000n : parseEther("1.99")
    );
    showTab("dualpool");
    await screen.findByTestId("live-round-trip");
    fireEvent.click(screen.getByRole("button", { name: /Leg 2: Buy ETH with USDC/ }));
    await waitFor(() => expect(wallet.write).toHaveBeenCalled());
    // A zero allowance means an exact approval to the swap's router first.
    await waitFor(() => expect(wallet.write).toHaveBeenCalledTimes(2));
    const approve = wallet.write.mock.calls[0]?.[0] as { functionName: string; args: unknown[] };
    expect(approve.functionName).toBe("approve");
    expect(approve.args).toEqual([
      "0x2626664c2603336E57B271c5C0b26F421741e481",
      (2_870_000_000n * 9_995n) / 10_000n,
    ]);
    const call = wallet.write.mock.calls.at(-1)?.[0] as {
      address: string;
      args: readonly [bigint, ReadonlyArray<`0x${string}`>];
      value?: bigint;
    };
    expect(call.address).toBe("0x2626664c2603336E57B271c5C0b26F421741e481");
    expect(call.value).toBeUndefined();
    const [swapData, unwrapData] = call.args[1];
    const swap = decodeFunctionData({ abi: UNISWAP_V3_SWAP_ROUTER_02_ABI, data: swapData! });
    const params = swap.args?.[0] as { amountIn: bigint; amountOutMinimum: bigint; fee: number };
    expect(params.fee).toBe(500);
    expect(params.amountIn).toBe((2_870_000_000n * 9_995n) / 10_000n);
    const unwrap = decodeFunctionData({ abi: UNISWAP_V3_SWAP_ROUTER_02_ABI, data: unwrapData! });
    expect(unwrap.functionName).toBe("unwrapWETH9");
    expect(unwrap.args?.[0]).toBe((parseEther("1.99") * 9_950n) / 10_000n);
  });

  it("sends nothing when the pool cannot quote at click time", async () => {
    wallet.connected = true;
    liveAtomicSpread.mockResolvedValue({
      sellVenue: "UNISWAP",
      buyVenue: "AERODROME_CL",
      uniswapFee: 500,
      aerodromeTickSpacing: 100,
      usdcMid: 2_877_977_996n,
      wethOut: parseEther("1.995"),
      principal: parseEther("2"),
      premium: parseEther("0.001"),
    });
    legs.quote.mockResolvedValue(null);
    showTab("dualpool");
    await screen.findByTestId("live-round-trip");
    fireEvent.click(screen.getByRole("button", { name: /Leg 1: Sell 2 ETH/ }));
    await waitFor(() => expect(legs.quote).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(wallet.simulate).not.toHaveBeenCalled();
    expect(wallet.write).not.toHaveBeenCalled();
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

it("scans Cross-DEX up to its own saved maximum and restores the settings on the next visit", async () => {
  liveAtomicSpread.mockResolvedValue(null);
  localStorage.setItem("shaggy_dogg_arbitrage:cross-dex-maximum", "40");
  localStorage.setItem("shaggy_dogg_arbitrage:min-profit", "1000");
  localStorage.setItem("shaggy_dogg_arbitrage:strategy-flash-loan", "false");
  showTab("autopilot");
  expect(screen.getByLabelText("Cross-DEX maximum borrow (WETH)")).toHaveValue(40);
  expect(screen.getByLabelText("Min Net Profit Target (USD)")).toHaveValue(1000);
  expect(document.getElementById("stratFlash")).toHaveAttribute("aria-checked", "false");
  await waitFor(() => expect(liveSizedSpread).toHaveBeenCalled());
  expect(liveSizedSpread.mock.calls[0]?.[3]).toBe(parseEther("40"));

  // Auto-Submit is never remembered.
  fireEvent.click(document.getElementById("autoSubmit")!);
  cleanup();
  showTab("autopilot");
  expect(document.getElementById("autoSubmit")).toHaveAttribute("aria-checked", "false");
});
