// src/lib/luck-campaign.ts
// Pure maths behind the /luck page: which quarter to feature, the countdown, the LUCK price, and
// the reward-share estimate. The LUCK/WETH pool has WETH as token0, so the pool price is LUCK per
// WETH = (sqrtPriceX96 / 2^96)^2 (both tokens have 18 decimals).

const Q96 = 1n << 96n;
const CREATED = 1;

export interface CampaignPeriod {
  index: number;
  amount: bigint;
  startTime: bigint;
  endTime: bigint;
  /** Scheduler status: 0 Pending, 1 Created, 2 Finalized, 3 Skipped. */
  status: number;
}

export type CampaignPhase = "upcoming" | "running" | "over";

/**
 * The quarter the page features at `now`: the created quarter that is running, else the next one
 * to start, else (after the last) the final quarter.
 */
export function campaignFocus(
  periods: readonly CampaignPeriod[],
  now: bigint
): { period: CampaignPeriod; phase: CampaignPhase } | undefined {
  const running = periods.find(
    (p) => p.status === CREATED && p.startTime <= now && now < p.endTime
  );
  if (running) return { period: running, phase: "running" };
  const next = periods.find((p) => p.startTime > now);
  if (next) return { period: next, phase: "upcoming" };
  const last = periods.at(-1);
  return last ? { period: last, phase: "over" } : undefined;
}

export function countdownParts(totalSeconds: number) {
  const s = Math.max(0, Math.floor(totalSeconds));
  return {
    days: Math.floor(s / 86_400),
    hours: Math.floor((s % 86_400) / 3_600),
    minutes: Math.floor((s % 3_600) / 60),
    seconds: s % 60,
  };
}

/** LUCK paid per day while a quarter runs, in wei. */
export const rewardPerDay = (p: Pick<CampaignPeriod, "amount" | "startTime" | "endTime">) =>
  p.endTime > p.startTime ? (p.amount * 86_400n) / (p.endTime - p.startTime) : 0n;

/** ETH price of one billion LUCK at the pool price. */
export function ethPerBillionLuck(sqrtPriceX96: bigint): number {
  const sqrt = Number(sqrtPriceX96) / Number(Q96);
  const luckPerWeth = sqrt * sqrt;
  return luckPerWeth > 0 ? 1e9 / luckPerWeth : 0;
}

/**
 * Liquidity of a full-range position holding `wethWei` on its WETH side. Full range is
 * [sqrtP, ∞) for token0, so amount0 = L / sqrtP to within one part in 10^13.
 */
export const fullRangeLiquidity = (wethWei: bigint, sqrtPriceX96: bigint) =>
  (wethWei * sqrtPriceX96) / Q96;

/**
 * What a full-range position bought with `ethWei` (half paired as WETH, half swapped for LUCK)
 * would earn per day if `competingLiquidity` were also staked and in range. The staker splits each
 * second's reward by in-range staked liquidity, so share = yours / (yours + theirs). Price impact
 * of the swap is ignored.
 */
export function estimateDailyReward(
  ethWei: bigint,
  sqrtPriceX96: bigint,
  competingLiquidity: bigint,
  perDayWei: bigint
) {
  const liquidity = fullRangeLiquidity(ethWei / 2n, sqrtPriceX96);
  const total = liquidity + (competingLiquidity > 0n ? competingLiquidity : 0n);
  if (liquidity === 0n || total === 0n) return { liquidity, shareBps: 0n, dailyWei: 0n };
  return {
    liquidity,
    shareBps: (liquidity * 10_000n) / total,
    dailyWei: (perDayWei * liquidity) / total,
  };
}

/** Compact LUCK amounts: 55.45B, 607.7M, 12,345. */
export function formatLuck(wei: bigint, digits = 2): string {
  const n = Number(wei / 10n ** 12n) / 1e6;
  if (n >= 1e9) return `${(n / 1e9).toLocaleString("en-US", { maximumFractionDigits: digits })}B`;
  if (n >= 1e6) return `${(n / 1e6).toLocaleString("en-US", { maximumFractionDigits: 1 })}M`;
  return n.toLocaleString("en-US", { maximumFractionDigits: 0 });
}

export const fmtUtc = (seconds: bigint) =>
  new Date(Number(seconds) * 1000).toISOString().replace("T", " ").replace(".000Z", " UTC");

export const fmtDay = (seconds: bigint) =>
  new Date(Number(seconds) * 1000).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
