import { MemoryRouter } from "react-router-dom";

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import Chains from "./Chains";

import type { ChainRegistry } from "@/lib/chains/registry";

const state = vi.hoisted(() => ({
  data: undefined as ChainRegistry | undefined,
  isPending: false,
  error: null as Error | null,
  refetch: vi.fn(),
  addChain: vi.fn(),
  switchNetwork: vi.fn(),
  isConnected: true,
  currentChainId: 8453 as number | undefined,
}));
vi.mock("@/lib/chains/registry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/chains/registry")>()),
  useChainRegistry: () => state,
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
    reachableChains: 3,
    checkedEndpoints: 200,
  },
  chains: [
    {
      chainId: 1,
      name: "Ethereum Mainnet",
      shortName: "eth",
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
      rpc: [
        {
          url: "https://rpc.example.org",
          tracking: "none",
          verifiedAt: "2026-12-29T00:00:00.000Z",
          height: "100",
        },
      ],
      explorers: [],
      infoURL: null,
      isTestnet: false,
      tvl: 100,
    },
    {
      chainId: 56,
      name: "BNB Smart Chain Mainnet",
      shortName: "bnb",
      nativeCurrency: { name: "BNB", symbol: "BNB", decimals: 18 },
      rpc: [
        {
          url: "https://bsc.example.org",
          tracking: "none",
          verifiedAt: "2026-12-29T00:00:00.000Z",
          height: "100",
        },
      ],
      explorers: [],
      infoURL: null,
      isTestnet: false,
      tvl: 50,
    },
    {
      chainId: 11155111,
      name: "Sepolia",
      shortName: "sep",
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
      rpc: [
        {
          url: "https://sepolia.example.org",
          tracking: "none",
          verifiedAt: "2026-12-29T00:00:00.000Z",
          height: "100",
        },
      ],
      explorers: [],
      infoURL: null,
      isTestnet: true,
      tvl: null,
    },
  ],
};
function renderPage() {
  return render(
    <MemoryRouter>
      <Chains />
    </MemoryRouter>
  );
}
beforeEach(() => {
  state.data = snapshot;
  state.isPending = false;
  state.error = null;
});

describe("native chain directory", () => {
  it("shows loading and recoverable errors", () => {
    state.data = undefined;
    state.isPending = true;
    const view = renderPage();
    expect(screen.getByRole("status")).toHaveTextContent("Loading chain directory");
    state.isPending = false;
    state.error = new Error("Snapshot unavailable");
    view.rerender(
      <MemoryRouter>
        <Chains />
      </MemoryRouter>
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Snapshot unavailable");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(state.refetch).toHaveBeenCalledOnce();
  });

  it("filters by network and chain ID and distinguishes reachability from trading support", () => {
    renderPage();
    expect(screen.getByRole("link", { name: "Ethereum Mainnet" })).toHaveAttribute(
      "href",
      "/chains/1"
    );
    expect(screen.queryByRole("link", { name: "Sepolia" })).toBeNull();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "testnet" } });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "11155111" } });
    expect(screen.getByRole("link", { name: "Sepolia" })).toBeVisible();
    expect(screen.getByText("1 reachable networks found")).toBeVisible();
    expect(screen.getByText(/does not enable trading support/)).toBeVisible();
  });

  it("offers a clear-filter action after a search with no results", () => {
    renderPage();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "nonexistent" } });
    expect(screen.getByText("No matching networks")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByRole("link", { name: "Sepolia" })).toBeVisible();
  });

  it("highlights DEX-supported chains, filters to them, and exposes Trade and Switch actions", () => {
    renderPage();
    expect(screen.getByText("DEX trading")).toBeVisible();
    expect(screen.getByRole("link", { name: "Trade on DEX" })).toHaveAttribute("href", "/swap");
    fireEvent.click(screen.getByRole("button", { name: "Switch network" }));
    expect(state.switchNetwork).toHaveBeenCalledExactlyOnceWith(1, "Ethereum Mainnet");

    expect(screen.getByRole("link", { name: "BNB Smart Chain Mainnet" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "DEX supported" }));
    expect(screen.queryByRole("link", { name: "BNB Smart Chain Mainnet" })).toBeNull();
    expect(screen.getByRole("link", { name: "Ethereum Mainnet" })).toBeVisible();
  });
});
