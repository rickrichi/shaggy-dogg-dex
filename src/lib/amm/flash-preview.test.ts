import { beforeEach, describe, expect, it, vi } from "vitest";

import { liveFlashPreview, routeLabel } from "./flash-preview";

import type { Address } from "viem";
import type { FlashSearch, FlashSearchRow } from "./flash-search";

const mocks = vi.hoisted(() => ({
  rows: [] as FlashSearchRow[],
  rpcUnavailable: 0,
  premiumBps: 5,
  calls: [] as unknown[][],
}));

vi.mock("./flash-routes", async (importActual) => ({
  ...(await importActual<typeof import("./flash-routes")>()),
  readAavePremiumBps: () => Promise.resolve(mocks.premiumBps),
}));
vi.mock("./flash-search", async (importActual) => ({
  ...(await importActual<typeof import("./flash-search")>()),
  searchFlashCycles: (...args: unknown[]): Promise<FlashSearch> => {
    mocks.calls.push(args);
    return Promise.resolve({
      asset: args[2] as "USDC" | "WETH",
      requestedPrincipal: args[3] as bigint,
      sizes: [args[3] as bigint],
      premiumBps: args[4] as number,
      candidates: 1,
      pairs: 3,
      routesScreened: 8,
      fullPathsVerified: mocks.rows.length,
      quoteCalls: 1,
      rpcRetries: 0,
      rpcUnavailable: mocks.rpcUnavailable,
      rows: mocks.rows,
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

describe("liveFlashPreview", () => {
  beforeEach(() => {
    mocks.rows = [];
    mocks.rpcUnavailable = 0;
    mocks.premiumBps = 5;
    mocks.calls = [];
  });

  it("returns the search's best route, including a smaller selected borrow size", async () => {
    mocks.rows = [row(25_000_000n, 25_020_000n), row(100_000_000n, 99_945_939n)];
    const p = await liveFlashPreview(client, venues, POOL, "USDC", 100_000_000n);
    expect(mocks.calls[0]?.slice(2)).toEqual(["USDC", 100_000_000n, 5]);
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
    expect(p.search.rows).toHaveLength(2);
  });

  it("reports the loss before gas when even the best route returns less than it owes", async () => {
    mocks.rows = [row(100_000_000n, 99_945_939n)];
    const p = await liveFlashPreview(client, venues, POOL, "USDC", 100_000_000n);
    expect(p.kind === "route" && p.edge).toBe(-104_061n);
  });

  it("holds for other assets or a zero amount without searching", async () => {
    expect(await liveFlashPreview(client, venues, POOL, "DAI", 1n)).toMatchObject({ kind: "held" });
    expect(await liveFlashPreview(client, venues, POOL, "USDC", 0n)).toMatchObject({
      kind: "held",
    });
    expect(mocks.calls).toHaveLength(0);
  });

  it("holds when nothing verifies, and says so when RPC gaps are the reason", async () => {
    expect(await liveFlashPreview(client, venues, POOL, "WETH", 10n ** 18n)).toMatchObject({
      kind: "held",
      reason: expect.stringMatching(
        /No complete cycle quotes on any Uniswap V3, Aero or Aerodrome pool/
      ),
    });
    mocks.rpcUnavailable = 7;
    expect(await liveFlashPreview(client, venues, POOL, "WETH", 10n ** 18n)).toMatchObject({
      kind: "held",
      reason: expect.stringMatching(/RPC errors left 7 quotes unavailable/),
    });
  });
});

describe("routeLabel", () => {
  it("names USDC, WETH and candidates", () => {
    expect(routeLabel([USDC, CBBTC, WETH, USDC], venues)).toBe("USDC → cbBTC → WETH → USDC");
  });
});
