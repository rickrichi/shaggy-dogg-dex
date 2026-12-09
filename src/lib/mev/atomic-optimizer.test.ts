import { formatUnits, parseUnits } from "viem";
import { describe, expect, it } from "vitest";

import { exactNet, intOut, intPool, isqrt, optimizeExact } from "./atomic-optimizer";

// Deterministic PRNG (mulberry32) for the randomized brute-force comparison.
function rng(seed: number) {
  let a = seed >>> 0;
  return (lo: number, hi: number) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    const r = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    return lo + Math.floor(r * (hi - lo));
  };
}

describe("integer pool arithmetic", () => {
  it("floors like Uniswap V2 and validates pools", () => {
    const p = intPool(1000n, 1000n);
    expect(intOut(p, 100n)).toBe((100n * 997n * 1000n) / (1000n * 1000n + 100n * 997n));
    expect(intOut(p, 0n)).toBe(0n);
    expect(() => intOut(p, -1n)).toThrow(RangeError);
    expect(() => intPool(0n, 1n)).toThrow(RangeError);
    expect(() => intPool(1n, 1n, 1001n, 1000n)).toThrow(RangeError);
    expect(() => intPool(1n, 1n, 0n, 1000n)).toThrow(RangeError);
  });

  it("takes exact integer square roots", () => {
    for (const n of [0n, 1n, 2n, 3n, 4n, 15n, 16n, 17n, 10n ** 40n + 12345n]) {
      const r = isqrt(n);
      expect(r * r <= n && (r + 1n) * (r + 1n) > n).toBe(true);
    }
  });
});

describe("certified optimizer (Appendix B)", () => {
  it("matches brute force on 500 random small cases, and the bound always holds", () => {
    const r = rng(42);
    for (let i = 0; i < 500; i++) {
      const p = intPool(BigInt(r(1, 500)), BigInt(r(1, 500)));
      const s = intPool(BigInt(r(1, 500)), BigInt(r(1, 500)));
      const cap = BigInt(r(1, 120));
      const fixed = BigInt(r(0, 10));
      let exact = 0n;
      for (let q = 1n; q <= cap; q++) {
        const v = exactNet(p, s, q, fixed);
        if (v > exact) exact = v;
      }
      // With no search budget the bound must still hold; with a budget the optimum is exact.
      const capped = optimizeExact(p, s, cap, fixed, { tolerance: 0n, maxNodes: 0 });
      expect(capped.net).toBeLessThanOrEqual(exact);
      expect(exact).toBeLessThanOrEqual(capped.upperBound);
      const full = optimizeExact(p, s, cap, fixed, { tolerance: 0n, maxNodes: 1000 });
      expect(full.net).toBe(exact);
      expect(exact).toBeLessThanOrEqual(full.upperBound);
    }
  });

  it("reproduces the USDC/WETH case study to the base unit", () => {
    const u = (v: string) => parseUnits(v, 6);
    const x = (v: string) => parseUnits(v, 18);
    const z = optimizeExact(
      intPool(u("2000000"), x("1000")),
      intPool(x("1000"), u("2040000")),
      u("500000"),
      u("12")
    );
    expect(formatUnits(z.amount, 6)).toBe("6699.122458");
    expect(formatUnits(z.output, 6)).toBe("6747.170849");
    expect(formatUnits(z.net, 6)).toBe("32.698829");
    expect(formatUnits(z.upperBound, 6)).toBe("32.698833");
    expect(formatUnits(z.gap, 6)).toBe("0.000004");
    expect(z.nodes).toBe(28);
  });

  it("declines unprofitable routes and rejects bad parameters", () => {
    const flat = intPool(1000n, 1000n);
    expect(optimizeExact(flat, flat, 500n, 0n)).toMatchObject({ amount: 0n, net: 0n });
    expect(optimizeExact(intPool(100n, 200n), intPool(100n, 300n), 0n, 0n).amount).toBe(0n);
    expect(() => optimizeExact(flat, flat, -1n, 0n)).toThrow(RangeError);
    expect(() => optimizeExact(flat, flat, 1n, 0n, { premiumDen: 0n })).toThrow(RangeError);
  });
});
