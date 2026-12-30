import { MemoryRouter } from "react-router-dom";

import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import ChainsDashboard from "./ChainsDashboard";

import type { ChainRegistry } from "@/lib/chains/registry";

const state = vi.hoisted(() => ({
  data: undefined as ChainRegistry | undefined,
  isPending: false,
  error: null as Error | null,
  refetch: vi.fn(),
}));
vi.mock("@/lib/chains/registry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/chains/registry")>()),
  useChainRegistry: () => state,
}));

const snapshot: ChainRegistry = {
  version: 1,
  generatedAt: "2026-12-29T00:00:00.000Z",
  sourceUpdatedAt: "2026-12-29T00:00:00.000Z",
  tvlUpdatedAt: "2026-12-29T00:00:00.000Z",
  sources: [],
  reachability: {
    checkedAt: "2026-12-29T00:00:00.000Z",
    catalogChains: 200,
    reachableChains: 2,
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
      ],
      explorers: [],
      infoURL: null,
      isTestnet: false,
      tvl: 6_000_000_000,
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
      tvl: 4_000_000_000,
    },
  ],
};

beforeEach(() => {
  state.data = snapshot;
});

describe("network dashboard", () => {
  it("marks DEX-supported chains in the TVL leaderboard with quick trade links", () => {
    render(
      <MemoryRouter>
        <ChainsDashboard />
      </MemoryRouter>
    );
    expect(screen.getAllByText("DEX trading")).toHaveLength(1);
    const tradeLinks = screen.getAllByRole("link", { name: "Trade" });
    expect(tradeLinks).toHaveLength(1);
    expect(tradeLinks[0]).toHaveAttribute("href", "/swap");
  });
});
