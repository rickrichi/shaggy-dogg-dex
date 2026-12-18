import { parseEther } from "viem";
import { describe, expect, it } from "vitest";

import {
  triangularQuoteEstimate,
  type TriangularSnapshot,
  triangularSnapshotFresh,
  walletFundedTriangularDefault,
} from "./triangular-quote";

const now = Date.now();
const snapshot = {
  quote: {
    quotedAtMs: now,
    tradeWeth: 1,
    triangularTerminalWei: parseEther("1.001"),
    intermediateAmounts: [parseEther("1"), 1000000000n, 1000000000n, parseEther("1.001")],
  },
  context: { blockTimestamp: BigInt(Math.floor(now / 1000)), ethUsd: 2000, gasPriceWei: 6000000n },
} as unknown as TriangularSnapshot;
describe("triangular quote accounting", () => {
  it("uses exact full-path output and buffered gas without adding pool fees twice", () => {
    const estimate = triangularQuoteEstimate(snapshot);
    expect(estimate.terminalCapital).toBe(1.001);
    expect(estimate.gasCostUsd).toBeCloseTo(0.006795, 8);
    expect(estimate.netProfit).toBeCloseTo(0.0009966025, 12);
  });
  it("converts gas USD at the independent oracle without changing WETH economics", () => {
    const changed = triangularQuoteEstimate({
      ...snapshot,
      context: { ...snapshot.context, ethUsd: 4000 },
    });
    expect(changed.netProfit).toBe(triangularQuoteEstimate(snapshot).netProfit);
    expect(changed.gasCostUsd).toBeCloseTo(0.01359, 8);
  });
  it("rejects stale, future and size-mismatched quotes", () => {
    expect(triangularSnapshotFresh(snapshot, 1, now)).toBe(true);
    expect(triangularSnapshotFresh(snapshot, 2, now)).toBe(false);
    expect(triangularSnapshotFresh(snapshot, 1, now + 31000)).toBe(false);
    expect(triangularSnapshotFresh(snapshot, 1, now - 2000)).toBe(false);
    expect(triangularSnapshotFresh(snapshot, NaN, now)).toBe(false);
  });
});

describe("wallet-funded triangular defaults", () => {
  it("fits the user's observed balance while reserving fees and rounding down", () => {
    const result = walletFundedTriangularDefault(parseEther("0.013387714652194259"), 6000000n);
    expect(result.amountWei).toBe(parseEther("0.013287"));
    expect(result.reserveWei).toBe(parseEther("0.0001"));
    expect(result.amountWei + result.reserveWei).toBeLessThanOrEqual(
      parseEther("0.013387714652194259")
    );
  });
  it("caps large wallets and does not size a wallet below its reserve", () => {
    expect(walletFundedTriangularDefault(parseEther("2"), 6000000n).amountWei).toBe(
      parseEther("1")
    );
    expect(walletFundedTriangularDefault(parseEther("0.00005"), 6000000n).amountWei).toBe(0n);
  });
  it("increases the reserve for expensive gas", () => {
    const result = walletFundedTriangularDefault(parseEther("1"), 100000000000n);
    expect(result.reserveWei).toBeGreaterThan(parseEther("0.0001"));
    expect(result.amountWei + result.reserveWei).toBeLessThanOrEqual(parseEther("1"));
  });
});

it("accepts a smaller selected size only within the recorded requested and funded caps", () => {
  const selected = {
    ...snapshot,
    quote: {
      ...snapshot.quote,
      tradeWeth: 0.25,
      intermediateAmounts: [parseEther("0.25"), 1n, 1n, parseEther("0.2505")],
    },
    search: { requestedMaxWeth: 1, effectiveMaxWei: parseEther("0.5") },
  } as TriangularSnapshot;
  expect(triangularSnapshotFresh(selected, 1, now)).toBe(true);
  expect(triangularSnapshotFresh(selected, 2, now)).toBe(false);
  expect(
    triangularSnapshotFresh(
      { ...selected, search: { ...selected.search!, effectiveMaxWei: parseEther("0.1") } },
      1,
      now
    )
  ).toBe(false);
});
