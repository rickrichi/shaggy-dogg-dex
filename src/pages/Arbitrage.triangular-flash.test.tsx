import { Route, Routes } from "react-router-dom";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { type Address, parseUnits } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppRouter } from "@/components/AppRouter";
import { stepInput } from "@/lib/amm/venue-cycles";

import Arbitrage from "./Arbitrage";

import type { FlashPreview } from "@/lib/amm/flash-preview";

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as Address;
const WETH = "0x4200000000000000000000000000000000000006" as Address;
const CBBTC = "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf" as Address;

const fixture = vi.hoisted(() => ({
  triangle: vi.fn(),
  write: vi.fn(),
  simulate: vi.fn(),
  loading: vi.fn(),
  error: vi.fn(),
  chainId: 8453,
  connected: true,
  switchChain: vi.fn(),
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
      getBlockNumber: async () => 123n,
      getBlock: async () => ({ hash: "0xabc" }),
      simulateContract: fixture.simulate,
    }),
  };
});
// The router's own setting, read from the chain in the app.
vi.mock("@/lib/amm/loan-pool", () => ({
  routerLoanPool: async (_client: unknown, _router: string, pools: { aavePool: string }) => ({
    address: pools.aavePool,
    lender: "Aave",
  }),
}));
vi.mock("sonner", () => ({
  toast: { loading: fixture.loading, error: fixture.error, success: vi.fn(), dismiss: vi.fn() },
}));
vi.mock("wagmi", () => ({
  useAccount: () => ({
    address: "0x9dC0a2E92cC1f08050D2c5F560A45229CcF47C98",
    isConnected: fixture.connected,
    chainId: fixture.chainId,
  }),
  useSwitchChain: () => ({ switchChain: fixture.switchChain }),
  useWriteContract: () => ({ writeContractAsync: fixture.write }),
  usePublicClient: () => undefined,
  useWalletClient: () => ({}),
  useBlockNumber: () => ({}),
  useGasPrice: () => ({}),
}));
vi.mock("@/hooks/useCeFiArbStream", () => ({
  useCeFiArbStream: () => ({ snapshot: null, venues: [] }),
}));
vi.mock("@/lib/amm/bot-market-snapshot", async (original) => ({
  ...(await original<typeof import("@/lib/amm/bot-market-snapshot")>()),
  fetchLiveBotQuotes: async () => null,
}));
vi.mock("@/lib/amm/flash-preview", async (original) => ({
  ...(await original<typeof import("@/lib/amm/flash-preview")>()),
  // The last argument marks the triangular scan; the Aave strategy's own search finds nothing here.
  liveSizedFlash: async (...args: unknown[]) =>
    args[5] ? fixture.triangle(...args) : { kind: "held", reason: "not under test" },
}));
vi.mock("@/lib/amm/spread-sizing", () => ({
  liveSizedSpread: async () => null,
}));
vi.mock("@/lib/amm/flash-routes", async (original) => ({
  ...(await original<typeof import("@/lib/amm/flash-routes")>()),
  liveAtomicSpread: async () => null,
}));
vi.mock("@/lib/amm/profitability-forensics", async (original) => ({
  ...(await original<typeof import("@/lib/amm/profitability-forensics")>()),
  fetchForensicScanContext: async () => ({
    client: {},
    blockNumber: 123n,
    blockHash: "0xabc",
    blockTimestamp: BigInt(Math.floor(Date.now() / 1000)),
    ethUsd: 2000,
    usdcUsd: 1,
    gasPriceWei: 5_000_000n,
  }),
}));
vi.mock("@/lib/amm/gas-cost", async (original) => ({
  ...(await original<typeof import("@/lib/amm/gas-cost")>()),
  liveEthUsd: async () => 2000,
  exactCallFeeWei: async () => 100n,
  arbitrumCallFeeWei: async () => 100n,
}));
vi.mock("@/components/arbitrage/RecentWinners", () => ({ RecentWinners: () => null }));
vi.mock("@/components/launchpad/LaunchpadNav", () => ({ LaunchpadNav: () => null }));
vi.mock("@/components/arbitrage/PairMatrix100", () => ({
  PAIR_MATRIX_DATA: [],
  PairMatrix100: () => null,
}));
vi.mock("@/components/arbitrage/CeDeFiStudio", () => ({ CeDeFiStudio: () => null }));
vi.mock("@/components/arbitrage/LiveDeskTab", () => ({ LiveDeskTab: () => null }));

