import { type ReactNode } from "react";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { decodeFunctionData, parseEther, zeroAddress } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAccount, useBalance, usePublicClient, useWalletClient } from "wagmi";

import { UNISWAP_V2_ROUTER_ABI } from "@/config/abis";
import { BASE_MAINNET_TOKENS, type Token } from "@/config/tokens";
import { getRoutePriceImpact } from "@/lib/amm/price-impact";
import { quoteSmartRoutes, routeCandidates } from "@/lib/amm/smart-routing";
import { SWAP_FEE_ROUTER_ABI } from "@/lib/amm/swap-fee";

import { useSwap } from "./useSwap";

const FEE_ROUTER = "0x00000000000000000000000000000000000FEe01" as const;

vi.mock("wagmi", () => ({
  useAccount: vi.fn(),
  useBalance: vi.fn(),
  usePublicClient: vi.fn(),
  useWalletClient: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), loading: vi.fn() } }));
vi.mock("@/lib/amm/price-impact", async (original) => ({
  ...(await original<typeof import("@/lib/amm/price-impact")>()),
  getRoutePriceImpact: vi.fn(),
}));
vi.mock("@/lib/amm/smart-routing", async (original) => ({
  ...(await original<typeof import("@/lib/amm/smart-routing")>()),
  quoteSmartRoutes: vi.fn(),
}));
// SwapFeeRouter "deployed" on Base for these tests.
vi.mock("@/lib/amm/swap-fee", async (original) => {
  const actual = await original<typeof import("@/lib/amm/swap-fee")>();
  return {
    ...actual,
    swapFeeRouterFor: (chainId: number | undefined) =>
      chainId === 8453 ? "0x00000000000000000000000000000000000FEe01" : undefined,
  };
});

const eth = BASE_MAINNET_TOKENS.find((t) => t.address === "native")!;
const usdc = BASE_MAINNET_TOKENS.find((t) => t.symbol === "USDC")!;
const sd = BASE_MAINNET_TOKENS.find((t) => t.symbol === "SD")!;
const account = "0x0000000000000000000000000000000000000001";
const output = parseEther("100");
const wallet = { getChainId: vi.fn(), getAddresses: vi.fn(), writeContract: vi.fn() };
const client = {
  chain: { id: 8453 },
  getBlockNumber: vi.fn(),
  readContract: vi.fn(),
  simulateContract: vi.fn(),
  waitForTransactionReceipt: vi.fn(),
};

function setup(sell: Token = eth, buy: Token = sd, amount = "0.01") {
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={cache}>{children}</QueryClientProvider>
  );
  const hook = renderHook(() => useSwap(sell, buy), { wrapper });
  act(() => hook.result.current.actions.setSellAmount(amount));
  return hook;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useAccount).mockReturnValue({
    address: account,
    chainId: 8453,
    isConnected: true,
  } as unknown as ReturnType<typeof useAccount>);
  vi.mocked(useBalance).mockReturnValue({
    data: { value: parseEther("10"), decimals: 18, symbol: "ETH", formatted: "10" },
    refetch: vi.fn(),
  } as unknown as ReturnType<typeof useBalance>);
  vi.mocked(useWalletClient).mockReturnValue({ data: wallet } as unknown as ReturnType<
    typeof useWalletClient
  >);
  vi.mocked(usePublicClient).mockReturnValue(
    client as unknown as ReturnType<typeof usePublicClient>
  );
  vi.mocked(getRoutePriceImpact).mockResolvedValue(1);
  wallet.getChainId.mockResolvedValue(8453);
  wallet.getAddresses.mockResolvedValue([account]);
  wallet.writeContract.mockResolvedValue("0x123");
  client.getBlockNumber.mockResolvedValue(101n);
  client.readContract.mockResolvedValue([0n, output]);
  client.simulateContract.mockResolvedValue({ request: {} });
  client.waitForTransactionReceipt.mockResolvedValue({ status: "success" });
});

describe("/swap interface fee through SwapFeeRouter", () => {
  it("quotes the post-fee amount, shows the fee and swaps ETH through the fee router", async () => {
    const route = routeCandidates(eth, sd).find((r) => r.venue === "Uniswap V2")!;
    vi.mocked(quoteSmartRoutes).mockImplementation(async () => ({
      quotes: [{ route, output }],
      best: { route, output },
      excluded: [],
      blockNumber: 100n,
      observedAt: Date.now(),
    }));
    const { result } = setup();
    const net = parseEther("0.01") - (parseEther("0.01") * 25n) / 10_000n;
    await waitFor(() => expect(result.current.swap.canSwap).toBe(true));
    expect(quoteSmartRoutes).toHaveBeenCalledWith(client, eth, sd, net);
    expect(result.current.quote.interfaceFee).toBe("0.000025");

    await act(() => result.current.swap.execute(result.current.quote.id));
    const sent = client.simulateContract.mock.calls.at(-1)![0];
    expect(sent).toMatchObject({
      address: FEE_ROUTER,
      functionName: "swap",
      value: parseEther("0.01"),
      account,
    });
    const [tokenIn, amountIn, router, data] = sent.args;
    expect([tokenIn, amountIn, router]).toEqual([zeroAddress, parseEther("0.01"), route.router]);
    // The wrapped venue call is the same V2 swap the page builds, to the user, for the full output
    // minimum; the router sends ETH value only through the fee router.
    const inner = decodeFunctionData({ abi: UNISWAP_V2_ROUTER_ABI, data });
    expect(inner.functionName).toBe("swapExactETHForTokens");
    expect(inner.args![2]).toBe(account);
    // The fee router call itself encodes cleanly against the contract ABI.
    expect(sent.abi).toBe(SWAP_FEE_ROUTER_ABI);
  });

  it("approves the fee router, not the venue router, for the full ERC-20 input", async () => {
    const route = routeCandidates(usdc, sd).find((r) => r.venue === "Uniswap V2")!;
    vi.mocked(quoteSmartRoutes).mockImplementation(async () => ({
      quotes: [{ route, output }],
      best: { route, output },
      excluded: [],
      blockNumber: 100n,
      observedAt: Date.now(),
    }));
    client.readContract.mockImplementation(async (req: { functionName: string }) =>
      req.functionName === "allowance" ? 0n : [0n, output]
    );
    const { result } = setup(usdc, sd, "100");
    // An unknown allowance already counts as "needed", so wait for the allowance read itself.
    const allowanceRead = await waitFor(() => {
      const call = client.readContract.mock.calls.find(([req]) => req.functionName === "allowance");
      expect(call).toBeDefined();
      return call![0];
    });
    expect(allowanceRead.args).toEqual([account, FEE_ROUTER]);
    await waitFor(() => expect(result.current.quote.status).toBe("SUCCESS"));
    await act(() => result.current.approval.approve());
    const approve = client.simulateContract.mock.calls.find(
      ([req]) => req.functionName === "approve"
    )![0];
    expect(approve.args).toEqual([FEE_ROUTER, 100_000_000n]);
  });
});
