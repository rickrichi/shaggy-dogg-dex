// src/lib/lp-reward-programs.ts
// Uniswap V3 LP reward programs on Base. Each pays its token to positions staked in the
// canonical UniswapV3Staker, one incentive per quarter, created by its own scheduler. Both pools
// are WETH/<token> at 0.30% (tick spacing 60) with WETH as token0, so they share the staking panel
// and the add-liquidity flow.
import type { Address } from "viem";

export interface LpRewardProgram {
  id: "mrwd" | "luck";
  symbol: string;
  name: string;
  token: Address;
  /** Incentive scheduler: periodCount, period, incentiveKey, incentiveId. */
  scheduler: Address;
  pool: Address;
  /** Contracts that may hold a position NFT on the owner's behalf, labelled in the table. */
  lockers: ReadonlyArray<{ address: Address; label: string }>;
  /** A real staked or locked position, shown as the input's example. */
  exampleTokenId: string;
}

/** deployments/mrwd-base-mainnet.json */
export const MRWD_PROGRAM: LpRewardProgram = {
  id: "mrwd",
  symbol: "MRWD",
  name: "Mutt Rewards",
  token: "0xC17227AAa33C54634B6cE7AD0bf33A156563c179",
  scheduler: "0xCAbf284806b800d9A771B55857B9fCF735ea7109",
  pool: "0xa7D4D975988DAa77B46c5d637717e2dFE07FbDB5",
  lockers: [{ address: "0xB5C9BeDb57f4E348e40A5E6326c90dE474072E25", label: "V3PositionTimelock" }],
  exampleTokenId: "6383553",
};

/** LuckMutt repo, config/base-mainnet.json (launched 2026-12-20). */
export const LUCK_PROGRAM: LpRewardProgram = {
  id: "luck",
  symbol: "LUCK",
  name: "LuckMutt",
  token: "0x63a41bF9d25F552307856448A1f5Bb82BED5ECc0",
  scheduler: "0x9fd40A43621a160241f417B23dD09e047db19070",
  pool: "0x04B8d07FccaA411b930e2Bf477C81979eb8004AE",
  lockers: [
    { address: "0x26C7fE401ba48a818dbbFe62af4381bB7d9Adcd4", label: "LuckMutt LP timelock" },
  ],
  exampleTokenId: "6995620",
};

export const LP_REWARD_PROGRAMS: readonly LpRewardProgram[] = [MRWD_PROGRAM, LUCK_PROGRAM];

/** The program paying rewards to positions in `pool`, if any. */
export const rewardProgramForPool = (pool: string) =>
  LP_REWARD_PROGRAMS.find((program) => program.pool.toLowerCase() === pool.toLowerCase());
