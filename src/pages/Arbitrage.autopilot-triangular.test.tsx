import { Route, Routes } from "react-router-dom";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { type Address, decodeFunctionData, parseUnits } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppRouter } from "@/components/AppRouter";
import { UNISWAP_V3_SWAP_ROUTER_02_ABI } from "@/config/abis";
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
    isConnected: true,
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

function show(target: string) {
  window.history.replaceState(null, "", "/arbitrage/autopilot");
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, enabled: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <AppRouter>
        <Routes>
          <Route path="/arbitrage/:tab" element={<Arbitrage />} />
        </Routes>
      </AppRouter>
    </QueryClientProvider>
  );
  fireEvent.change(screen.getByLabelText("Min Net Profit Target (USD)"), {
    target: { value: target },
  });
}
const line = (text: RegExp) => screen.findByText(text, undefined, { timeout: 6000 });

beforeEach(() => {
  vi.clearAllMocks();
  window.scrollTo = vi.fn();
  fixture.write.mockResolvedValue(`0x${"1".repeat(64)}`);
  fixture.simulate.mockResolvedValue({});
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
});
afterEach(() => vi.unstubAllGlobals());

describe("Auto-Pilot triangular scan funded by a flash loan", () => {
  it("is the default, borrows up to 256 WETH, and hands the wallet a trade worth $1,000 after costs", async () => {
    fixture.triangle.mockResolvedValue(triangle("0.6")); // $1,200 at $2,000 per ETH
    show("1000");
    expect(screen.getByLabelText("Triangular funding")).toHaveValue("FLASH");
    expect(screen.getByLabelText("Maximum borrow (WETH)")).toHaveValue(256);
    // Auto-Submit starts off: a qualified trade is only reported until it is switched on.
    expect(await line(/'Auto-Submit to Wallet' is OFF/)).toBeInTheDocument();
    expect(fixture.write).not.toHaveBeenCalled();
    fireEvent.click(document.getElementById("autoSubmit")!);
    await waitFor(() => expect(fixture.write).toHaveBeenCalled(), { timeout: 8000 });
    expect(fixture.triangle.mock.calls[0]?.[4]).toBe(eth("256"));
    // The re-quote before sending goes through the scanned middle asset only.
    expect(
      (fixture.triangle.mock.calls.at(-1)?.[1] as { candidates: unknown[] }).candidates
    ).toEqual([cbBTC]);
    const request = fixture.write.mock.calls[0]?.[0] as {
      functionName: string;
      args: readonly [Address, bigint, bigint, Address, ReadonlyArray<{ callData: `0x${string}` }>];
    };
    expect(request.functionName).toBe("executeGenericArbitrage");
    expect(request.args[0]).toBe(WETH);
    expect(request.args[1]).toBe(BORROWED);
    expect(request.args[2]).toBeGreaterThanOrEqual(eth("0.5")); // the $1,000 target, on-chain
    const last = decodeFunctionData({
      abi: UNISWAP_V3_SWAP_ROUTER_02_ABI,
      data: request.args[4].at(-1)!.callData,
    });
    expect(
      (last.args?.[0] as { amountOutMinimum: bigint }).amountOutMinimum
    ).toBeGreaterThanOrEqual(BORROWED + eth("0.032") + eth("0.5"));
  }, 12_000);

  it("holds a route below the target and logs its size, costs and net", async () => {
    fixture.triangle.mockResolvedValue(triangle("0.1")); // $200
    show("1000");
    expect(
      await line(
        /\[TRIANGULAR #123\].*borrowing 64 WETH \| Swap delta: \$264\.00 \| Aave fee: -\$64\.00 \| .*Target: \$1000\.00/
      )
    ).toBeInTheDocument();
    expect(await line(/below your minimum target of \$1000\.00/)).toBeInTheDocument();
    expect(fixture.write).not.toHaveBeenCalled();
  }, 12_000);

  it("can be switched back to wallet funding", async () => {
    fixture.triangle.mockResolvedValue(triangle("0.1"));
    show("1000");
    fireEvent.change(screen.getByLabelText("Triangular funding"), { target: { value: "WALLET" } });
    expect(screen.queryByLabelText("Maximum borrow (WETH)")).toBeNull();
    const before = fixture.triangle.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 3200)); // one more 2.8 s scan
    expect(fixture.triangle.mock.calls).toHaveLength(before);
  }, 12_000);
});