const cbBTC = { symbol: "cbBTC", address: CBBTC, decimals: 8 };
const eth = (n: string) => parseUnits(n, 18);
const BORROWED = eth("64");
const USDC_OUT = parseUnits("128000", 6);
const CBBTC_OUT = 200_000_000n;

/** 64 WETH borrowed (Aave fee 0.032 WETH) returning `edge` WETH more than is owed. */
function triangle(edge: string): FlashPreview {
  const premium = eth("0.032");
  const owed = BORROWED + premium;
  const amountOut = owed + eth(edge);
  return {
    kind: "route",
    mid: cbBTC,
    direction: "ASSET_BASE_MID_ASSET",
    cycle: {
      tokens: [WETH, USDC, CBBTC, WETH],
      hops: [
        {
          from: WETH,
          to: USDC,
          pool: { venue: "AERODROME_CL", tickSpacing: 100 },
          amountIn: BORROWED,
          amountOut: USDC_OUT,
        },
        {
          from: USDC,
          to: CBBTC,
          pool: { venue: "UNISWAP", fee: 500 },
          amountIn: stepInput(USDC_OUT),
          amountOut: CBBTC_OUT,
        },
        {
          from: CBBTC,
          to: WETH,
          pool: { venue: "UNISWAP", fee: 500 },
          amountIn: CBBTC_OUT,
          amountOut,
        },
      ],
      amountOut,
    },
    premiumBps: 5,
    principal: BORROWED,
    premium,
    owed,
    edge: amountOut - owed,
    search: {
      asset: "WETH",
      requestedPrincipal: eth("256"),
      sizes: [],
      premiumBps: 5,
      candidates: 8,
      pairs: 17,
      routesScreened: 64,
      fullPathsVerified: 64,
      quoteCalls: 1,
      rpcRetries: 0,
      rpcUnavailable: 0,
      rows: [],
    },
  };
}

function show() {
  window.history.replaceState(null, "", "/arbitrage/triangular");
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <AppRouter>
        <Routes>
          <Route path="/arbitrage/:tab" element={<Arbitrage />} />
        </Routes>
      </AppRouter>
    </QueryClientProvider>
  );
}
const execute = () => screen.getByRole("button", { name: "Execute Flash-Funded Triangle" });

beforeEach(() => {
  vi.clearAllMocks();
  window.scrollTo = vi.fn();
  fixture.write.mockResolvedValue(`0x${"1".repeat(64)}`);
  fixture.simulate.mockResolvedValue({});
  fixture.chainId = 8453;
  fixture.connected = true;
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
});
afterEach(() => vi.unstubAllGlobals());

const settings = (saved: Record<string, string>) =>
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => saved[key] ?? null,
    setItem: vi.fn(),
    removeItem: vi.fn(),
  });
const TARGET = "shaggy_dogg_arbitrage:min-profit";

