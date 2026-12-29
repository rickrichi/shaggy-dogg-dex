import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RecentWinners } from "./RecentWinners";

import type { Winner } from "@/lib/amm/recent-winners";

const fixture = vi.hoisted(() => ({ scan: vi.fn(), head: vi.fn() }));
vi.mock("viem", async (original) => ({
  ...(await original<typeof import("viem")>()),
  createPublicClient: () => ({ getBlockNumber: fixture.head }),
}));
vi.mock("@/lib/amm/gas-cost", () => ({ liveEthUsd: async () => 2_000 }));
vi.mock("@/lib/amm/recent-winners", async (original) => ({
  ...(await original<typeof import("@/lib/amm/recent-winners")>()),
  scanWinners: (...args: unknown[]) => fixture.scan(...args),
}));

const WETH = "0x4200000000000000000000000000000000000006";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const AERO = "0x3f5bF3EdAc59d650D8fDf9657a71F2f904A3a4Ee";
const winner = (digit: string, more: Partial<Winner>): Winner => ({
  hash: `0x${digit.repeat(64)}`,
  block: 1,
  atMs: Date.now(),
  swaps: 3,
  tokens: [WETH, USDC.toLowerCase(), AERO.toLowerCase()],
  symbols: ["WETH", "USDC", "AERO (new)"],
  netUsd: 1.86,
  ...more,
});
const show = () =>
  render(
    <RecentWinners
      weth={WETH}
      usdc={USDC}
      candidates={[{ symbol: "AERO (new)", address: AERO, decimals: 18 }]}
    />
  );

beforeEach(() => {
  fixture.head.mockReset().mockResolvedValue(10_000n);
  fixture.scan.mockReset().mockResolvedValue({ winners: [], scannedTo: 10_000n, unread: 0 });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
});
afterEach(() => vi.unstubAllGlobals());

describe("RecentWinners", () => {
  it("lists winners best first with proof links and coin coverage", async () => {
    fixture.scan.mockResolvedValueOnce({
      winners: [
        winner("a", {}),
        winner("b", { netUsd: 4, swaps: 2, tokens: [WETH, "0x1"], symbols: ["WETH", "NEWCOIN"] }),
      ],
      scannedTo: 10_000n,
      unread: 0,
    });
    show();
    expect(await screen.findByText("+$4.00")).toBeVisible();
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows[0]).toHaveTextContent("+$4.00WETH · NEWCOIN2No");
    expect(rows[1]).toHaveTextContent("+$1.86WETH · USDC · AERO (new)3 (triangle)Yes");
    expect(screen.getAllByRole("link")[1]).toHaveAttribute(
      "href",
      `https://basescan.org/tx/0x${"a".repeat(64)}`
    );
  });

  it("restores saved winners and ignores damaged ones", async () => {
    const saved = JSON.stringify([winner("a", {}), { hash: "javascript:alert(1)" }, null]);
    vi.stubGlobal("localStorage", { getItem: () => saved, setItem: vi.fn(), removeItem: vi.fn() });
    show();
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(await screen.findByText(/blocks checked this visit/)).toBeVisible();
  });

  it("asks again before saying Base cannot be read", async () => {
    fixture.scan
      .mockRejectedValueOnce(new Error("one provider refused"))
      .mockResolvedValue({ winners: [winner("a", {})], scannedTo: 10_000n, unread: 0 });
    show();
    expect(await screen.findByText("+$1.86")).toBeVisible();
    expect(screen.queryByText(/unavailable right now/)).toBeNull();
  });

  it("says so when Base cannot be read", async () => {
    fixture.scan.mockRejectedValue(new Error("rpc down"));
    show();
    expect(await screen.findByText(/unavailable right now/)).toBeVisible();
    expect(screen.getByText("No winners found yet.")).toBeVisible();
  });
});
