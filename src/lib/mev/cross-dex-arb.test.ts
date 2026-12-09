import { describe, expect, it } from "vitest";

import {
  breakEvenSpread,
  composeRoute,
  type CpPool,
  evaluateRoute,
  findProfitableCycle,
  gasEconomics,
  gridBest,
  maxProfitBound,
  netProfit,
  optimalInput,
  optimalRouteInput,
  quoteRoute,
  routeCoefficients,
  routeQuote,
  spotPrices,
  swapOut,
} from "./cross-dex-arb";

// The manual's worked example (§5): DEX A 100 X / 200 Y, DEX B 100 X / 230 Y, both 0.30%.
const A: CpPool = { reserveIn: 200, reserveOut: 100, fee: 0.003 };
const B: CpPool = { reserveIn: 100, reserveOut: 230, fee: 0.003 };
const noCosts = { gas: 0, builder: 0, other: 0 };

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
  const costs = { gas: 0.2, builder: 0, other: 0.05 };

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
      reason: "no profitable size: spread below the break-even",
    });
    expect(evaluateRoute(A, B, noCosts, { minProfit: 0, maxInput: 0 }).send).toBe(false);
  });
});

// Atomic DEX arbitrage manual: USDC/WETH case study (§5), financing λ = 0.05%, K = $12.
const usdcWethA: CpPool = { reserveIn: 2_000_000, reserveOut: 1_000, fee: 0.003 };
const usdcWethB: CpPool = { reserveIn: 1_000, reserveOut: 2_040_000, fee: 0.003 };

describe("financing-aware sizing (atomic manual §4)", () => {
  it("sizes with λ and bounds the profit", () => {
    const q = optimalInput(usdcWethA, usdcWethB, 0.0005);
    expect(q).toBeCloseTo(6699.12, 1);
    const r = evaluateRoute(
      usdcWethA,
      usdcWethB,
      { gas: 12, builder: 0, other: 0, financingRate: 0.0005 },
      { minProfit: 0, maxInput: 500_000 }
    );
    expect(r.financingCost).toBeCloseTo(3.34956, 4);
    expect(r.net).toBeCloseTo(32.6988, 3);
    expect(r.upperBound).toBeCloseTo(r.net, 6);
    expect(maxProfitBound(usdcWethA, usdcWethB, 0.0005, 12)).toBeGreaterThanOrEqual(r.net - 1e-9);
    // Financing makes the optimum smaller than the free-loan optimum.
    expect(q).toBeLessThan(optimalInput(usdcWethA, usdcWethB));
  });

  it("gives the break-even spread (1 + λ)/(αβ) − 1", () => {
    expect(breakEvenSpread(0.003, 0.003, 0.0005) * 100).toBeCloseTo(0.653, 3);
    expect(breakEvenSpread(0, 0, 0)).toBe(0);
    // Just below the break-even there is no size; just above there is.
    const gap = breakEvenSpread(0.003, 0.003, 0.0005);
    const at = (spread: number) =>
      optimalInput(
        usdcWethA,
        { reserveIn: 1_000, reserveOut: 2_000_000 * (1 + spread), fee: 0.003 },
        0.0005
      );
    expect(at(gap * 0.99)).toBe(0);
    expect(at(gap * 1.01)).toBeGreaterThan(0);
  });
});

describe("multi-hop routes (§8)", () => {
  it("composes to the two-pool form and matches walking the hops", () => {
    const two = composeRoute([A, B]);
    const ref = routeCoefficients(A, B);
    for (const q of [1, 6.94757, 30]) {
      expect((two.A * q) / (two.B + two.C * q)).toBeCloseTo((ref.A * q) / (ref.B + ref.C * q), 9);
    }
    expect(optimalRouteInput([A, B])).toBeCloseTo(optimalInput(A, B), 9);
  });

  it("finds the optimum of a three-hop cycle (closed form agrees with a grid)", () => {
    const hops: CpPool[] = [
      { reserveIn: 1_000_000, reserveOut: 500, fee: 0.003 }, // USDC → WETH
      { reserveIn: 500, reserveOut: 26, fee: 0.003 }, // WETH → WBTC
      { reserveIn: 26, reserveOut: 1_000_000 * 1.03, fee: 0.003 }, // WBTC → USDC
    ];
    const q = optimalRouteInput(hops);
    expect(q).toBeGreaterThan(0);
    const profit = (x: number) => quoteRoute(x, hops) - x;
    for (const d of [-q * 0.05, q * 0.05, -1, 1]) expect(profit(q + d)).toBeLessThan(profit(q));
    const { A: a, B: b, C: c } = composeRoute(hops);
    expect(quoteRoute(q, hops)).toBeCloseTo((a * q) / (b + c * q), 6);
  });

  it("returns 0 for an empty or unprofitable cycle", () => {
    expect(optimalRouteInput([])).toBe(0);
    expect(optimalRouteInput([A, { reserveIn: 100, reserveOut: 200, fee: 0.003 }])).toBe(0);
  });
});

describe("negative-cycle detection (§8.1)", () => {
  it("finds a loop whose rate product exceeds 1", () => {
    const cycle = findProfitableCycle([
      { from: "USDC", to: "WETH", rate: 1 / 2000 },
      { from: "WETH", to: "WBTC", rate: 0.052 },
      { from: "WBTC", to: "USDC", rate: 40_000 },
      { from: "WETH", to: "USDC", rate: 1990 },
    ]);
    expect(cycle).not.toBeNull();
    expect(cycle![0]).toBe(cycle![cycle!.length - 1]);
    expect(new Set(cycle)).toEqual(new Set(["USDC", "WETH", "WBTC"]));
  });

  it("returns null when every loop loses", () => {
    expect(
      findProfitableCycle([
        { from: "USDC", to: "WETH", rate: 1 / 2000 },
        { from: "WETH", to: "USDC", rate: 1990 },
        { from: "WETH", to: "WBTC", rate: 0.05 },
        { from: "WBTC", to: "USDC", rate: 39_900 },
      ])
    ).toBeNull();
  });
});

describe("gas economics (§15.2)", () => {
  it("reproduces the reference defaults", () => {
    const g = gasEconomics({
      surplusUsd: 150,
      gasUnits: 300_000,
      gasGwei: 15,
      ethUsd: 3000,
      builderUsd: 20,
    });
    expect(g.gasUsd).toBeCloseTo(13.5, 9);
    expect(g.netUsd).toBeCloseTo(116.5, 9);
    expect(g.breakEvenGwei).toBeCloseTo(144.44, 2);
  });

  it("has no gas budget when the builder payment takes the whole surplus", () => {
    expect(
      gasEconomics({ surplusUsd: 20, gasUnits: 300_000, gasGwei: 15, ethUsd: 3000, builderUsd: 20 })
        .breakEvenGwei
    ).toBe(0);
  });
});