describe("Triangular tab funded by a flash loan", () => {
  it("borrows by default and sends the quoted loan without asking for wallet ETH", async () => {
    fixture.triangle.mockResolvedValue(triangle("0.6")); // $1,200 at $2,000 per ETH
    settings({ [TARGET]: "179" });
    show();
    expect(screen.getByLabelText("Funding")).toHaveValue("FLASH");
    expect(await screen.findByText("+$1200.00")).toBeVisible();
    expect(screen.getByText("64.000000 WETH")).toBeVisible();
    expect(screen.queryByLabelText("Maximum Capital (native ETH)")).toBeNull();
    fireEvent.click(execute());
    await waitFor(() => expect(fixture.write).toHaveBeenCalled());
    const request = fixture.write.mock.calls[0]?.[0] as {
      functionName: string;
      value?: bigint;
      args: readonly [Address, bigint, bigint];
    };
    expect(request.functionName).toBe("executeGenericArbitrage");
    expect(request.value).toBeUndefined();
    expect(request.args[0]).toBe(WETH);
    expect(request.args[1]).toBe(BORROWED);
    // $179 at $2,000 per ETH, plus the fee: the contract itself refuses less.
    expect(request.args[2]).toBeGreaterThanOrEqual(eth("0.0895"));
    // Only the quoted middle asset is priced again before sending, up to the entered maximum.
    const requote = fixture.triangle.mock.calls.at(-1)!;
    expect((requote[1] as { candidates: unknown[] }).candidates).toEqual([cbBTC]);
    expect(requote[4]).toBe(eth("256"));
  });

  it("holds a route that cannot repay the loan or misses the target", async () => {
    fixture.triangle.mockResolvedValue(triangle("-0.01"));
    show();
    expect(await screen.findByText(/pays back less than Aave is owed/)).toBeVisible();
    expect(screen.getByRole("button", { name: "No Profitable Route Right Now" })).toBeDisabled();
    fixture.triangle.mockResolvedValue(triangle("0.001")); // $2, below the $5 default
    fireEvent.click(screen.getByRole("button", { name: "Refresh live quote" }));
    expect(
      await screen.findByText(/clears \+\$2\.00 before gas, below your \$5\.00/)
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Waiting for a $5.00 Profit" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Minimum Net Profit (USD)"), { target: { value: "" } });
    expect(screen.getByRole("button", { name: "Enter a Minimum Profit" })).toBeDisabled();
    expect(fixture.write).not.toHaveBeenCalled();
  });

  it("sends nothing when the price moved between the quote and the click", async () => {
    fixture.triangle.mockResolvedValue(triangle("0.6"));
    show();
    await screen.findByText("+$1200.00");
    fixture.triangle.mockResolvedValue(triangle("-0.01"));
    fireEvent.click(execute());
    await waitFor(() =>
      expect(fixture.error).toHaveBeenCalledWith("No profitable cycle right now", expect.anything())
    );
    expect(fixture.write).not.toHaveBeenCalled();
  });

  it("does not show an old result when a refresh fails", async () => {
    fixture.triangle.mockResolvedValue(triangle("0.6"));
    show();
    await screen.findByText("+$1200.00");
    fixture.triangle.mockRejectedValue(new Error("RPC down"));
    fireEvent.click(screen.getByRole("button", { name: "Refresh live quote" }));
    expect(await screen.findByText(/Fresh live quote unavailable/)).toBeVisible();
    expect(screen.queryByText("+$1200.00")).toBeNull();
    expect(screen.getByRole("button", { name: "Live Quote Unavailable" })).toBeDisabled();
  });

  it("needs a connected wallet on Base", async () => {
    fixture.triangle.mockResolvedValue(triangle("0.6"));
    fixture.connected = false;
    show();
    expect(await screen.findByText("Connect your wallet to execute.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Wallet Not Ready" })).toBeDisabled();
  });

  it("switches to wallet funding and back, leaving the Auto-Pilot's own setting alone", async () => {
    fixture.triangle.mockResolvedValue(triangle("0.6"));
    show();
    fireEvent.change(screen.getByLabelText("Funding"), { target: { value: "WALLET" } });
    expect(screen.getByLabelText("Maximum Capital (native ETH)")).toBeVisible();
    expect(screen.getByRole("button", { name: /Execute Live Triangular Cycle/ })).toBeVisible();
    const saved = vi.mocked(localStorage.setItem).mock.calls;
    expect(saved).toContainEqual(["shaggy_dogg_arbitrage:triangular-tab-funding", '"WALLET"']);
    expect(saved).not.toContainEqual(["shaggy_dogg_arbitrage:triangular-funding", '"WALLET"']);
    fireEvent.change(screen.getByLabelText("Funding"), { target: { value: "FLASH" } });
    expect(screen.getByLabelText("Maximum Borrow (WETH)")).toHaveValue(256);
  });
});
