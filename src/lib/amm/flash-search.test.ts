import { type Address, parseUnits, zeroAddress } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { flashPremium } from "./flash-routes";
import { flashSearchSizes, searchFlashCycles } from "./flash-search";
import { clearPoolCache } from "./venue-cycles";

import type { BotQuoteVenues } from "./bot-market-snapshot";

const W = "0x4200000000000000000000000000000000000006" as Address;
const U = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" as Address;
const candidates = [1, 2, 3, 4].map((n) => ({
  address: `0x${String(n).padStart(40, "0")}` as Address,
  symbol: String.fromCharCode(64 + n),
  decimals: n === 4 ? 8 : 18,
}));
const D = candidates[3]!.address;
const venues: BotQuoteVenues = {
  weth: W,
  usdc: U,
  candidates,
  uniswapV3Quoter: W,
  uniswapV3Router: W,
  aerodromeRouter: W,
  aerodromeFactory: W,
};
const E = 10n ** 18n;
const FEES = [100, 500, 3000, 10000];
const dec = (a: string) =>
  a.toLowerCase() === U ? 6 : (candidates.find((c) => c.address === a)?.decimals ?? 18);

/**
 * Monotone pool model: 1 WETH = 2000 USDC = 1 of each candidate. Candidate D sells into USDC 2%
 * above fair and buys from USDC 2% below, with price impact (shallower in the 0.01% tier), so a
 * cycle that sells D for USDC wins at small sizes and loses as impact grows.
 */
function hop(from: string, to: string, input: bigint, fee: number) {
  let x = input * 10n ** BigInt(18 - dec(from));
  const asEth = from.toLowerCase() === U ? x / 2000n : x;
  if (from.toLowerCase() === U) x /= 2000n;
  if (to.toLowerCase() === U) x *= 2000n;
  if (from === D && to.toLowerCase() === U) x = (x * 102n) / 100n;
  if (from.toLowerCase() === U && to === D) x = (x * 100n) / 102n;
  if (from === D || to === D) {
    const impact = fee === 100 ? 15n : 3n;
    x = (x * E) / (E + (asEth * impact) / 100n);
  }
  return (x * BigInt(1_000_000 - fee)) / 1_000_000n / 10n ** BigInt(18 - dec(to));
}
/** Uniswap V3 pools only: the Aerodrome factory reports no pools, the V3 tiers are quoted blind. */
function modelClient() {
  return {
    multicall: vi.fn(
      async ({ contracts }: { contracts: Array<{ functionName: string; args: unknown[] }> }) =>
        contracts.map((call) => {
          if (call.functionName === "getPool")
            return { status: "success" as const, result: zeroAddress };
          const a = call.args[0] as {
            tokenIn: string;
            tokenOut: string;
            amountIn: bigint;
            fee: number;
          };
          const out = hop(a.tokenIn, a.tokenOut, a.amountIn, a.fee);
          return { status: "success" as const, result: [out, 0n, 0, 0n] };
        })
    ),
  };
}

beforeEach(() => clearPoolCache());

