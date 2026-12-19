import { Route, Routes } from "react-router-dom";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { type Address, decodeFunctionData, parseUnits } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppRouter } from "@/components/AppRouter";
import { AERODROME_CL_SWAP_ROUTER_ABI, UNISWAP_V3_SWAP_ROUTER_02_ABI } from "@/config/abis";
import { stepInput } from "@/lib/amm/venue-cycles";

import Arbitrage from "./Arbitrage";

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
}));
vi.mock("viem", async (original) => {
  const actual = await original<typeof import("viem")>();
  return {
    ...actual,
    createPublicClient: (options: Parameters<typeof actual.createPublicClient>[0]) => ({
      ...actual.createPublicClient(options),
      getBlockNumber: async () => 123n,
      simulateContract: fixture.simulate,
    }),
  };
});
vi.mock("sonner", () => ({
  toast: { loading: fixture.loading, error: vi.fn(), success: vi.fn(), dismiss: vi.fn() },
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
vi.mock("@/hooks/useCeFiArbStream", () => ({
  useCeFiArbStream: () => ({ snapshot: null, venues: [] }),
}));
vi.mock("@/lib/amm/bot-market-snapshot", async (original) => ({
  ...(await original<typeof import("@/lib/amm/bot-market-snapshot")>()),
  fetchLiveBotQuotes: async () => null,
}));
vi.mock("@/lib/amm/flash-preview", async (original) => ({
  ...(await original<typeof import("@/lib/amm/flash-preview")>()),
  liveFlashPreview: (...args: unknown[]) => fixture.preview(...args),
}));
vi.mock("@/lib/amm/gas-cost", async (original) => ({
  ...(await original<typeof import("@/lib/amm/gas-cost")>()),
  liveEthUsd: async () => 2000,
  exactCallFeeWei: async () => 100n,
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
  window.scrollTo = vi.fn();
  fixture.preview.mockReset();
  fixture.preview.mockImplementation(async () => routePreview());
  fixture.write.mockReset();
  fixture.write.mockResolvedValue(`0x${"22".repeat(32)}`);
  fixture.simulate.mockReset();
  fixture.simulate.mockImplementation(async (request: unknown) => ({ request }));
  fixture.loading.mockReset();
  fixture.loading.mockReturnValue("flash-test");
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
});
afterEach(() => vi.unstubAllGlobals());

describe("Flash Loans tab route search", () => {
  it("shows the searched route, its coverage and the selected borrow size", async () => {
    show();
    const search = await screen.findByTestId("flash-search");
    expect(search).toHaveTextContent(
      "8 assets · round trips and 3-hop cycles both ways · 4 sizes · every Uniswap V3 and Aerodrome pool on 17 pairs · 100 routes screened · 100 complete paths verified"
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
    expect(screen.getByText(/each hop on a Uniswap V3 or Aerodrome pool/)).toBeInTheDocument();
    expect(screen.queryByText(/Uniswap V2/)).toBeNull();
    expect(
      screen.getByText(/Sends only when the best route covers Aave's fee, your minimum profit and/)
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

  it("sends nothing when the best searched route does not cover Aave", async () => {
    fixture.preview.mockImplementation(async () => {
      const p = routePreview();
      return p.kind === "route" ? { ...p, edge: -1n } : p;
    });
    show();
    await screen.findByTestId("flash-search");
    fireEvent.click(screen.getByRole("button", { name: /Dispatch Live Aave Flash Loan/ }));
    await waitFor(() => expect(fixture.preview.mock.calls.length).toBeGreaterThan(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fixture.write).not.toHaveBeenCalled();
  });
});
