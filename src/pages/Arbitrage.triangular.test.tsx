import { Route, Routes } from "react-router-dom";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { parseEther } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppRouter } from "@/components/AppRouter";

import Arbitrage from "./Arbitrage";

const fixture = vi.hoisted(() => ({
  load: vi.fn(),
  write: vi.fn(),
  error: vi.fn(),
  balance: 10000000000000000n,
  queryBalance: undefined as bigint | undefined,
  output: "0.99",
}));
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
      getBalance: async () => fixture.balance,
      getBlock: async () => ({
        number: 123n,
        hash: `0x${"11".repeat(32)}`,
        timestamp: BigInt(Math.floor(Date.now() / 1000)),
      }),
      simulateContract: async (request: unknown) => ({ request }),
    }),
  };
});
vi.mock("@/lib/amm/gas-cost", async (original) => ({
  ...(await original<typeof import("@/lib/amm/gas-cost")>()),
  exactCallFeeWei: async () => 100n,
}));
vi.mock("sonner", () => ({
  toast: {
    loading: () => "tri-test",
    error: fixture.error,
    success: vi.fn(),
    dismiss: vi.fn(),
    info: vi.fn(),
  },
}));
vi.mock("wagmi", () => ({
  useAccount: () => ({
    address: "0x9dC0a2E92cC1f08050D2c5F560A45229CcF47C98",
    isConnected: true,
    chainId: 8453,
  }),
  useSwitchChain: () => ({}),
  useWriteContract: () => ({ writeContractAsync: fixture.write }),
  usePublicClient: () => undefined,
  useWalletClient: () => ({}),
  useBlockNumber: () => ({}),
  useGasPrice: () => ({}),
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey: unknown[] }) =>
    queryKey?.[0] === "triangular-native-balance" ? { data: fixture.queryBalance } : {},
}));
vi.mock("@/hooks/useCeFiArbStream", () => ({
  useCeFiArbStream: () => ({ snapshot: null, venues: [] }),
}));
vi.mock("@/lib/amm/bot-market-snapshot", async (original) => ({
  ...(await original<typeof import("@/lib/amm/bot-market-snapshot")>()),
  fetchLiveBotQuotes: async () => null,
}));
vi.mock("@/lib/amm/triangular-quote", async (original) => ({
  ...(await original<typeof import("@/lib/amm/triangular-quote")>()),
  loadTriangularSnapshot: (...args: unknown[]) => fixture.load(...args),
}));
vi.mock("@/components/arbitrage/RecentWinners", () => ({ RecentWinners: () => null }));
vi.mock("@/components/launchpad/LaunchpadNav", () => ({ LaunchpadNav: () => null }));
vi.mock("@/components/arbitrage/PairMatrix100", () => ({
  PAIR_MATRIX_DATA: [],
  PairMatrix100: () => null,
}));
vi.mock("@/components/arbitrage/CeDeFiStudio", () => ({ CeDeFiStudio: () => null }));
vi.mock("@/components/arbitrage/LiveDeskTab", () => ({ LiveDeskTab: () => null }));
function show() {
  window.history.replaceState(null, "", "/arbitrage/triangular");
  render(
    <AppRouter>
      <Routes>
        <Route path="/arbitrage/:tab" element={<Arbitrage />} />
      </Routes>
    </AppRouter>
  );
}
beforeEach(() => {
  fixture.queryBalance = undefined;
  fixture.error.mockReset();
  fixture.output = "0.99";
  fixture.write.mockReset();
  fixture.write.mockResolvedValue(`0x${"22".repeat(32)}`);
  fixture.balance = parseEther("0.01");
  fixture.load.mockReset();
  fixture.load.mockImplementation(async (_client, _pool, _venues, size: number) => {
    const principal = parseEther(String(size));
    const out = (principal * parseEther(fixture.output)) / parseEther("1");
    return {
      context: {
        blockNumber: 123n,
        blockHash: `0x${"11".repeat(32)}`,
        blockTimestamp: BigInt(Math.floor(Date.now() / 1000)),
        ethUsd: 2000,
        gasPriceWei: 6000000n,
      },
      quote: {
        quotedAtMs: Date.now(),
        tradeWeth: size,
        triangularTerminalWei: out,
        intermediateAmounts: [principal, 2000000000n, 2000000000n, out],
        wethUsdcPrice: 1999.123456,
        usdcMidRate: 1,
        midWethRate: 0.0005,
        midAsset: { symbol: "USDT" },
      },
    };
  });
  window.scrollTo = vi.fn();
  // These cover the tab's wallet funding; the flash loan default has its own file.
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (key.endsWith(":triangular-tab-funding") ? '"WALLET"' : null),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  });
});
afterEach(() => vi.unstubAllGlobals());
describe("triangular live panel", () => {
  it("quotes the entered size and displays full-path output without extra pool fees", async () => {
    show();
    expect(await screen.findByText("0.99000000 WETH")).toBeInTheDocument();
    expect(screen.getByText("-$0.0068 USD")).toBeInTheDocument();
    expect(screen.getByText(/Best live quote: 1 ETH at Base block #123/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Execute Live Triangular Cycle/ })).toBeDisabled();
    fireEvent.change(screen.getByRole("spinbutton", { name: "Maximum Capital (native ETH)" }), {
      target: { value: "2" },
    });
    await waitFor(() => expect(fixture.load.mock.calls.at(-1)?.[3]).toBe(2));
    expect(await screen.findByText("1.98000000 WETH")).toBeInTheDocument();
    expect(fixture.write).not.toHaveBeenCalled();
  });
  it("labels edited rates as a model and requires switching back to live quotes", async () => {
    fixture.output = "1.02";
    show();
    await screen.findByText(/Best live quote: 1 ETH/);
    fireEvent.change(screen.getByRole("spinbutton", { name: "Leg 1: WETH/USDC" }), {
      target: { value: "4000" },
    });
    expect(screen.getByText(/Modeled rates you entered/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Execute Live Triangular Cycle/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Use live quotes" }));
    expect(await screen.findByText(/Best live quote: 1 ETH/)).toBeInTheDocument();
  });
  it("preserves zero slippage and blocks invalid bounds", async () => {
    fixture.output = "1.02";
    show();
    await screen.findByText(/Best live quote: 1 ETH/);
    const slippage = screen.getByRole("spinbutton", { name: "Slippage Tolerance (BPS)" });
    fireEvent.change(slippage, { target: { value: "0" } });
    expect(slippage).toHaveValue(0);
    expect(screen.getByText(/0 bps = 0.00% output tolerance/)).toBeInTheDocument();
    fireEvent.change(slippage, { target: { value: "10001" } });
    expect(screen.getByRole("button", { name: /Execute Live Triangular Cycle/ })).toBeDisabled();
  });
  it("shows no live payout estimate when the fresh quote cannot be obtained", async () => {
    fixture.load.mockRejectedValue(new Error("RPC down"));
    show();
    expect(await screen.findByText(/Fresh live quote unavailable/)).toBeInTheDocument();
    expect(screen.queryByText("Terminal Output:")).toBeNull();
    expect(screen.queryByText(/Unrestricted Live/)).toBeNull();
  });
});

it("holds a positive-looking route when native ETH cannot fund its principal", async () => {
  fixture.output = "1.02";
  show();
  await screen.findByText(/Best live quote: 1 ETH/);
  fireEvent.click(screen.getByRole("button", { name: /Execute Live Triangular Cycle/ }));
  await waitFor(() =>
    expect(fixture.error).toHaveBeenCalledWith(
      "Insufficient native ETH for the entered capital plus gas.",
      { id: "tri-test" }
    )
  );
  expect(fixture.write).not.toHaveBeenCalled();
  expect(fixture.load).toHaveBeenCalledTimes(2);
});

it("sizes the default from wallet ETH, preserves manual amounts, and can restore automatic sizing", async () => {
  fixture.queryBalance = parseEther("0.013387714652194259");
  show();
  const capital = screen.getByRole("spinbutton", { name: "Maximum Capital (native ETH)" });
  await waitFor(() => expect(capital).toHaveValue(0.013287));
  await waitFor(() => expect(fixture.load.mock.calls.at(-1)?.[3]).toBe(0.013287));
  fireEvent.change(capital, { target: { value: "0.005" } });
  fixture.queryBalance = parseEther("0.02");
  fireEvent.click(screen.getByRole("button", { name: "Refresh live quote" }));
  expect(capital).toHaveValue(0.005);
  fireEvent.click(screen.getByRole("button", { name: "Use wallet-funded default" }));
  await waitFor(() => expect(capital).toHaveValue(0.0199));
});

it("shows a smaller reverse-cycle winner and applies the user's explicit dollar target", async () => {
  fixture.queryBalance = parseEther("2");
  const original = fixture.load.getMockImplementation()!;
  fixture.load.mockImplementation(async (...args: unknown[]) => {
    const snapshot = await original(...args);
    const principal = parseEther("0.25"),
      output = parseEther("0.2505");
    const candidate = {
      symbol: "cbBTC",
      address: "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf",
      decimals: 8,
    };
    const path = {
      tokens: [
        "0x4200000000000000000000000000000000000006",
        candidate.address,
        "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        "0x4200000000000000000000000000000000000006",
      ],
      fees: [100, 500, 100],
    };
    snapshot.quote = {
      ...snapshot.quote,
      tradeWeth: 0.25,
      triangularTerminalWei: output,
      midAsset: candidate,
      triangularPath: path,
      intermediateAmounts: [principal, 1000000n, 501000000n, output],
      legRates: [0.04, 50100, 0.0005],
      diagnostics: { direction: "WETH_MID_USDC_WETH" },
    };
    snapshot.search = {
      requestedMaxWeth: 1,
      effectiveMaxWei: parseEther("1"),
      sizesWei: [parseEther("1"), parseEther("0.5"), principal, parseEther("0.125")],
      candidates: 8,
      routesScreened: 64,
      fullPathsVerified: 1,
      rows: [
        {
          candidate,
          direction: "WETH_MID_USDC_WETH",
          principal,
          path,
          amounts: snapshot.quote.intermediateAmounts,
          netAfterL2Wei: parseEther("0.0004966025"),
        },
      ],
    };
    return snapshot;
  });
  show();
  expect(
    await screen.findByText("Triangular Cycle: WETH ➔ cbBTC ➔ USDC ➔ WETH")
  ).toBeInTheDocument();
  expect(screen.getByText(/64 routes screened/)).toBeInTheDocument();
  expect(screen.getByRole("spinbutton", { name: "Leg 1: WETH/cbBTC" })).toBeInTheDocument();
  const execute = screen.getByRole("button", { name: /Execute Live Triangular Cycle/ });
  expect(execute).toBeDisabled();
  fireEvent.change(screen.getByRole("spinbutton", { name: "Minimum Net Profit (USD)" }), {
    target: { value: "0.10" },
  });
  expect(execute).not.toBeDisabled();
  expect(fixture.write).not.toHaveBeenCalled();
  fixture.balance = parseEther("2");
  fireEvent.click(execute);
  await waitFor(() => expect(fixture.write).toHaveBeenCalled());
  expect(fixture.write.mock.calls[0]?.[0].value).toBe(parseEther("0.25"));
});
