import { describe, expect, it } from "vitest";

import {
  type CpPool,
  evaluateRoute,
  gridBest,
  netProfit,
  optimalInput,
  routeCoefficients,
  routeQuote,
  spotPrices,
  swapOut,
} from "./cross-dex-arb";

// The manual's worked example (§5): DEX A 100 X / 200 Y, DEX B 100 X / 230 Y, both 0.30%.
const A: CpPool = { reserveIn: 200, reserveOut: 100, fee: 0.003 };
const B: CpPool = { reserveIn: 100, reserveOut: 230, fee: 0.003 };
const noCosts = { gas: 0, builder: 0, financing: 0, other: 0 };

describe("constant-product swap (§2, §9 unit tests)", () => {
  it("quotes O(q) = R_out·γq / (R_in + γq)", () => {
    expect(swapOut(10, { reserveIn: 100, reserveOut: 100, fee: 0 })).toBeCloseTo(100 / 11, 12);
    expect(swapOut(10, { reserveIn: 100, reserveOut: 100, fee: 0.003 })).toBeCloseTo(
      (100 * 9.97) / 109.97,
      12
    );
  });

  it("rejects zero or negative amounts, bad reserves and out-of-range fees", () => {
    expect(() => swapOut(0, A)).toThrow(RangeError);
    expect(() => swapOut(-1, A)).toThrow(RangeError);
    expect(() => swapOut(1, { ...A, reserveIn: 0 })).toThrow(RangeError);
    expect(() => swapOut(1, { ...A, reserveOut: -5 })).toThrow(RangeError);
    expect(() => swapOut(1, { ...A, fee: 1 })).toThrow(RangeError);
    expect(() => swapOut(1, { ...A, fee: -0.01 })).toThrow(RangeError);
    expect(() => swapOut(Number.NaN, A)).toThrow(RangeError);
  });

  it("has the §9 properties: nonnegative, below reserve_out, increasing with diminishing returns", () => {
    let prevOut = 0;
    let prevMarginal = Infinity;
    for (const q of [1, 2, 4, 8, 16, 32, 64, 128, 1e6]) {
      const out = swapOut(q, A);
      expect(out).toBeGreaterThan(0);
      expect(out).toBeLessThan(A.reserveOut);
      expect(out).toBeGreaterThan(prevOut);
      const marginal = (swapOut(q * 1.001, A) - out) / (q * 0.001);
      expect(marginal).toBeLessThan(prevMarginal);
      prevOut = out;
      prevMarginal = marginal;
    }
  });
});

describe("route model and optimal size (§3–§5)", () => {
  it("matches the compact form Y(q) = Aq/(B + Cq)", () => {
    const { A: a, B: b, C: c } = routeCoefficients(A, B);
    for (const q of [0.5, 3, 6.94757, 20]) {
      expect(routeQuote(q, A, B)).toBeCloseTo((a * q) / (b + c * q), 9);
    }
  });

  it("reproduces the worked example", () => {
    const q = optimalInput(A, B);
    expect(q).toBeCloseTo(6.94757, 5);
    expect(routeQuote(q, A, B)).toBeCloseTo(7.42809, 5);
    expect(routeQuote(q, A, B) - q).toBeCloseTo(0.48052, 5);
    expect(netProfit(q, A, B, 0.25)).toBeCloseTo(0.23052, 5);
  });

  it("agrees with a dense grid: no nearby input has higher modeled profit (§9 route test)", () => {
    const q = optimalInput(A, B);
    const grid = gridBest(A, B, 20, 20_000);
    expect(grid.q).toBeCloseTo(q, 2);
    expect(grid.gross).toBeLessThanOrEqual(routeQuote(q, A, B) - q + 1e-12);
    for (const d of [-0.01, 0.01, -0.5, 0.5]) {
      expect(routeQuote(q + d, A, B) - (q + d)).toBeLessThan(routeQuote(q, A, B) - q);
    }
  });

  it("returns 0 when A ≤ B: equal pools, or a gap smaller than the fees", () => {
    expect(optimalInput(A, { reserveIn: 100, reserveOut: 200, fee: 0.003 })).toBe(0);
    expect(optimalInput(A, { reserveIn: 100, reserveOut: 200.8, fee: 0.003 })).toBe(0);
    // Reverse direction: buy X on B (230 Y / 100 X), sell it on A (100 X / 200 Y).
    expect(
      optimalInput(
        { reserveIn: 230, reserveOut: 100, fee: 0.003 },
        { reserveIn: 100, reserveOut: 200, fee: 0.003 }
      )
    ).toBe(0);
  });

  it("reports spot prices and the spread", () => {
    expect(spotPrices(A, B)).toEqual({ buy: 2, sell: 2.3, spread: expect.closeTo(0.15, 12) });
  });
});

describe("opportunity gates (§7)", () => {
  const costs = { gas: 0.2, builder: 0, financing: 0, other: 0.05 };

  it("sends when net clears the minimum", () => {
    const r = evaluateRoute(A, B, costs, { minProfit: 0.1, maxInput: 50 });
    expect(r).toMatchObject({ send: true, capped: false });
    expect(r.net).toBeCloseTo(0.23052, 5);
    expect(r.reason).toMatch(/simulate the exact transaction/);
  });

  it("rejects below the minimum and when costs exceed gross", () => {
    expect(evaluateRoute(A, B, costs, { minProfit: 0.3, maxInput: 50 })).toMatchObject({
      send: false,
      reason: "net profit below the minimum",
    });
    expect(evaluateRoute(A, B, { ...costs, gas: 1 }, { minProfit: 0, maxInput: 50 })).toMatchObject(
      { send: false, reason: "costs exceed gross profit" }
    );
  });

  it("caps the size at the maximum input", () => {
    const r = evaluateRoute(A, B, noCosts, { minProfit: 0, maxInput: 2 });
    expect(r).toMatchObject({ capped: true, size: 2 });
    expect(r.gross).toBeCloseTo(routeQuote(2, A, B) - 2, 12);
    expect(r.gross).toBeLessThan(0.48052);
  });

  it("never trades a route with no positive optimum or a non-positive cap", () => {
    const flat = { reserveIn: 100, reserveOut: 200, fee: 0.003 };
    expect(evaluateRoute(A, flat, noCosts, { minProfit: 0, maxInput: 50 })).toMatchObject({
      send: false,
      size: 0,
      reason: "no profitable size: A ≤ B",
    });
    expect(evaluateRoute(A, B, noCosts, { minProfit: 0, maxInput: 0 }).send).toBe(false);
  });
});
