import { describe, expect, it } from "vitest";

import {
  campaignFocus,
  type CampaignPeriod,
  countdownParts,
  estimateDailyReward,
  ethPerBillionLuck,
  fmtUtc,
  formatLuck,
  fullRangeLiquidity,
  rewardPerDay,
} from "./luck-campaign";

const E18 = 10n ** 18n;
const Q96 = 1n << 96n;
const period = (index: number, startTime: bigint, endTime: bigint, status = 1): CampaignPeriod => ({
  index,
  amount: 1_000n * E18,
  startTime,
  endTime,
  status,
});

describe("campaignFocus", () => {
  const periods = [period(0, 100n, 200n), period(1, 200n, 300n, 0)];

  it("features the next quarter before the first starts", () => {
    expect(campaignFocus(periods, 50n)).toMatchObject({ phase: "upcoming", period: { index: 0 } });
  });

  it("features the running created quarter", () => {
    expect(campaignFocus(periods, 150n)).toMatchObject({ phase: "running", period: { index: 0 } });
  });

  it("features an uncreated quarter as upcoming, never running", () => {
    expect(campaignFocus(periods, 250n)).toMatchObject({ phase: "over", period: { index: 1 } });
    expect(campaignFocus([period(0, 100n, 200n), period(1, 300n, 400n, 0)], 250n)).toMatchObject({
      phase: "upcoming",
      period: { index: 1 },
    });
  });

  it("has nothing to feature without quarters", () => {
    expect(campaignFocus([], 1n)).toBeUndefined();
  });
});

describe("numbers", () => {
  it("splits seconds into a countdown and never goes negative", () => {
    expect(countdownParts(90_061)).toEqual({ days: 1, hours: 1, minutes: 1, seconds: 1 });
    expect(countdownParts(-5)).toEqual({ days: 0, hours: 0, minutes: 0, seconds: 0 });
  });

  it("pays Quarter 1's 55.45B LUCK out at about 607.7M a day", () => {
    const q1 = {
      amount: 55_452_127_659_574_468_085_106_382_978n,
      startTime: 1_798_358_139n,
      endTime: 1_798_358_139n + 7_884_000n,
    };
    expect(formatLuck(q1.amount)).toBe("55.45B");
    expect(formatLuck(rewardPerDay(q1))).toBe("607.7M");
  });

  it("prices 1B LUCK at 0.05 ETH at the launch price of 20B LUCK per WETH", () => {
    // sqrt(2e10) = 141421.356...
    const sqrt = (BigInt(Math.round(Math.sqrt(2e10) * 1e6)) * Q96) / 1_000_000n;
    expect(ethPerBillionLuck(sqrt)).toBeCloseTo(0.05, 6);
  });

  it("gives a full-range position liquidity of WETH × sqrtPrice", () => {
    expect(fullRangeLiquidity(E18, 4n * Q96)).toBe(4n * E18);
  });

  it("estimates the reward share against competing staked liquidity", () => {
    const sqrt = 4n * Q96;
    // 2 ETH: 1 WETH paired, liquidity 4e18; against 12e18 competing liquidity, a quarter share.
    const est = estimateDailyReward(2n * E18, sqrt, 12n * E18, 1_000n * E18);
    expect(est.shareBps).toBe(2_500n);
    expect(est.dailyWei).toBe(250n * E18);
    expect(estimateDailyReward(2n * E18, sqrt, 0n, 1_000n * E18).shareBps).toBe(10_000n);
    expect(estimateDailyReward(0n, sqrt, 0n, 1_000n * E18).dailyWei).toBe(0n);
  });

  it("formats times in UTC", () => {
    expect(fmtUtc(1_798_358_139n)).toBe("2026-12-27 07:55:39 UTC");
  });
});
