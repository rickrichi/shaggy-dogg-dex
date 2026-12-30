import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useAddEthereumChain } from "./useAddEthereumChain";

import type { Chain } from "@/lib/chains/registry";

const mock = vi.hoisted(() => ({
  connected: false,
  chainId: undefined as number | undefined,
  request: vi.fn(),
  getProvider: vi.fn(),
  switchChainAsync: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));
vi.mock("wagmi", () => ({
  useAccount: () => ({
    isConnected: mock.connected,
    chainId: mock.chainId,
    connector: mock.connected ? { getProvider: mock.getProvider } : undefined,
  }),
  useSwitchChain: () => ({
    switchChainAsync: mock.switchChainAsync,
  }),
}));
vi.mock("sonner", () => ({ toast: { success: mock.success, error: mock.error, info: mock.info } }));
const chain: Chain = {
  chainId: 8453,
  name: "Base",
  shortName: "base",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpc: [
    {
      url: "https://mainnet.base.org",
      tracking: "unspecified",
      verifiedAt: "2026-12-29T00:00:00.000Z",
      height: "100",
    },
    {
      url: "https://base.example.org",
      tracking: "none",
      verifiedAt: "2026-12-29T00:00:00.000Z",
      height: "100",
    },
  ],
  explorers: [],
  infoURL: null,
  isTestnet: false,
  tvl: null,
};

beforeEach(() => {
  mock.connected = false;
  mock.chainId = undefined;
  mock.getProvider.mockResolvedValue({ request: mock.request });
  mock.request.mockResolvedValue(null);
  mock.switchChainAsync.mockResolvedValue(undefined);
});

describe("add network through the active wallet", () => {
  it("opens the existing connection dialog without sending a wallet request", async () => {
    const event = vi.fn();
    window.addEventListener("shaggy:open-wallet-connect", event);
    const { result } = renderHook(() => useAddEthereumChain());
    await act(() => result.current.addChain(chain));
    expect(event).toHaveBeenCalledOnce();
    expect(mock.getProvider).not.toHaveBeenCalled();
    window.removeEventListener("shaggy:open-wallet-connect", event);
  });

  it("uses the active connector and sends only the explicitly selected HTTPS endpoint", async () => {
    mock.connected = true;
    const { result } = renderHook(() => useAddEthereumChain());
    await act(() => result.current.addChain(chain, "https://mainnet.base.org"));
    expect(mock.getProvider).toHaveBeenCalledOnce();
    expect(mock.request).toHaveBeenCalledExactlyOnceWith({
      method: "wallet_addEthereumChain",
      params: [
        {
          chainId: "0x2105",
          chainName: "Base",
          nativeCurrency: chain.nativeCurrency,
          rpcUrls: ["https://mainnet.base.org"],
        },
      ],
    });
    expect(result.current.pendingChainId).toBeNull();
  });

  it("reports wallet cancellation without retrying or switching the chain", async () => {
    mock.connected = true;
    mock.request.mockRejectedValue({ code: 4001 });
    const { result } = renderHook(() => useAddEthereumChain());
    await act(() => result.current.addChain(chain));
    expect(result.current.error).toBe("Network request cancelled in your wallet.");
    expect(mock.request).toHaveBeenCalledOnce();
    expect(mock.success).not.toHaveBeenCalled();
  });

  it("refuses an endpoint absent from the selected chain", async () => {
    mock.connected = true;
    const { result } = renderHook(() => useAddEthereumChain());
    await act(() => result.current.addChain(chain, "https://unlisted.example.org"));
    expect(mock.getProvider).not.toHaveBeenCalled();
    expect(mock.request).not.toHaveBeenCalled();
    expect(result.current.error).toContain("Select a public HTTPS RPC");
  });

  it("switches networks through wagmi and skips redundant switches when already active", async () => {
    mock.connected = true;
    mock.chainId = 1;
    const { result, rerender } = renderHook(() => useAddEthereumChain());
    await act(() => result.current.switchNetwork(8453, "Base"));
    expect(mock.switchChainAsync).toHaveBeenCalledExactlyOnceWith({ chainId: 8453 });
    expect(result.current.switchingChainId).toBeNull();

    mock.switchChainAsync.mockClear();
    mock.chainId = 8453;
    rerender();
    await act(() => result.current.switchNetwork(8453, "Base"));
    expect(mock.switchChainAsync).not.toHaveBeenCalled();
  });

  it("opens the wallet modal when switching while disconnected", async () => {
    const event = vi.fn();
    window.addEventListener("shaggy:open-wallet-connect", event);
    const { result } = renderHook(() => useAddEthereumChain());
    await act(() => result.current.switchNetwork(8453, "Base"));
    expect(event).toHaveBeenCalledOnce();
    expect(mock.switchChainAsync).not.toHaveBeenCalled();
    window.removeEventListener("shaggy:open-wallet-connect", event);
  });
});
