import { beforeEach, describe, expect, it, vi } from "vitest";

import { flashBorrowSizes, liveSizedFlash, routeLabel } from "./flash-preview";

import type { Address } from "viem";
import type { FlashSearch, FlashSearchRow } from "./flash-search";

const mocks = vi.hoisted(() => ({
  rows: [] as FlashSearchRow[],
  rpcUnavailable: 0,
  premiumBps: 5,
  calls: [] as unknown[][],
  available: 0n,
  rowsFor: null as null | ((sizes: readonly bigint[]) => FlashSearchRow[]),
}));

vi.mock("./flash-routes", async (importActual) => ({
  ...(await importActual<typeof import("./flash-routes")>()),
  readAavePremiumBps: () => Promise.resolve(mocks.premiumBps),
  readAaveAvailable: () => Promise.resolve(mocks.available),
}));
vi.mock("./flash-search", async (importActual) => ({
  ...(await importActual<typeof import("./flash-search")>()),
  searchFlashCycles: (...args: unknown[]): Promise<FlashSearch> => {
    mocks.calls.push(args);
    const sizes = (args[5] as { sizes?: readonly bigint[] } | undefined)?.sizes;
    const rows = mocks.rowsFor && sizes ? mocks.rowsFor(sizes) : mocks.rows;
    return Promise.resolve({
      asset: args[2] as "USDC" | "WETH",
      requestedPrincipal: args[3] as bigint,
      sizes: sizes ?? [args[3] as bigint],
      premiumBps: args[4] as number,
      candidates: 1,
      pairs: 3,
      routesScreened: 8,
      fullPathsVerified: rows.length,
      quoteCalls: 1,
      rpcRetries: 0,
      rpcUnavailable: mocks.rpcUnavailable,
      rows,
    });
  },
}));

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as Address;
const WETH = "0x4200000000000000000000000000000000000006" as Address;
const CBBTC = "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf" as Address;
const venues = {
  uniswapV3Quoter: "0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a" as Address,
  uniswapV3Router: "0x2626664c2603336E57B271c5C0b26F421741e481" as Address,
  aerodromeRouter: "0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43" as Address,
  aerodromeFactory: "0x420DD381b31aEf6683db6B902084cB0FFECe40Da" as Address,
  weth: WETH,
  usdc: USDC,
  candidates: [{ symbol: "cbBTC", address: CBBTC, decimals: 8 }],
};
const client = { readContract: vi.fn(), multicall: vi.fn() } as never;
const POOL = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5" as Address;
const cbBTC = { symbol: "cbBTC", address: CBBTC, decimals: 8 };
const HOPS: FlashSearchRow["hops"] = [
  {
    from: USDC,
    to: CBBTC,
    pool: { venue: "AERODROME", stable: false },
    amountIn: 1n,
    amountOut: 1n,
  },
  { from: CBBTC, to: WETH, pool: { venue: "UNISWAP", fee: 500 }, amountIn: 1n, amountOut: 1n },
  { from: WETH, to: USDC, pool: { venue: "UNISWAP", fee: 100 }, amountIn: 1n, amountOut: 1n },
];
function row(principal: bigint, out: bigint): FlashSearchRow {
  const premium = (principal * 5n + 9_999n) / 10_000n;
  return {
    candidate: cbBTC,
    direction: "ASSET_MID_BASE_ASSET",
    principal,
    tokens: [USDC, CBBTC, WETH, USDC],
    hops: HOPS,
    amountOut: out,
    premium,
    owed: principal + premium,
    edge: out - principal - premium,
  };
}

describe("liveSizedFlash results", () => {
  beforeEach(() => {
    mocks.rows = [];
    mocks.rpcUnavailable = 0;
    mocks.premiumBps = 5;
    mocks.calls = [];
    mocks.available = 10n ** 30n;
    mocks.rowsFor = null;
  });

  it("returns the search's best route, including a smaller selected borrow size", async () => {
    mocks.rows = [row(25_000_000n, 25_020_000n), row(100_000_000n, 99_945_939n)];
    const p = await liveSizedFlash(client, venues, POOL, "USDC", 100_000_000n);
    expect(mocks.calls[0]?.slice(2, 5)).toEqual(["USDC", 100_000_000n, 5]);
    expect(p.kind).toBe("route");
    if (p.kind !== "route") return;
    expect(p.principal).toBe(25_000_000n);
    expect(p.premium).toBe(12_500n);
    expect(p.edge).toBe(7_500n);
    expect(p.cycle).toEqual({
      tokens: [USDC, CBBTC, WETH, USDC],
      hops: HOPS,
      amountOut: 25_020_000n,
    });
    expect(p.direction).toBe("ASSET_MID_BASE_ASSET");
    expect(p.search.rows[0]?.principal).toBe(25_000_000n);
  });

  it("reports the loss before gas when even the best route returns less than it owes", async () => {
    mocks.rows = [row(100_000_000n, 99_945_939n)];
    const p = await liveSizedFlash(client, venues, POOL, "USDC", 100_000_000n);
    expect(p.kind === "route" && p.edge).toBe(-104_061n);
  });

  it("holds for other assets or a zero amount without searching", async () => {
    expect(await liveSizedFlash(client, venues, POOL, "DAI", 1n)).toMatchObject({ kind: "held" });
    expect(await liveSizedFlash(client, venues, POOL, "USDC", 0n)).toMatchObject({
      kind: "held",
    });
    expect(mocks.calls).toHaveLength(0);
  });

  it("holds when nothing verifies, and says so when RPC gaps are the reason", async () => {
    expect(await liveSizedFlash(client, venues, POOL, "WETH", 10n ** 18n)).toMatchObject({
      kind: "held",
      reason: expect.stringMatching(
        /No complete cycle quotes on any Uniswap V3, Aero or Aerodrome pool/
      ),
    });
    mocks.rpcUnavailable = 7;
    expect(await liveSizedFlash(client, venues, POOL, "WETH", 10n ** 18n)).toMatchObject({
      kind: "held",
      reason: expect.stringMatching(/RPC errors left 7 quotes unavailable/),
    });
  });
});

