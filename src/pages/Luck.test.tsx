import { MemoryRouter } from "react-router-dom";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import Luck from "./Luck";

const E18 = 10n ** 18n;
const Q96 = 1n << 96n;
const START = 1_798_358_139n;
const PERIOD = 7_884_000n;
const NOW = START - 7n * 86_400n;

const mocks = vi.hoisted(() => ({
  panelProgram: "" as string,
}));

vi.mock("@/components/MrwdLpStakerPanel", () => ({
  MrwdLpStakerPanel: ({ program }: { program?: { symbol: string } }) => {
    mocks.panelProgram = program?.symbol ?? "MRWD";
    return <div data-testid="luck-panel" />;
  },
}));

// The launch price: 20B LUCK per WETH, sqrtPriceX96 = sqrt(2e10) · 2^96.
const SQRT = (141_421_356n * Q96) / 1_000n;

const read = ({ functionName, args }: { functionName: string; args?: readonly unknown[] }) => {
  const i = BigInt((args?.[0] as bigint | undefined) ?? 0n);
  const values: Record<string, unknown> = {
    periodCount: 16n,
    period: [
      {
        amount: 55_452_127_659n * E18 - i * E18 * 1_000_000_000n,
        startTime: START + i * PERIOD,
        endTime: START + (i + 1n) * PERIOD,
      },
      i === 0n ? 1 : 0,
    ],
    incentiveId: `0x${"ab".repeat(32)}`,
    incentives: [55_452_127_659n * E18, 0n, 0n],
    slot0: [SQRT, 237_199, 0, 0, 0, 0, true],
    liquidity: 2_825_856_377_008_407_368_442n,
    balanceOf: 10n ** 16n,
    positions: [0n, "0x", "0x", "0x", 3000, 223_320, 251_040, 2_825_856_377_008_407_368_442n],
  };
  return Promise.resolve(values[functionName]);
};

vi.mock("wagmi", () => ({
  usePublicClient: () => ({
    getBlock: () => Promise.resolve({ number: 1n, timestamp: NOW }),
    readContract: read,
  }),
}));

const renderPage = () =>
  render(
    <MemoryRouter>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <Luck />
      </QueryClientProvider>
    </MemoryRouter>
  );

describe("Luck page", () => {
  it("shows Quarter 1 from chain data: pot, daily rate, opening time and price", async () => {
    renderPage();
    expect(
      await screen.findByText(/55\.45B LUCK goes to LUCK\/WETH liquidity providers in Quarter 1/)
    ).toBeTruthy();
    expect(screen.getByText("Staking opens in")).toBeTruthy();
    expect(screen.getByText("2026-12-27 07:55:39 UTC")).toBeTruthy();
    expect(screen.getAllByText("607.7M").length).toBeGreaterThan(0);
    expect(screen.getByText("0.0500 ETH")).toBeTruthy();
    expect(screen.getByText("staking not open yet")).toBeTruthy();
  });

  it("lists all 16 quarters and marks only the funded one", async () => {
    renderPage();
    expect(await screen.findByText("Q16", { selector: "td" })).toBeTruthy();
    expect(screen.getAllByText("Funded, starts soon")).toHaveLength(1);
    expect(screen.getAllByText("Scheduled")).toHaveLength(15);
  });

  it("estimates a lone staker's reward as the whole daily pot", async () => {
    renderPage();
    expect(await screen.findByText("If you stake alone")).toBeTruthy();
    // Only the locked launch position is in range, and it cannot be staked: no competition.
    expect(screen.getAllByText(/100\.00% share/)).toHaveLength(1);
  });

  it("embeds the LUCK staking panel, links every contract, and states the risks", async () => {
    renderPage();
    await screen.findByText("If you stake alone");
    expect(screen.getByTestId("luck-panel")).toBeTruthy();
    expect(mocks.panelProgram).toBe("LUCK");
    expect(screen.getAllByRole("link", { name: /Basescan/ })).toHaveLength(8);
    expect(screen.getAllByRole("link", { name: /Source/ })).toHaveLength(6);
    expect(screen.getByText("Know the risks")).toBeTruthy();
  });
});
