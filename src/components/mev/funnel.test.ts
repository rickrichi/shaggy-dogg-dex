import { describe, expect, it } from "vitest";

import { funnelCounts, funnelMath } from "./PlatformInsights";

describe("funnelMath: E = L × B_r × S_r × A", () => {
  it("matches Base's live funnel: 24 sent, 24 accepted, 1 succeeded at $0.041567", () => {
    const m = funnelMath(
      {
        attempts: 24,
        accepted: 24,
        landed: 1,
        reverted: 23,
        notIncluded: 0,
        realizedLossWei: "48277519198723",
      },
      0.041567,
      1657
    );
    expect(m.L).toBe(24);
    expect(m.Br).toBe(1);
    expect(m.Sr).toBeCloseTo(1 / 24);
    expect(m.A).toBeCloseTo(0.041567);
    // L·B_r·S_r·A collapses to realized profit.
    expect(m.E).toBeCloseTo(0.041567);
    expect(m.revertCostUsd).toBeCloseTo(0.0000482775 * 1657, 4);
    expect(m.net).toBeCloseTo(0.041567 - 0.0000482775 * 1657, 4);
  });

  it("is zero, not NaN, before anything is sent or lands", () => {
    const m = funnelMath(
      { attempts: 0, accepted: 0, landed: 0, reverted: 0, notIncluded: 0, realizedLossWei: "0" },
      0,
      null
    );
    expect([m.L, m.Br, m.Sr, m.A, m.E]).toEqual([0, 0, 0, 0, 0]);
    expect(m.net).toBeNull();
  });
});

describe("funnelCounts: per unique opportunity", () => {
  it("uses opportunity counts when the bot reports them, keeping revert gas per send", () => {
    const c = funnelCounts({
      bot: "backrun",
      label: "Ethereum backrun",
      execution: {
        attempts: 246836,
        accepted: 245900,
        landed: 0,
        reverted: 0,
        notIncluded: 237700,
        realizedLossWei: "7",
      },
      unique: { sent: 52000, accepted: 51000, landed: 3, succeeded: 2, reverted: 1 },
    });
    expect(c).toEqual({
      attempts: 52000,
      accepted: 51000,
      landed: 2,
      reverted: 1,
      notIncluded: 50997,
      realizedLossWei: "7",
    });
  });
  it("falls back to per-send counts", () => {
    const ex = {
      attempts: 24,
      accepted: 24,
      landed: 1,
      reverted: 23,
      notIncluded: 0,
      realizedLossWei: "1",
    };
    expect(funnelCounts({ bot: "base", label: "Base", execution: ex })).toBe(ex);
  });
});
