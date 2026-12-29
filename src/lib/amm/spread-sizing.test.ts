import { type Address, parseEther } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { type BotQuoteVenues } from "./bot-market-snapshot";
import { liveSizedSpread, spreadEdge } from "./spread-sizing";

const pool = vi.hoisted(() => ({
  /** Extra WETH per WETH sold before price impact, in parts per million. */
  gapPpm: 0,
  available: 0n,
  sizes: [] as bigint[],
}));
vi.mock("./flash-routes", async (original) => ({
  ...(await original<typeof import("./flash-routes")>()),
  readAavePremiumBps: async () => 5,
  readAaveAvailable: async () => pool.available,
  // Output grows with the gap and shrinks with the square of the size, as price impact does.
  quoteAtomicSpread: async (_client: unknown, _venues: unknown, amount: bigint) => {
    pool.sizes.push(amount);
    const gain = (amount * BigInt(pool.gapPpm)) / 1_000_000n;
    const impact = (amount * amount) / parseEther("10000");
    return {
      sellVenue: "UNISWAP",
      buyVenue: "AERODROME_CL",
      uniswapFee: 500,
      aerodromeTickSpacing: 100,
      usdcMid: 1n,
      wethOut: amount + gain - impact,
    };
  },
}));

const venues = { weth: "0x4200000000000000000000000000000000000006" } as unknown as BotQuoteVenues;
const AAVE = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5" as Address;
const size = (maximum: string) => liveSizedSpread({} as never, venues, AAVE, parseEther(maximum));

describe("liveSizedSpread", () => {
  beforeEach(() => {
    pool.gapPpm = 0;
    pool.available = parseEther("20000");
    pool.sizes = [];
  });

  it("quotes only the smallest loan when the spread does not pay", async () => {
    pool.gapPpm = 400; // below Aave's 0.05%
    const loan = await size("256");
    expect(pool.sizes).toEqual([parseEther("0.0625")]);
    expect(loan && spreadEdge(loan)).toBeLessThan(0n);
  });

  it("borrows close to where the profit peaks", async () => {
    pool.gapPpm = 2_500; // after Aave's 0.05%, profit peaks at 10 WETH
    const loan = await size("256");
    expect(loan!.principal).toBeGreaterThanOrEqual(parseEther("8"));
    expect(loan!.principal).toBeLessThanOrEqual(parseEther("12"));
    // At the maximum itself this spread would lose money.
    expect(spreadEdge(loan!)).toBeGreaterThan(parseEther("0.0095"));
  });

  it("never borrows more than the maximum or than Aave holds", async () => {
    pool.gapPpm = 200_000;
    expect((await size("16"))!.principal).toBe(parseEther("16"));
    pool.available = parseEther("5");
    pool.sizes = [];
    expect((await size("16"))!.principal).toBe(parseEther("5"));
    expect(pool.sizes.every((amount) => amount <= parseEther("5"))).toBe(true);
  });

  it("returns nothing when there is nothing to borrow", async () => {
    expect(await size("0")).toBeNull();
    pool.available = 0n;
    expect(await size("16")).toBeNull();
    expect(pool.sizes).toEqual([]);
  });
});