describe("liveSizedFlash", () => {
  const E = 10n ** 18n;
  // A route whose profit peaks at `peak` WETH and falls away on both sides.
  const peaked = (peak: bigint, height: bigint) => (sizes: readonly bigint[]) =>
    sizes
      .map((size) => {
        const base = row(size, 0n);
        const off = size > peak ? size - peak : peak - size;
        const edge = height - off / 100n;
        return { ...base, edge, amountOut: base.owed + edge };
      })
      .sort((a, b) => (a.edge > b.edge ? -1 : 1));
  const sizesOf = (call: number) => (mocks.calls[call]![5] as { sizes: bigint[] }).sizes;

  beforeEach(() => {
    mocks.calls = [];
    mocks.rows = [];
    mocks.rpcUnavailable = 0;
    mocks.available = 18_000n * E;
    mocks.rowsFor = null;
  });

  it("checks every route at the smallest size and goes no further when none pays", async () => {
    mocks.rowsFor = peaked(4n * E, -E);
    const p = await liveSizedFlash(client, venues, POOL, "WETH", 256n * E, true);
    expect(mocks.calls).toHaveLength(1);
    expect(mocks.calls[0]!.slice(2)).toEqual([
      "WETH",
      256n * E,
      5,
      { sizes: [E / 16n], trianglesOnly: true },
    ]);
    expect(p).toMatchObject({ kind: "route", principal: E / 16n });
  });

  it("moves the borrow to where a paying route's profit peaks", async () => {
    mocks.rowsFor = peaked(48n * E, 2n * E);
    const p = await liveSizedFlash(client, venues, POOL, "WETH", 256n * E, true);
    expect(sizesOf(1)).toEqual([256n * E, 64n * E, 16n * E, 4n * E, E, E / 4n]);
    expect(sizesOf(2)).toEqual([128n * E, 32n * E]);
    expect(sizesOf(3)).toEqual([96n * E, 48n * E]);
    expect(p).toMatchObject({ kind: "route", principal: 48n * E, edge: 2n * E });
    // The reported search covers every size quoted, largest first.
    expect(p.search?.sizes).toHaveLength(11);
    expect(p.search?.sizes[0]).toBe(256n * E);
  });

  it("never borrows more than Aave holds or the maximum entered", async () => {
    mocks.rowsFor = peaked(1_000n * E, 20n * E);
    mocks.available = 100n * E;
    const p = await liveSizedFlash(client, venues, POOL, "WETH", 256n * E, true);
    expect(mocks.calls.flatMap((_, i) => sizesOf(i)).every((s) => s <= 100n * E)).toBe(true);
    expect(p).toMatchObject({ principal: 100n * E });
  });

  it("holds when there is nothing to borrow or no route verifies", async () => {
    expect((await liveSizedFlash(client, venues, POOL, "WETH", 0n, true)).kind).toBe("held");
    mocks.available = 0n;
    expect((await liveSizedFlash(client, venues, POOL, "WETH", E, true)).kind).toBe("held");
    expect(mocks.calls).toHaveLength(0);
    mocks.available = E;
    expect((await liveSizedFlash(client, venues, POOL, "WETH", E, true)).kind).toBe("held");
  });

  it("also searches round trips for the Aave strategy", async () => {
    mocks.rowsFor = peaked(4n * E, -E);
    await liveSizedFlash(client, venues, POOL, "USDC", 25_600_000_000n);
    expect(mocks.calls[0]!.slice(2)).toEqual([
      "USDC",
      25_600_000_000n,
      5,
      { sizes: [100_000_000n], trianglesOnly: false },
    ]);
  });

  it("finds a small profitable loan under a very large maximum", async () => {
    const usdc = 1_000_000n;
    mocks.available = 10n ** 30n;
    mocks.rowsFor = peaked(2_000n * usdc, 19n * usdc);
    const p = await liveSizedFlash(client, venues, POOL, "USDC", 2_500_000n * usdc);
    if (p.kind !== "route") throw new Error("expected a route");
    expect(p.edge).toBeGreaterThan(0n);
    expect(p.principal).toBeGreaterThan(1_000n * usdc);
    expect(p.principal).toBeLessThan(3_000n * usdc);
  });

  it("steps from the maximum down to the smallest loan", () => {
    expect(flashBorrowSizes(1_600n, 100n)).toEqual([1_600n, 400n, 100n]);
    expect(flashBorrowSizes(3n, 100n)).toEqual([3n]);
  });
});

describe("routeLabel", () => {
  it("names USDC, WETH and candidates", () => {
    expect(routeLabel([USDC, CBBTC, WETH, USDC], venues)).toBe("USDC → cbBTC → WETH → USDC");
  });
});
