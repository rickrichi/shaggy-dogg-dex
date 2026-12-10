import { describe, expect, it } from "vitest";
import { amountOut, evaluate, simulate, type Inputs } from "./model";

const unit = 10n ** 18n;
const example = (): Inputs => ({
  reserveWeth: 500n * unit,
  reserveToken: 1_000_000n * unit,
  targetIn: 20n * unit,
  targetMinOut: (amountOut(20n * unit, 500n * unit, 1_000_000n * unit) * 9700n) / 10000n,
  capital: 50n * unit,
  gasPriceWei: 15n * 10n ** 9n,
  gasUnits: 125000n,
  tipBps: 9000n,
  minNetWei: unit / 1000n,
});

describe("reference bracketing model", () => {
  it("matches the reference example's feasibility, slippage and settlement accounting", () => {
    const i = example(),
      plan = evaluate(i),
      entry = BigInt(plan.entryWei);
    const result = simulate(i, entry);
    expect(plan.feasible).toBe(true);
    expect(result.valid).toBe(true);
    expect(entry).toBeLessThanOrEqual(i.capital);
    expect(result.gross.toString()).toBe(plan.grossWei);
    expect(BigInt(plan.netWei) + BigInt(plan.tipWei) + BigInt(plan.gasWei)).toBe(result.gross);
    expect(result.exit).toBeGreaterThanOrEqual(BigInt(plan.exitFloorWei));
  });
  it("takes no entry with zero slippage or an already unfillable target", () => {
    const i = example();
    i.targetMinOut = amountOut(i.targetIn, i.reserveWeth, i.reserveToken);
    expect(evaluate(i).entryWei).toBe("0");
    i.targetMinOut++;
    expect(evaluate(i).feasible).toBe(false);
  });
  it("rejects costs that consume profit, invalid inputs and zero capital", () => {
    expect(evaluate({ ...example(), gasPriceWei: unit }).feasible).toBe(false);
    expect(evaluate({ ...example(), capital: 0n }).entryWei).toBe("0");
    expect(() => evaluate({ ...example(), tipBps: 10001n })).toThrow();
    expect(() => evaluate({ ...example(), reserveWeth: 0n })).toThrow();
  });
  it("agrees with brute force over small integer domains", () => {
    for (let target = 5n; target < 150n; target += 7n) {
      const i = {
        ...example(),
        reserveWeth: 100n,
        reserveToken: 10000n,
        targetIn: target,
        targetMinOut: (amountOut(target, 100n, 10000n) * 9n) / 10n,
        capital: 300n,
        gasPriceWei: 0n,
        tipBps: 0n,
        minNetWei: 0n,
      };
      let best = 0n;
      for (let q = 0n; q <= i.capital; q++) {
        const s = simulate(i, q);
        if (s.valid && s.gross > best) best = s.gross;
      }
      expect(BigInt(evaluate(i).grossWei)).toBe(best);
    }
  });
});
