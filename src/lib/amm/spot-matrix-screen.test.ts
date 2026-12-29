import { describe, expect, it } from "vitest";

import { screenSpotMatrix } from "./spot-matrix-screen";

import type { Opportunity, Snapshot } from "@/types/crypto-arb";

const pairs = [
  { symbol: "ETH/USD", baseAsset: "ETH", quoteAsset: "USD", minNetEdgePct: "0.10%" },
  { symbol: "ETH/USDT", baseAsset: "ETH", quoteAsset: "USDT", minNetEdgePct: "0.10%" },
];
const row = (patch: Partial<Opportunity> = {}): Opportunity => ({
  symbol: "ETH/USD",
  buyExchange: "coinbase",
  sellExchange: "kraken",
  topSpreadBps: 100,
  buyVwap: 2000,
  sellVwap: 2020,
  qtyBase: 0.5,
  notionalQuote: 1000,
  grossBps: 100,
  netBps: 100,
  netPnlQuote: 10,
  fullyFilled: true,
  maxAgeMs: 100,
  ...patch,
});
const snapshot = (rows: Opportunity[], age = 0): Snapshot => ({
  type: "snapshot",
  ts: 10000 - age,
  seq: 1,
  notional: 1000,
  venues: [],
  opportunities: rows,
});
describe("spot matrix screening", () => {
  it("requires both the pair hurdle and the configured dollar target", () => {
    expect(screenSpotMatrix(snapshot([row()]), pairs, 5, 10000).qualified?.opp.netPnlQuote).toBe(
      10
    );
    expect(
      screenSpotMatrix(snapshot([row({ netBps: 20, netPnlQuote: 2 })]), pairs, 5, 10000).qualified
    ).toBeNull();
    expect(screenSpotMatrix(snapshot([row({ netBps: 5 })]), pairs, 5, 10000).qualified).toBeNull();
  });
  it.each([
    { fullyFilled: false },
    { maxAgeMs: 3001 },
    { netPnlQuote: Infinity },
    { netBps: NaN },
    { qtyBase: 0 },
    { notionalQuote: 34 },
    { symbol: "ETH/USDT" },
    { buyExchange: "kraken" },
  ])("rejects incomplete, stale, invalid or unsupported estimates %j", (patch) => {
    expect(screenSpotMatrix(snapshot([row(patch)]), pairs, 5, 10000).qualified).toBeNull();
  });
  it("ages the books together with the snapshot and invalidates stale cached data", () => {
    expect(screenSpotMatrix(snapshot([row()], 5001), pairs, 5, 10000).status).toBe("stale");
    expect(
      screenSpotMatrix(snapshot([row({ maxAgeMs: 2000 })], 1500), pairs, 5, 10000).qualified
    ).toBeNull();
    expect(screenSpotMatrix(null, pairs, 5, 10000).status).toBe("waiting");
  });
  it("returns no old qualifier when the next snapshot is negative", () => {
    expect(screenSpotMatrix(snapshot([row()]), pairs, 5, 10000).qualified).not.toBeNull();
    const next = screenSpotMatrix(
      snapshot([row({ netBps: -20, netPnlQuote: -2 })]),
      pairs,
      5,
      10000
    );
    expect(next.qualified).toBeNull();
    expect(next.best?.opp.netBps).toBe(-20);
  });
});

it("skips malformed feed entries without losing a valid quote", () => {
  expect(
    screenSpotMatrix(snapshot([null as unknown as Opportunity, row()]), pairs, 5, 10000).qualified
      ?.opp.netPnlQuote
  ).toBe(10);
});
