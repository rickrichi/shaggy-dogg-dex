import { type Hex, parseEther } from "viem";
import { describe, expect, it } from "vitest";

import draft from "../../config/base-flash-executor.json";

import {
  newState,
  profitFloor,
  reserveAttempt,
  settleAttempt,
  stateSchema,
  validateProfile,
} from "./flash-executor-risk";

const now = Date.UTC(2026, 11, 15, 8);
const hash = `0x${"ab".repeat(32)}` as Hex;
const liveProfile = () =>
  validateProfile(
    {
      ...draft,
      mode: "live",
      maxBorrowUsdc: "1000",
      minNetProfitUsd: "2",
      dailyGasBudgetEth: "0.0003",
      maxFeePerTradeEth: "0.0001",
    },
    true
  );
const fresh = () => newState("8453:router:operator", now);
const fee = parseEther("0.0001");

describe("flash executor financial and restart controls", () => {
  it("cannot arm the checked-in shadow profile even when a signing key is present", () => {
    expect(() => validateProfile(draft, true)).toThrow("live profile AND --live");
    expect(() => validateProfile({ ...draft, mode: "live" }, true)).toThrow("maxBorrowUsdc");
  });
  it("rejects excess decimal precision rather than rounding a financial limit upward", () => {
    expect(() => validateProfile({ ...draft, maxBorrowUsdc: "1000.0000005" })).toThrow();
    expect(() =>
      validateProfile({ ...draft, dailyGasBudgetEth: "0.0000000000000000005" })
    ).toThrow();
    expect(() => validateProfile({ ...draft, recipient: draft.router })).toThrow("recipient");
    expect(() => validateProfile({ ...draft, recipient: `0x${"0".repeat(40)}` })).toThrow();
  });
  it("requires explicit positive borrowing, profit and spending limits", () => {
    const p = liveProfile();
    for (const key of [
      "maxBorrowUsdc",
      "minNetProfitUsd",
      "dailyGasBudgetEth",
      "maxFeePerTradeEth",
    ] as const) {
      expect(() => validateProfile({ ...p, [key]: null }, true)).toThrow();
      expect(() => validateProfile({ ...p, [key]: "0" }, true)).toThrow();
    }
  });
  it("rejects admin-wallet signing, excessive quote sizes and incompatible budgets", () => {
    expect(() => validateProfile({ ...draft, operator: draft.admin })).toThrow(
      "dedicated operator"
    );
    expect(() =>
      validateProfile({ ...draft, maxBorrowUsdc: "100", quoteSizesUsdc: ["1000"] })
    ).toThrow("borrowing limit");
    expect(() => validateProfile({ ...liveProfile(), maxFeePerTradeEth: "0.001" }, true)).toThrow(
      "daily gas budget"
    );
  });
  it("rounds gas and USD profit up in USDC without assuming a dollar peg", () => {
    // ETH $3,000, USDC $0.98, $2 target and 0.0001 ETH gas => ceil($2/.98)+ceil($.30/.98).
    expect(profitFloor(2_000_000n, fee, 3000_00000000n, 98_000000n, 100_000000n)).toBe(2_346_940n);
    expect(() => profitFloor(1n, fee, 0n, 1n, 1n)).toThrow();
  });
  it("reserves before broadcast and restores the pending hash after a restart", () => {
    const reserved = reserveAttempt(fresh(), liveProfile(), now, fee, hash, 4);
    const restored = stateSchema.parse(JSON.parse(JSON.stringify(reserved)));
    expect(restored.pending?.hash).toBe(hash);
    expect(restored.pending?.nonce).toBe(4);
    expect(restored.chargedWei).toBe(String(fee));
    expect(() => reserveAttempt(restored, liveProfile(), now + 1, fee, hash, 5)).toThrow(
      "pending transaction"
    );
  });
  it("keeps reverted and inexpensive transactions charged to the daily budget", () => {
    const p = { ...liveProfile(), maxTradesPerHour: 10, maxConsecutiveReverts: 3 };
    let state = fresh();
    for (let i = 0; i < 3; i++) {
      state = reserveAttempt(state, p, now + i, fee, hash, i);
      state = settleAttempt(state, p, i !== 1, fee / 2n);
    }
    expect(state.chargedWei).toBe(String(fee * 3n));
    expect(() => reserveAttempt(state, p, now + 4, fee, hash, 4)).toThrow("Daily gas budget");
  });
  it("does not reset a pending transaction's risk at midnight", () => {
    const endOfDay = Date.UTC(2026, 11, 15, 23, 59, 59);
    const p = liveProfile();
    const state = reserveAttempt(newState("id", endOfDay), p, endOfDay, fee, hash, 0);
    expect(() => reserveAttempt(state, p, endOfDay + 10_000, fee, hash, 1)).toThrow(
      "pending transaction"
    );
    const settled = settleAttempt(state, p, true, fee);
    const next = reserveAttempt(settled, p, endOfDay + 10_000, fee, hash, 1);
    expect(next.day).toBe("2026-12-16");
    expect(next.chargedWei).toBe(String(fee));
  });
  it("enforces the hourly limit after successful receipts and across restarts", () => {
    const p = { ...liveProfile(), maxTradesPerHour: 1 };
    const state = settleAttempt(reserveAttempt(fresh(), p, now, fee, hash, 0), p, true, fee);
    expect(() => reserveAttempt(state, p, now + 1, fee, hash, 1)).toThrow("Hourly");
    expect(reserveAttempt(state, p, now + 3_600_000, fee, hash, 1).pending).not.toBeNull();
  });
  it("halts after fee overruns and consecutive reverted attempts", () => {
    const p = liveProfile();
    const attempt = reserveAttempt(fresh(), p, now, fee, hash, 0);
    expect(settleAttempt(attempt, p, true, fee + 1n).halted).toMatch("Actual fee exceeded");
    const one = settleAttempt(attempt, p, false, fee);
    const two = settleAttempt(reserveAttempt(one, p, now + 1, fee, hash, 1), p, false, fee);
    expect(two.halted).toMatch("Consecutive revert");
    expect(() => reserveAttempt(two, p, now + 2, fee, hash, 2)).toThrow("halted");
  });
  it("never accepts fee reservations above the per-trade limit", () => {
    expect(() => reserveAttempt(fresh(), liveProfile(), now, fee + 1n, hash, 0)).toThrow(
      "Per-trade"
    );
    expect(() => reserveAttempt(fresh(), liveProfile(), now, 0n, hash, 0)).toThrow("Per-trade");
  });
});
