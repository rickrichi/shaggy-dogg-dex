import { Route, Routes } from "react-router-dom";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { type Address, decodeFunctionData, parseUnits } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppRouter } from "@/components/AppRouter";
import { AERODROME_CL_SWAP_ROUTER_ABI, UNISWAP_V3_SWAP_ROUTER_02_ABI } from "@/config/abis";
import {
  AAVE_V3_POOL_ARBITRUM,
  AAVE_V3_POOL_ETHEREUM,
  AERO_CL_FACTORY_ARBITRUM,
  AERO_CL_FACTORY_BASE,
  AERO_CL_SWAP_ROUTER,
  ARBITRUM_USDC,
  ARBITRUM_WETH,
  ETHEREUM_USDC,
  MORPHO_FLASH_POOL_BASE,
} from "@/config/contracts";
import { stepInput } from "@/lib/amm/venue-cycles";

import Arbitrage, { WALLET_ANSWER_MS } from "./Arbitrage";

import type { FlashPreview } from "@/lib/amm/flash-preview";
import type { FlashSearchRow } from "@/lib/amm/flash-search";

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as Address;
const WETH = "0x4200000000000000000000000000000000000006" as Address;
const CBBTC = "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf" as Address;

const fixture = vi.hoisted(() => ({
  preview: vi.fn(),
  write: vi.fn(),
  simulate: vi.fn(),
  loading: vi.fn(),
  error: vi.fn(),
  chainId: 8453,
  switchChain: vi.fn(),
  wallet: undefined as { deployContract: (args: unknown) => Promise<string> } | undefined,
  receipt: vi.fn(),
  hold: null as string | null,
  lender: "Aave" as "Aave" | "Morpho",
  guard: vi.fn(),
  balance: 10n ** 18n,
}));
vi.mock("@/lib/amm/trade-guards", async (original) => ({
  ...(await original<typeof import("@/lib/amm/trade-guards")>()),
  checkTrade: async (...args: unknown[]) => {
    fixture.guard(...args);
    return { hold: fixture.hold, usdcUsd: 1, balanceWei: fixture.balance };
  },
}));
vi.mock("viem", async (original) => {
  const actual = await original<typeof import("viem")>();
  return {
    ...actual,
    createPublicClient: (options: Parameters<typeof actual.createPublicClient>[0]) => ({
      ...actual.createPublicClient(options),
      getBlockNumber: async () => 123n,
      simulateContract: fixture.simulate,
      getCode: async () => "0x60",
      readContract: async () => "0x9dC0a2E92cC1f08050D2c5F560A45229CcF47C98",
      waitForTransactionReceipt: fixture.receipt,
    }),
  };
});
// The router's own setting, read from the chain in the app.
vi.mock("@/lib/amm/loan-pool", () => ({
  routerLoanPool: async (
    _client: unknown,
    _router: string,
    pools: { aavePool: string; morphoPool: string }
  ) =>
    fixture.lender === "Morpho"
      ? { address: pools.morphoPool, lender: "Morpho" }
      : { address: pools.aavePool, lender: "Aave" },
}));
vi.mock("sonner", () => ({
  toast: { loading: fixture.loading, error: fixture.error, success: vi.fn(), dismiss: vi.fn() },
}));
vi.mock("wagmi", () => ({
  useAccount: () => ({
    address: "0x9dC0a2E92cC1f08050D2c5F560A45229CcF47C98",
    isConnected: true,
    chainId: fixture.chainId,
  }),
  useSwitchChain: () => ({ switchChain: fixture.switchChain }),
  useWriteContract: () => ({ writeContractAsync: fixture.write }),
  usePublicClient: () => undefined,
  useWalletClient: () => ({ data: fixture.wallet }),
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
  liveSizedFlash: (...args: unknown[]) => fixture.preview(...args),
}));
vi.mock("@/lib/amm/gas-cost", async (original) => ({
  ...(await original<typeof import("@/lib/amm/gas-cost")>()),
  liveEthUsd: async () => 2000,
  exactCallFeeWei: async () => 100n,
  arbitrumCallFeeWei: async () => 100n,
}));
vi.mock("@/components/launchpad/LaunchpadNav", () => ({ LaunchpadNav: () => null }));
vi.mock("@/components/arbitrage/PairMatrix100", () => ({
  PAIR_MATRIX_DATA: [],
  PairMatrix100: () => null,
}));
vi.mock("@/components/arbitrage/CeDeFiStudio", () => ({ CeDeFiStudio: () => null }));
vi.mock("@/components/arbitrage/LiveDeskTab", () => ({ LiveDeskTab: () => null }));

