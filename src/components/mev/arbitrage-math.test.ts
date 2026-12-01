import { describe, expect, it } from "vitest";

import { arbEconomics, engineTerm } from "./ArbitrageMath";

describe("arbEconomics", () => {
  it("prices one submission: p_L p_S (G − C − b) − p_L (1 − p_S) C_f, and the bid bounds", () => {
    const m = arbEconomics({
      gross: 100,
      costs: 5,
      bid: 40,
      failCost: 10,
      pLand: 0.3,
      pSuccess: 0.95,
      minProfit: 2,
    });
    expect(m.netOnSuccess).toBe(55);
    expect(m.expected).toBeCloseTo(0.3 * 0.95 * 55 - 0.3 * 0.05 * 10);
    expect(m.profitableLanding).toBeCloseTo(0.285);
    expect(m.breakEvenBid).toBe(95);
    expect(m.maxBid).toBe(93);
    expect(m.viable).toBe(true);
    expect(
      arbEconomics({
        gross: 0.12,
        costs: 0.03,
        bid: 0.27,
        failCost: 0.03,
        pLand: 1,
        pSuccess: 0.1,
        minProfit: 0.0017,
      }).viable
    ).toBe(false);
  });
});

describe("engineTerm: N·L_r·[S_r·Π̄ − (1 − S_r)·C̄_f]", () => {
  it("equals realized profit minus revert losses (Base live figures)", () => {
    const t = engineTerm(
      { attempts: 24, accepted: 24, landed: 1, reverted: 23, notIncluded: 0, realizedLossWei: "0" },
      0.041567,
      0.18
    );
    expect(t.Lr).toBe(1);
    expect(t.Sr).toBeCloseTo(1 / 24);
    expect(t.term).toBeCloseTo(0.041567 - 0.18);
  });
  it("Ethereum bundles that are never included contribute nothing", () => {
    const t = engineTerm(
      {
        attempts: 131,
        accepted: 131,
        landed: 0,
        reverted: 0,
        notIncluded: 131,
        realizedLossWei: "0",
      },
      0,
      0
    );
    expect([t.Lr, t.Sr, t.term]).toEqual([0, 0, 0]);
  });
});