describe("flash loan route search", () => {
  it("borrows USDC: finds the fourth asset's cycle at a smaller size, net of Aave's fee per size", async () => {
    const principal = parseUnits("2000", 6);
    const r = await searchFlashCycles(modelClient() as never, venues, "USDC", principal, 5);
    expect(r.candidates).toBe(4);
    expect(r.sizes).toEqual(flashSearchSizes(principal));
    // Per size: 5 round trips (WETH and each candidate) and 4 × 2 three-hop cycles.
    expect(r.routesScreened).toBe(4 * (5 + 4 * 2));
    expect(r.fullPathsVerified).toBe(52);
    const best = r.rows[0]!;
    expect(best.candidate.symbol).toBe("D");
    expect(best.direction).toBe("ASSET_BASE_MID_ASSET");
    expect(best.tokens).toEqual([U, W, D, U]);
    expect(best.hops.every((h) => h.pool.venue === "UNISWAP")).toBe(true);
    expect(best.principal).toBeLessThan(principal);
    expect(best.premium).toBe(flashPremium(best.principal, 5));
    expect(best.edge).toBe(best.amountOut - best.principal - best.premium);
    expect(best.edge).toBeGreaterThan(0n);
    // Rows are ranked by edge.
    r.rows.slice(1).forEach((row, i) => expect(row.edge <= r.rows[i]!.edge).toBe(true));
  });

  it("quotes only three-hop cycles at the sizes given", async () => {
    const r = await searchFlashCycles(modelClient() as never, venues, "WETH", 2n * E, 5, {
      sizes: [E, E / 5n],
      trianglesOnly: true,
    });
    expect(r.sizes).toEqual([E, E / 5n]);
    expect(r.routesScreened).toBe(2 * 4 * 2);
    expect(r.rows.every((row) => row.hops.length === 3)).toBe(true);
  });

  it("also runs cycles through a connector, never twice through one asset", async () => {
    const via = candidates[0]!.address;
    const r = await searchFlashCycles(
      modelClient() as never,
      { ...venues, connectors: [via, W] },
      "USDC",
      parseUnits("2000", 6),
      5,
      { sizes: [parseUnits("500", 6)] }
    );
    // As without connectors, plus both directions through A for B, C and D; WETH adds nothing.
    expect(r.routesScreened).toBe(5 + 4 * 2 + 3 * 2);
    const best = r.rows.find((row) => row.direction === "ASSET_CONNECTOR_MID_ASSET")!;
    expect(best.tokens).toEqual([U, via, D, U]);
    expect(best.edge).toBeGreaterThan(0n);
    expect(r.rows.every((row) => new Set(row.tokens.slice(1)).size === row.tokens.length - 1)).toBe(
      true
    );
  });

  it("borrows WETH: finds the reverse direction WETH -> D -> USDC -> WETH", async () => {
    const r = await searchFlashCycles(modelClient() as never, venues, "WETH", 2n * E, 5);
    expect(r.rows[0]!.tokens).toEqual([W, D, U, W]);
    expect(r.rows[0]!.direction).toBe("ASSET_MID_BASE_ASSET");
    expect(r.rows[0]!.edge).toBeGreaterThan(0n);
  });

  it("matches an independent exhaustive search over sizes, assets, directions and fee tiers", async () => {
    const principal = parseUnits("2000", 6);
    const r = await searchFlashCycles(modelClient() as never, venues, "USDC", principal, 5);
    let best: bigint | undefined;
    for (const size of flashSearchSizes(principal)) {
      // Round trips: out and back through two different pools of the same pair.
      for (const mid of [W, ...candidates.map((c) => c.address)])
        for (const a of FEES)
          for (const b of FEES) {
            if (a === b) continue;
            const edge = hop(mid, U, hop(U, mid, size, a), b) - size - flashPremium(size, 5);
            if (best === undefined || edge > best) best = edge;
          }
      for (const c of candidates)
        for (const tokens of [
          [U, W, c.address, U],
          [U, c.address, W, U],
        ])
          for (const a of FEES)
            for (const b of FEES)
              for (const f of FEES) {
                const out = hop(
                  tokens[2]!,
                  tokens[3]!,
                  hop(tokens[1]!, tokens[2]!, hop(tokens[0]!, tokens[1]!, size, a), b),
                  f
                );
                const edge = out - size - flashPremium(size, 5);
                if (best === undefined || edge > best) best = edge;
              }
    }
    expect(r.rows[0]!.edge).toBe(best);
  });

  it("rejects a zero borrow or an invalid premium before quoting", async () => {
    const client = modelClient();
    await expect(searchFlashCycles(client as never, venues, "USDC", 0n, 5)).rejects.toThrow(
      /positive borrow/
    );
    await expect(searchFlashCycles(client as never, venues, "USDC", 1n, -1)).rejects.toThrow(
      /premium/
    );
    expect(client.multicall).not.toHaveBeenCalled();
  });
});