const ENTERED = parseUnits("25000", 6); // the tab's default borrow amount
const SELECTED = parseUnits("6250", 6); // the search's best size: a quarter of it
const OUT = parseUnits("6303.125", 6); // 6,250 + 3.125 Aave fee + 50 edge
const CBBTC_OUT = 7_000_000n; // 0.07 cbBTC from the Aerodrome CL hop
const WETH_OUT = parseUnits("2.1", 18);

function bestRow(): FlashSearchRow {
  const premium = parseUnits("3.125", 6);
  return {
    candidate: { symbol: "cbBTC", address: CBBTC, decimals: 8 },
    direction: "ASSET_MID_BASE_ASSET",
    principal: SELECTED,
    tokens: [USDC, CBBTC, WETH, USDC],
    hops: [
      {
        from: USDC,
        to: CBBTC,
        pool: { venue: "AERODROME_CL", tickSpacing: 100 },
        amountIn: SELECTED,
        amountOut: CBBTC_OUT,
      },
      {
        from: CBBTC,
        to: WETH,
        pool: { venue: "UNISWAP", fee: 500 },
        amountIn: stepInput(CBBTC_OUT),
        amountOut: WETH_OUT,
      },
      {
        from: WETH,
        to: USDC,
        pool: { venue: "UNISWAP", fee: 100 },
        amountIn: WETH_OUT,
        amountOut: OUT,
      },
    ],
    amountOut: OUT,
    premium,
    owed: SELECTED + premium,
    edge: OUT - SELECTED - premium,
  };
}
function routePreview(): FlashPreview {
  const row = bestRow();
  return {
    kind: "route",
    mid: row.candidate,
    direction: row.direction,
    cycle: { tokens: row.tokens, hops: row.hops, amountOut: OUT },
    premiumBps: 5,
    principal: SELECTED,
    premium: row.premium,
    owed: row.owed,
    edge: row.edge,
    search: {
      asset: "USDC",
      requestedPrincipal: ENTERED,
      sizes: [ENTERED, ENTERED / 2n, SELECTED, ENTERED / 8n],
      premiumBps: 5,
      candidates: 8,
      pairs: 17,
      routesScreened: 100,
      fullPathsVerified: 100,
      quoteCalls: 700,
      rpcRetries: 0,
      rpcUnavailable: 0,
      rows: [row],
    },
  };
}

