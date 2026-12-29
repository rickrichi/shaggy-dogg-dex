// src/lib/amm/trade-guards.ts
// Checks made before a wallet is asked to sign an arbitrage, on data independent of the route quotes:
//   market  - Chainlink's ETH and USDC prices are fresh, USDC is near $1, and the L2 sequencer is up
//   router  - the flash router runs this project's build, borrows from the expected Aave pool, and
//             accepts this wallet
//   gas     - the wallet holds enough native ETH for the buffered fee
// Anything that cannot be read holds the trade. They run alongside the route search, so they add no
// delay, and they do not replace the router's own on-chain profit check.
import { type Abi, type Address, formatEther, type Hex, parseAbi, type PublicClient } from "viem";

import { bufferedGasFee } from "./gas-cost";

export interface PriceFeeds {
  readonly ethUsd: Address;
  readonly usdcUsd: Address;
  /** Oldest acceptable ETH price, in seconds: beyond the feed's own update interval. */
  readonly ethMaxAge: number;
  /** Chainlink's L2 sequencer uptime feed; absent on Ethereum. */
  readonly sequencer?: Address;
}

// Checked 2026-12-25 on each chain: description(), 8 decimals, and the gaps between recent rounds.
export const CHAINLINK_FEEDS = {
  1: {
    ethUsd: "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419",
    usdcUsd: "0x8fFfFfd4AfB6115b954Bd326cbe7B4BA576818f6",
    ethMaxAge: 5_400,
  },
  8453: {
    ethUsd: "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70",
    usdcUsd: "0x7e860098F58bBFC8648a4311b374B1D669a2bc6B",
    ethMaxAge: 5_400,
    sequencer: "0xBCF85224fc0756B9Fa45aA7892530B47e10b6433",
  },
  42161: {
    ethUsd: "0x639Fe6ab55C921f74e7fac1ee960C0B6293ba612",
    usdcUsd: "0x50834F3163758fcC1Df9973b6e91f0F0F0434aD3",
    ethMaxAge: 90_000,
    sequencer: "0xFdB631F5EE196F0ed6FAa767959853A9F217697D",
  },
} as const satisfies Record<number, PriceFeeds>;

const USDC_MAX_AGE = 90_000; // updated daily while the price holds
const SEQUENCER_GRACE = 3_600; // prices need time to catch up after an outage
const USDC_MIN = 0.95;
const USDC_MAX = 1.05;

const FEED_ABI = parseAbi([
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);
const ROUTER_ABI = parseAbi([
  "function aavePool() view returns (address)",
  "function admin() view returns (address)",
  "function isOperator(address) view returns (bool)",
]);

type Round = readonly [bigint, bigint, bigint, bigint, bigint];

/** Why the market data does not support a trade now, or null when it does. */
export function marketProblem(
  rounds: { eth: Round; usdc: Round; sequencer?: Round | undefined },
  ethMaxAge: number,
  nowSeconds: number
): string | null {
  const age = (round: Round) => nowSeconds - Number(round[3]);
  if (rounds.sequencer) {
    if (rounds.sequencer[1] !== 0n) return "The network's sequencer is down.";
    if (nowSeconds - Number(rounds.sequencer[2]) < SEQUENCER_GRACE)
      return "The network's sequencer restarted less than an hour ago; prices may still be catching up.";
  }
  if (rounds.eth[1] <= 0n || age(rounds.eth) > ethMaxAge) return "Chainlink's ETH price is stale.";
  if (rounds.usdc[1] <= 0n || age(rounds.usdc) > USDC_MAX_AGE)
    return "Chainlink's USDC price is stale.";
  const usdc = Number(rounds.usdc[1]) / 1e8;
  if (usdc < USDC_MIN || usdc > USDC_MAX) return `USDC is at $${usdc.toFixed(3)}, away from $1.`;
  return null;
}

/** Drops the compiler's trailing metadata: it hashes source comments, not behaviour. */
function withoutMetadata(code: string): string {
  const length = parseInt(code.slice(-4), 16) * 2 + 4;
  return Number.isFinite(length) && length < code.length ? code.slice(0, -length) : code;
}

/**
 * Whether deployed code is what `creationCode` deploys. The router has no immutables, so its creation
 * code ends with exactly the code that is stored on-chain.
 */
export function runsBuild(deployed: Hex | undefined, creationCode: Hex): boolean {
  const code = withoutMetadata((deployed ?? "0x").slice(2).toLowerCase());
  // A short fragment would match by accident; the real router is over 10 KB.
  return code.length > 2_000 && withoutMetadata(creationCode.toLowerCase()).endsWith(code);
}

export interface TradeGuard {
  /** Why the trade must not be sent, or null. */
  readonly hold: string | null;
  /** The USDC price used to value USDC profit: never above $1. */
  readonly usdcUsd: number;
  readonly balanceWei: bigint;
}

export type GuardClient = Pick<PublicClient, "multicall" | "getCode" | "getBalance">;

export async function checkTrade(
  client: GuardClient,
  feeds: PriceFeeds,
  account: Address,
  /** Absent for a wallet-funded swap, which uses no flash router. */
  router?: { address: Address; aavePool: Address; creationCode: Hex }
): Promise<TradeGuard> {
  const held = (hold: string): TradeGuard => ({ hold, usdcUsd: 1, balanceWei: 0n });
  try {
    const feed = (address: Address) => ({
      address,
      abi: FEED_ABI as Abi,
      functionName: "latestRoundData",
    });
    const read = (functionName: string, args: readonly unknown[] = []) => ({
      address: router!.address,
      abi: ROUTER_ABI as Abi,
      functionName,
      args,
    });
    const priceCalls = [
      feed(feeds.ethUsd),
      feed(feeds.usdcUsd),
      ...(feeds.sequencer ? [feed(feeds.sequencer)] : []),
    ];
    const [prices, identity, code, balanceWei] = await Promise.all([
      client.multicall({ allowFailure: false, contracts: priceCalls }) as Promise<Round[]>,
      router
        ? (client.multicall({
            allowFailure: true,
            contracts: [read("aavePool"), read("admin"), read("isOperator", [account])],
          }) as Promise<Array<{ result?: unknown }>>)
        : null,
      router ? client.getCode({ address: router.address }) : undefined,
      client.getBalance({ address: account }),
    ]);
    const problem = marketProblem(
      { eth: prices[0]!, usdc: prices[1]!, sequencer: prices[2] },
      feeds.ethMaxAge,
      Date.now() / 1000
    );
    if (problem) return held(problem);
    if (router && identity) {
      if (!runsBuild(code, router.creationCode))
        return held("The flash router address does not run this project's router contract.");
      const same = (value: unknown, expected: Address) =>
        typeof value === "string" && value.toLowerCase() === expected.toLowerCase();
      if (!same(identity[0]?.result, router.aavePool))
        return held("The flash router does not borrow from this chain's Aave pool.");
      if (!same(identity[1]?.result, account) && identity[2]?.result !== true)
        return held("The flash router does not accept this wallet: deploy your own router first.");
    }
    return { hold: null, usdcUsd: Math.min(1, Number(prices[1]![1]) / 1e8), balanceWei };
  } catch {
    return held("The safety checks could not read the network.");
  }
}

/** Why the wallet cannot pay for a trade with this fee, or null. */
export function gasProblem(balanceWei: bigint, feeWei: bigint, principalWei = 0n): string | null {
  const needed = principalWei + bufferedGasFee(feeWei);
  return balanceWei >= needed
    ? null
    : `The wallet holds ${formatEther(balanceWei)} ETH; this trade needs ${formatEther(needed)} ETH.`;
}
