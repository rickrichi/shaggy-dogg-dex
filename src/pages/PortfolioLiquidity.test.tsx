import { MemoryRouter } from "react-router-dom";

import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import Portfolio from "./Portfolio";

const state = vi.hoisted(() => ({ tokens: [] as Array<Record<string, unknown>> }));
vi.mock("wagmi", () => ({
  useAccount: () => ({ address: "0x88315fb3A3dC6ce4c997caeCdc74637C72857d28", isConnected: true }),
  useChainId: () => 8453,
}));
vi.mock("@/components/StakedHoldingsCard", () => ({ StakedHoldingsCard: () => null }));
vi.mock("@/hooks/usePortfolio", () => ({
  usePortfolio: () => ({
    tokens: state.tokens,
    summary: {
      totalValue: 0,
      totalTokens: state.tokens.length,
      topChain: "Base",
      biggestHolding: null,
      percentChange24h: 0,
    },
    isLoading: false,
    pricesUnavailable: true,
    refetch: vi.fn(),
  }),
}));
const token = (address: string, symbol: string, extra: Record<string, unknown> = {}) => ({
  key: symbol,
  address,
  symbol,
  name: symbol,
  decimals: 18,
  chainId: 8453,
  balance: "1000000000000000000",
  balanceFormatted: "1",
  usdValue: 0,
  priceUsd: 0,
  ...extra,
});
const show = () =>
  render(
    <MemoryRouter>
      <Portfolio />
    </MemoryRouter>
  );

describe("Portfolio liquidity entry points", () => {
  beforeEach(() => {
    state.tokens = [];
  });

  it("offers an independent liquidity journey for eligible Base holdings", () => {
    const sd = "0x051c758521971f5c5a84edaf18eea12854375469";
    const usdc = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
    state.tokens = [token(sd, "SD"), token(usdc, "USDC", { decimals: 6, balance: "1000000" })];
    show();
    expect(
      screen
        .getAllByRole("link", { name: "Add liquidity" })
        .map((link) => link.getAttribute("href"))
    ).toEqual([`/liquidity?version=add&token=${sd}`, `/liquidity?version=add&token=${usdc}`]);
  });

  it("does not offer native/WETH self-pairs, restricted receipts, zero holdings or other chains", () => {
    state.tokens = [
      token("0x0000000000000000000000000000000000000000", "ETH"),
      token("0x4200000000000000000000000000000000000006", "WETH"),
      token("0x1aEB45Fd7B6C59B52da3e41558410F306CBaa56C", "EQX"),
      token("0xc3d1e0b1cd05081bd7af4cf87f681512e3e90917", "SD-LP"),
      token("0x051c758521971f5c5a84edaf18eea12854375469", "SD", { chainId: 1 }),
      token("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", "USDC", {
        balance: "0",
        balanceFormatted: "0",
      }),
    ];
    show();
    expect(screen.queryByRole("link", { name: "Add liquidity" })).toBeNull();
  });

  it("shows meaningful tiny balances with exact values available", () => {
    state.tokens = [
      token("0x4200000000000000000000000000000000000006", "WETH", {
        balance: "72078016647",
        balanceFormatted: "0.000000072078016647",
      }),
    ];
    show();
    const value = screen.getByTitle("0.000000072078016647 WETH");
    expect(value.textContent).toContain("0.000000072078");
    expect(value.textContent).not.toBe("0");
  });
});