function show() {
  window.history.replaceState(null, "", "/arbitrage/flashloan");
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

beforeEach(() => {
  fixture.hold = null;
  fixture.lender = "Aave";
  fixture.guard.mockReset();
  fixture.balance = 10n ** 18n;
  window.scrollTo = vi.fn();
  fixture.preview.mockReset();
  fixture.preview.mockImplementation(async () => routePreview());
  fixture.write.mockReset();
  fixture.write.mockResolvedValue(`0x${"22".repeat(32)}`);
  fixture.simulate.mockReset();
  fixture.simulate.mockImplementation(async (request: unknown) => ({ request }));
  fixture.loading.mockReset();
  fixture.loading.mockReturnValue("flash-test");
  fixture.error.mockReset();
  fixture.switchChain.mockReset();
  fixture.chainId = 8453;
  fixture.wallet = undefined;
  fixture.receipt.mockReset();
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
});
afterEach(() => vi.unstubAllGlobals());

describe("deploying a router", () => {
  const HASH = `0x${"33".repeat(32)}`;
  const ROUTER = "0x67deF53adFfdBbCE8d6F5c9761F91FB2258A5292";
  const deployButton = () => screen.getByRole("button", { name: /Deploy Atomic Flash Router/ });
  /** A wallet that answers only when the test tells it to. */
  function slowWallet() {
    let answer: (hash: string) => void = () => undefined;
    let refuse: (e: Error) => void = () => undefined;
    fixture.wallet = {
      deployContract: () =>
        new Promise<string>((resolve, reject) => {
          answer = resolve;
          refuse = reject;
        }),
    };
    return { answer: () => answer(HASH), refuse: () => refuse(new Error("User rejected")) };
  }

  it("says it waits for the wallet, frees itself, and still takes a late approval", async () => {
    const wallet = slowWallet();
    fixture.receipt.mockResolvedValue({ status: "success", contractAddress: ROUTER });
    show();
    await screen.findByTestId("flash-search");
    expect(screen.getByText(/This router is ready to use/)).toBeInTheDocument();
    vi.useFakeTimers();
    try {
      fireEvent.click(deployButton());
      expect(screen.getByRole("button", { name: /Waiting for your wallet/ })).toBeDisabled();
      expect(screen.queryByText(/Deploying Atomic Flash Router/)).toBeNull();
      act(() => void vi.advanceTimersByTime(WALLET_ANSWER_MS));
    } finally {
      vi.useRealTimers();
    }
    expect(deployButton()).toBeEnabled();
    expect(fixture.error.mock.calls[0]?.[0]).toBe("Your wallet has not answered");
    await act(async () => wallet.answer());
    await waitFor(() => expect(screen.getByDisplayValue(ROUTER)).toBeInTheDocument());
    expect(deployButton()).toBeEnabled();
  });

  it("frees the button at once when the wallet refuses", async () => {
    const wallet = slowWallet();
    show();
    await screen.findByTestId("flash-search");
    fireEvent.click(deployButton());
    await act(async () => wallet.refuse());
    expect(deployButton()).toBeEnabled();
    expect(fixture.error.mock.calls[0]?.[0]).toBe("Router deployment failed");
  });

  it("never saves the address of a deployment that failed on chain", async () => {
    const wallet = slowWallet();
    fixture.receipt.mockResolvedValue({ status: "reverted", contractAddress: ROUTER });
    show();
    await screen.findByTestId("flash-search");
    fireEvent.click(deployButton());
    await act(async () => wallet.answer());
    await waitFor(() => expect(fixture.error).toHaveBeenCalled());
    expect(screen.queryByDisplayValue(ROUTER)).toBeNull();
    expect(localStorage.setItem).not.toHaveBeenCalledWith("shaggy_dogg_atomic_router", ROUTER);
  });
});

describe("Flash Loans tab route search", () => {
  it("shows the searched route, its coverage and the selected borrow size", async () => {
    show();
    const search = await screen.findByTestId("flash-search");
    expect(search).toHaveTextContent(
      "8 assets · round trips and 3-hop cycles both ways, also through cbBTC · 4 sizes · every Uniswap V3, Aero and Aerodrome pool on 17 pairs on Base · 100 routes screened · 100 complete paths verified"
    );
    expect(screen.getByTestId("route-venues")).toHaveTextContent(
      "Aerodrome CL ts100 / Uniswap V3 0.05% / Uniswap V3 0.01%"
    );
    expect(search).toHaveTextContent("1 routes positive before gas");
    expect(search).toHaveTextContent("USDC → cbBTC → WETH → USDC");
    expect(screen.getByText("Principal Borrowed (best size):").nextSibling).toHaveTextContent(
      "6,250 USDC"
    );
    // The panel quotes the entered amount; the search may then pick a smaller size.
    expect(fixture.preview.mock.calls[0]?.[3]).toBe("USDC");
    expect(fixture.preview.mock.calls[0]?.[4]).toBe(ENTERED);
  });

  it("opens from /arbitrage/flashloans", async () => {
    window.history.replaceState(null, "", "/arbitrage/flashloans");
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
    expect(await screen.findByTestId("flash-search")).toBeInTheDocument();
  });

  it("states what the controls and the router actually do", async () => {
    show();
    await screen.findByTestId("flash-search");
    expect(screen.getByTestId("vip-tier-note")).toHaveTextContent(
      "No fee discount applies on-chain yet"
    );
    expect(
      screen.getByRole("option", { name: "DAI Stablecoin (not an Aave Base reserve)" })
    ).toBeInTheDocument();
    expect(
      screen.getByText(/each hop on a Uniswap V3, Aero or Aerodrome pool/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/Uniswap V2/)).toBeNull();
    expect(
      screen.getByText(
        /Sends only when the best route covers the loan's fee, your minimum profit and/
      )
    ).toHaveTextContent("a revert loses no capital, only its gas.");
    expect(screen.queryByText(/\$0 capital loss/)).toBeNull();
  });

  it("calls the size least-losing when no route is profitable", async () => {
    fixture.preview.mockImplementation(async () => {
      const p = routePreview();
      return p.kind === "route" ? { ...p, edge: -1n } : p;
    });
    show();
    expect(await screen.findByText("Principal Borrowed (least-losing size):")).toBeInTheDocument();
    expect(screen.getByTestId("flash-size-reason")).toHaveTextContent(
      "larger loans would lose more"
    );
    expect(screen.getByLabelText("Maximum to Borrow")).toHaveValue(25000);
    expect(screen.queryByText("Principal Borrowed (best size):")).toBeNull();
  });

  it("dispatches the selected smaller borrow on exactly the quoted pools", async () => {
    show();
    await screen.findByTestId("flash-search");
    fireEvent.click(screen.getByRole("button", { name: /Dispatch Live Aave Flash Loan/ }));
    await waitFor(() => expect(fixture.write).toHaveBeenCalled());
    const request = fixture.write.mock.calls[0]?.[0] as {
      functionName: string;
      args: readonly [Address, bigint, bigint, Address, ReadonlyArray<{ callData: `0x${string}` }>];
    };
    expect(request.functionName).toBe("executeGenericArbitrage");
    expect(request.args[0]).toBe(USDC);
    expect(request.args[1]).toBe(SELECTED);
    // The search may pick a smaller size, so the first toast names the entered amount as a cap.
    expect(fixture.loading.mock.calls[0]?.[0]).toMatch(/up to 25,000 USDC/);
    expect(fixture.loading.mock.calls.flat().join(" ")).not.toMatch(/Requesting Live/);
    const steps = request.args[4];
    // The Aerodrome CL hop, then both Uniswap hops as one exactInput path.
    expect(steps).toHaveLength(2);
    const cl = decodeFunctionData({ abi: AERODROME_CL_SWAP_ROUTER_ABI, data: steps[0]!.callData });
    const first = cl.args?.[0] as {
      tokenIn: Address;
      tokenOut: Address;
      tickSpacing: number;
      amountIn: bigint;
      amountOutMinimum: bigint;
    };
    expect(first).toMatchObject({ tokenIn: USDC, tokenOut: CBBTC, tickSpacing: 100 });
    expect(first.amountIn).toBe(SELECTED);
    expect(first.amountOutMinimum).toBe(stepInput(CBBTC_OUT));
    const uni = decodeFunctionData({
      abi: UNISWAP_V3_SWAP_ROUTER_02_ABI,
      data: steps[1]!.callData,
    });
    const second = uni.args?.[0] as { path: string; amountIn: bigint; amountOutMinimum: bigint };
    expect(second.amountIn).toBe(stepInput(CBBTC_OUT));
    expect(second.path.toLowerCase()).toBe(
      `${CBBTC}0001f4${WETH.slice(2)}000064${USDC.slice(2)}`.toLowerCase()
    );
    // The last step must return at least what Aave is owed.
    expect(second.amountOutMinimum).toBeGreaterThanOrEqual(SELECTED + parseUnits("3.125", 6));
  });

  it("prices and guards a free loan when the router borrows from Morpho", async () => {
    fixture.lender = "Morpho";
    fixture.preview.mockImplementation(async () => {
      const p = routePreview();
      return p.kind === "route"
        ? {
            ...p,
            premiumBps: 0,
            premium: 0n,
            owed: p.principal,
            edge: p.cycle.amountOut - p.principal,
          }
        : p;
    });
    show();
    expect(await screen.findByText("Morpho Flash Fee (0.00%, live):")).toBeInTheDocument();
    expect(screen.getByTestId("flash-search")).toHaveTextContent("also through cbBTC");
    fireEvent.click(screen.getByRole("button", { name: /Dispatch Live Free Flash Loan/ }));
    await waitFor(() => expect(fixture.write).toHaveBeenCalled());
    // Every search used the free pool, and the router must really borrow from it.
    expect(fixture.preview.mock.calls.every((call) => call[2] === MORPHO_FLASH_POOL_BASE)).toBe(
      true
    );
    expect(fixture.guard.mock.calls.at(-1)?.[3]).toMatchObject({
      aavePool: MORPHO_FLASH_POOL_BASE,
    });
  });

  it("switches the router to free loans with one wallet request", async () => {
    fixture.write.mockImplementation(async () => {
      fixture.lender = "Morpho";
      return "0x1";
    });
    fixture.receipt.mockResolvedValue({ status: "success" });
    show();
    fireEvent.click(
      await screen.findByRole("button", { name: "Switch this router to free loans" })
    );
    expect(await screen.findByText("Loans come from Morpho: no fee.")).toBeInTheDocument();
    expect(fixture.write).toHaveBeenCalledTimes(1);
    expect(fixture.write.mock.calls[0]?.[0]).toMatchObject({
      functionName: "setAavePool",
      args: [MORPHO_FLASH_POOL_BASE],
      chainId: 8453,
    });
    expect(await screen.findByRole("button", { name: /Dispatch Live Free/ })).toBeInTheDocument();
  });

  it("sends nothing when a safety check fails or the wallet cannot pay the gas", async () => {
    fixture.hold = "The network's sequencer is down.";
    show();
    await screen.findByTestId("flash-search");
    const dispatch = screen.getByRole("button", { name: /Dispatch Live Aave Flash Loan/ });
    const reported = (text: RegExp) =>
      waitFor(() =>
        expect(fixture.error).toHaveBeenLastCalledWith(
          "Safety check held the trade",
          expect.objectContaining({ description: expect.stringMatching(text) })
        )
      );
    fireEvent.click(dispatch);
    await reported(/sequencer is down/);
    fixture.hold = null;
    fixture.balance = 124n; // the fee is 100 wei plus a 25% buffer
    fireEvent.click(dispatch);
    await reported(/this trade needs/);
    expect(fixture.write).not.toHaveBeenCalled();
  });

  it("sends nothing when the best searched route does not cover Aave", async () => {
    fixture.preview.mockImplementation(async () => {
      const p = routePreview();
      return p.kind === "route" ? { ...p, edge: -1n } : p;
    });
    show();
    await screen.findByTestId("flash-search");
    fireEvent.click(
      screen.getByRole("button", { name: "No Profitable Route Right Now: Check Again" })
    );
    await waitFor(() => expect(fixture.preview.mock.calls.length).toBeGreaterThan(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fixture.write).not.toHaveBeenCalled();
  });

  it("shows the minimum profit it applies and says when the best route misses it", async () => {
    show();
    await screen.findByTestId("flash-search");
    const target = screen.getByLabelText("Minimum Net Profit (USD)");
    expect(target).toHaveValue(5);
    expect(screen.getByRole("button", { name: /Dispatch Live Aave Flash Loan/ })).toBeEnabled();
    fireEvent.change(target, { target: { value: "179" } }); // the route's edge is 50 USDC
    fireEvent.click(screen.getByRole("button", { name: "Below Your $179.00 Target: Check Again" }));
    await waitFor(() => expect(fixture.preview.mock.calls.length).toBeGreaterThan(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fixture.write).not.toHaveBeenCalled();
    fireEvent.change(target, { target: { value: "" } });
    expect(screen.getByRole("button", { name: "Enter a Minimum Profit" })).toBeDisabled();
  });

  it("sends when a paying route appears between the quote and the click", async () => {
    fixture.preview.mockImplementationOnce(async () => {
      const p = routePreview();
      return p.kind === "route" ? { ...p, edge: -1n } : p;
    });
    show();
    await screen.findByTestId("flash-search");
    fireEvent.click(
      screen.getByRole("button", { name: "No Profitable Route Right Now: Check Again" })
    );
    await waitFor(() => expect(fixture.write).toHaveBeenCalled());
  });
});

describe("Flash Loans tab on Arbitrum", () => {
  const ARB_ROUTER = "0x00000000000000000000000000000000000a7b17" as Address;
  const WBTC = "0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f" as Address;
  const pickArbitrum = () =>
    fireEvent.change(screen.getByLabelText("Chain"), { target: { value: "42161" } });

  function arbitrumPreview(): FlashPreview {
    const p = routePreview();
    if (p.kind !== "route") return p;
    const premium = parseUnits("3.125", 6);
    const wbtcOut = 6_000_000n;
    const hops = [
      {
        from: ARBITRUM_USDC,
        to: WBTC,
        pool: { venue: "AERO_CL" as const, tickSpacing: 100, address: CBBTC },
        amountIn: SELECTED,
        amountOut: wbtcOut,
      },
      {
        from: WBTC,
        to: ARBITRUM_USDC,
        pool: { venue: "UNISWAP" as const, fee: 500 },
        amountIn: stepInput(wbtcOut),
        amountOut: OUT,
      },
    ];
    return {
      ...p,
      cycle: { tokens: [ARBITRUM_USDC, WBTC, ARBITRUM_USDC], hops, amountOut: OUT },
      premium,
      owed: SELECTED + premium,
      edge: OUT - SELECTED - premium,
      search: { ...p.search, rows: [] },
    };
  }

  it("searches Arbitrum's venues and Aave pool, and adds Aero pools to Base's search", async () => {
    show();
    await screen.findByTestId("flash-search");
    const [, baseVenues, basePool] = fixture.preview.mock.calls[0]!;
    expect((baseVenues as { aeroCl?: { factory: Address } }).aeroCl?.factory).toBe(
      AERO_CL_FACTORY_BASE
    );
    expect(basePool).not.toBe(AAVE_V3_POOL_ARBITRUM);
    expect(screen.getByTestId("flash-search")).toHaveTextContent(
      "every Uniswap V3, Aero and Aerodrome pool on 17 pairs on Base"
    );

    pickArbitrum();
    await waitFor(() =>
      expect(screen.getByTestId("flash-search")).toHaveTextContent(
        "every Uniswap V3 and Aero pool on 17 pairs on Arbitrum"
      )
    );
    const [, venues, pool, asset] = fixture.preview.mock.calls.at(-1)!;
    expect(pool).toBe(AAVE_V3_POOL_ARBITRUM);
    expect(asset).toBe("USDC");
    expect(venues).toMatchObject({
      usdc: ARBITRUM_USDC,
      weth: ARBITRUM_WETH,
      aeroCl: { factory: AERO_CL_FACTORY_ARBITRUM, router: AERO_CL_SWAP_ROUTER },
    });
    // Legacy Aerodrome exists on Base only.
    expect((venues as { aerodromeRouter?: Address }).aerodromeRouter).toBeUndefined();
    expect(screen.getByRole("option", { name: "USDC (native Arbitrum)" })).toBeInTheDocument();
  });

  it("holds Dispatch on Arbitrum until a router exists there", async () => {
    fixture.chainId = 42161;
    show();
    await screen.findByTestId("flash-search");
    pickArbitrum();
    expect(await screen.findByText("No router on Arbitrum yet")).toBeInTheDocument();
    expect(screen.getByLabelText("Arbitrage Router Contract")).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: /Dispatch Live Aave Flash Loan/ }));
    await waitFor(() =>
      expect(fixture.error).toHaveBeenCalledWith(
        "No flash router on Arbitrum yet: deploy one or enter its address."
      )
    );
    expect(fixture.write).not.toHaveBeenCalled();
  });

  it("dispatches on Arbitrum through its own router, leaving Base's router as it was", async () => {
    fixture.chainId = 42161;
    fixture.preview.mockImplementation(async () => arbitrumPreview());
    show();
    await screen.findByTestId("flash-search");
    const routerInput = screen.getByLabelText("Arbitrage Router Contract");
    const baseRouter = (routerInput as HTMLInputElement).value;
    pickArbitrum();
    fireEvent.change(routerInput, { target: { value: ARB_ROUTER } });
    expect(localStorage.setItem).toHaveBeenCalledWith(
      "shaggy_dogg_atomic_router:42161",
      ARB_ROUTER
    );
    fireEvent.click(screen.getByRole("button", { name: /Dispatch Live Aave Flash Loan/ }));
    await waitFor(() => expect(fixture.write).toHaveBeenCalled());
    const request = fixture.write.mock.calls[0]?.[0] as {
      address: Address;
      chainId: number;
      args: readonly [Address, bigint, bigint, Address, ReadonlyArray<{ target: Address }>];
    };
    expect(request.address).toBe(ARB_ROUTER);
    expect(request.chainId).toBe(42161);
    expect(request.args[0]).toBe(ARBITRUM_USDC);
    expect(request.args[4].map((s) => s.target)).toEqual([
      AERO_CL_SWAP_ROUTER,
      "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45",
    ]);
    expect(fixture.preview.mock.calls.at(-1)![2]).toBe(AAVE_V3_POOL_ARBITRUM);

    fireEvent.change(screen.getByLabelText("Chain"), { target: { value: "8453" } });
    expect(routerInput).toHaveValue(baseRouter);
  });

  it("searches Ethereum on Uniswap V3 with its own router, and warns about public sending", async () => {
    fixture.chainId = 1;
    show();
    await screen.findByTestId("flash-search");
    expect(screen.queryByTestId("flash-dispatch-note")).toBeNull();
    fireEvent.change(screen.getByLabelText("Chain"), { target: { value: "1" } });
    expect(await screen.findByText("No router on Ethereum yet")).toBeInTheDocument();
    expect(screen.getByTestId("flash-dispatch-note")).toHaveTextContent("Flashbots Protect");
    await waitFor(() => expect(fixture.preview.mock.calls.at(-1)![2]).toBe(AAVE_V3_POOL_ETHEREUM));
    expect(fixture.preview.mock.calls.at(-1)![1]).toMatchObject({ usdc: ETHEREUM_USDC });
    fireEvent.change(screen.getByLabelText("Arbitrage Router Contract"), {
      target: { value: ARB_ROUTER },
    });
    expect(localStorage.setItem).toHaveBeenCalledWith("shaggy_dogg_atomic_router:1", ARB_ROUTER);
    // Arbitrum's router is separate.
    pickArbitrum();
    expect(screen.getByLabelText("Arbitrage Router Contract")).toHaveValue("");
  });

  it("asks the wallet to switch to Arbitrum before dispatching there", async () => {
    show();
    await screen.findByTestId("flash-search");
    pickArbitrum();
    expect(await screen.findByTestId("flash-chain-note")).toHaveTextContent("switch to Arbitrum");
    fireEvent.click(screen.getByRole("button", { name: /Dispatch Live Aave Flash Loan/ }));
    await waitFor(() => expect(fixture.switchChain).toHaveBeenCalledWith({ chainId: 42161 }));
    expect(fixture.write).not.toHaveBeenCalled();
  });
});
