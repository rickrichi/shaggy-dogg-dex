import { MemoryRouter, Route, Routes } from "react-router-dom";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import ChainDetail from "./ChainDetail";

import type { ChainRegistry } from "@/lib/chains/registry";

const state = vi.hoisted(() => ({
  data: undefined as ChainRegistry | undefined,
  addChain: vi.fn(),
  switchNetwork: vi.fn(),
  isConnected: true,
  currentChainId: 1 as number | undefined,
}));
vi.mock("@/lib/chains/registry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/chains/registry")>()),
  useChainRegistry: () => ({ data: state.data, isPending: false, error: null, refetch: vi.fn() }),
}));
vi.mock("@/hooks/useAddEthereumChain", () => ({
  useAddEthereumChain: () => ({
    pendingChainId: null,
    switchingChainId: null,
    currentChainId: state.currentChainId,
    isConnected: state.isConnected,
    error: null,
    addChain: state.addChain,
    switchNetwork: state.switchNetwork,
  }),
}));

const snapshot: ChainRegistry = {
  version: 1,
  generatedAt: "2026-12-29T00:00:00.000Z",
  sourceUpdatedAt: "2026-01-17T00:00:00.000Z",
  tvlUpdatedAt: null,
  sources: [],
  reachability: {
    checkedAt: "2026-12-29T00:00:00.000Z",
    catalogChains: 200,
    reachableChains: 1,
    checkedEndpoints: 200,
  },
  chains: [
    {
      chainId: 8453,
      name: "Base",
      shortName: "base",
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
      rpc: [
        {
          url: "https://mainnet.base.org",
          tracking: "none",
          verifiedAt: "2026-12-29T00:00:00.000Z",
          height: "100",
        },
        {
          url: "https://base.example.org",
          tracking: "unspecified",
          verifiedAt: "2026-12-29T00:00:00.000Z",
          height: "100",
        },
      ],
      explorers: [],
      infoURL: null,
      isTestnet: false,
      tvl: 100,
    },
  ],
};
function renderPage(id = "8453") {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[`/chains/${id}`]}>
        <Routes>
          <Route path="/chains/:chain" element={<ChainDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}
beforeEach(() => {
  state.data = snapshot;
});

describe("native chain details", () => {
  it("does not probe automatically and lets users choose the wallet endpoint", () => {
    renderPage();
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole("radio")[1]!);
    fireEvent.click(screen.getByRole("button", { name: "Add to wallet" }));
    expect(state.addChain).toHaveBeenCalledExactlyOnceWith(
      snapshot.chains[0],
      "https://base.example.org"
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("shows a chain mismatch from a manual same-origin RPC probe", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          url: "https://mainnet.base.org",
          ok: false,
          height: null,
          latencyMs: null,
          checkedAt: "2026-12-29T00:00:00.000Z",
          error: "RPC chain ID mismatch",
        }),
        { headers: { "Content-Type": "application/json" } }
      )
    );
    renderPage();
    fireEvent.click(screen.getAllByRole("button", { name: "Check RPC" })[0]!);
    await waitFor(() => expect(screen.getByText("RPC chain ID mismatch")).toBeVisible());
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      "/api/chains/probe",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ chainId: 8453, url: "https://mainnet.base.org" }),
      })
    );
  });

  it("renders a helpful result for unknown chain IDs", () => {
    renderPage("99999");
    expect(screen.getByRole("heading", { name: "Network not found" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Browse networks" })).toHaveAttribute(
      "href",
      "/chains"
    );
  });

  it("shows DEX quick actions and copies verified RPC URLs to the clipboard", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    renderPage();
    expect(screen.getByText("DEX trading")).toBeVisible();
    expect(screen.getByRole("link", { name: "Trade on DEX" })).toHaveAttribute("href", "/swap");
    fireEvent.click(screen.getByRole("button", { name: "Switch network" }));
    expect(state.switchNetwork).toHaveBeenCalledExactlyOnceWith(8453, "Base");

    fireEvent.click(screen.getByRole("button", { name: "Copy URL: https://mainnet.base.org" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("https://mainnet.base.org"));

    expect(screen.getByRole("tabpanel")).toHaveTextContent("eth_blockNumber");
    fireEvent.click(screen.getByRole("tab", { name: "ethers v6" }));
    expect(screen.getByRole("tabpanel")).toHaveTextContent(
      'new JsonRpcProvider("https://mainnet.base.org", 8453)'
    );
    fireEvent.click(screen.getByRole("radio", { checked: false }));
    expect(screen.getByRole("tabpanel")).toHaveTextContent(
      'new JsonRpcProvider("https://base.example.org", 8453)'
    );
    fireEvent.click(screen.getByRole("tab", { name: "viem" }));
    expect(screen.getByRole("tabpanel")).toHaveTextContent('http("https://base.example.org")');
    fireEvent.click(screen.getByRole("button", { name: "Copy viem snippet" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenLastCalledWith(
        expect.stringContaining('transport: http("https://base.example.org")')
      )
    );
  });
});
