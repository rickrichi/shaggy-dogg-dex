import { describe, expect, it } from "vitest";

import { positionPrincipal, positionUncollected, sqrtRatioAtTick } from "./v3-position-value";

const Q96 = 2n ** 96n;
const Q128 = 2n ** 128n;

describe("V3 position valuation", () => {
  it("matches canonical TickMath boundary vectors without floating point", () => {
    expect(sqrtRatioAtTick(0)).toBe(Q96);
    expect(sqrtRatioAtTick(1)).toBe(79232123823359799118286999568n);
    expect(sqrtRatioAtTick(-887272)).toBe(4295128739n);
    expect(sqrtRatioAtTick(887272)).toBe(1461446703485210103287273052203988822378723970342n);
    expect(() => sqrtRatioAtTick(887273)).toThrow();
    expect(() => sqrtRatioAtTick(0.5)).toThrow();
  });

  it("matches an independently computed 140-digit decimal principal vector", () => {
    expect(positionPrincipal(10n ** 18n, Q96, -60, 60)).toEqual({
      amount0: 2995354955910780n,
      amount1: 2995354955910780n,
    });
  });

  it("is one-sided outside the range and empty when liquidity is zero", () => {
    const below = positionPrincipal(10n ** 18n, sqrtRatioAtTick(-120), -60, 60);
    const above = positionPrincipal(10n ** 18n, sqrtRatioAtTick(120), -60, 60);
    expect(below.amount0).toBeGreaterThan(0n);
    expect(below.amount1).toBe(0n);
    expect(above.amount0).toBe(0n);
    expect(above.amount1).toBeGreaterThan(0n);
    expect(positionPrincipal(0n, Q96, -60, 60)).toEqual({ amount0: 0n, amount1: 0n });
  });

  it("uses the lower-inclusive and upper-exclusive tick boundaries for fee growth", () => {
    const params = {
      liquidity: 1000n,
      tickLower: -60,
      tickUpper: 60,
      insideLast: Q128,
      owed: 7n,
    };
    expect(
      positionUncollected({
        ...params,
        tick: -60,
        global: 5n * Q128,
        outsideLower: Q128,
        outsideUpper: Q128,
      })
    ).toBe(2007n);
    expect(
      positionUncollected({
        ...params,
        tick: -61,
        global: 20n * Q128,
        outsideLower: 5n * Q128,
        outsideUpper: 2n * Q128,
      })
    ).toBe(2007n);
    expect(
      positionUncollected({
        ...params,
        tick: 60,
        global: 20n * Q128,
        outsideLower: 2n * Q128,
        outsideUpper: 5n * Q128,
      })
    ).toBe(2007n);
  });

  it("handles uint256 fee-growth wraparound and retains uncollected owed amounts", () => {
    expect(
      positionUncollected({
        liquidity: 1000n,
        tick: 0,
        tickLower: -60,
        tickUpper: 60,
        global: 2n * Q128,
        outsideLower: 0n,
        outsideUpper: 0n,
        insideLast: 2n ** 256n - Q128,
        owed: 19n,
      })
    ).toBe(3019n);
    expect(
      positionUncollected({
        liquidity: 0n,
        tick: 0,
        tickLower: -60,
        tickUpper: 60,
        global: 2n * Q128,
        outsideLower: 0n,
        outsideUpper: 0n,
        insideLast: Q128,
        owed: 23n,
      })
    ).toBe(23n);
  });
});
