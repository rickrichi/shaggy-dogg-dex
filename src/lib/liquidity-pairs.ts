import { type Address, zeroAddress } from "viem";

import { WETH_BASE } from "@/lib/amm/uniswap-v3";
import { tokenWatchlistForChain } from "@/lib/tokens";

export interface KnownMigrationPair {
  readonly id: string;
  readonly name: string;
  readonly tokenSymbol: string;
  readonly tokenAddress: Address;
  readonly v2PairAddress: Address; // zeroAddress when V3-native
  readonly decimals: number;
  readonly defaultFeeTier: number;
  readonly tag?: string;
  readonly stakingEligible?: boolean;
}

export const KNOWN_V3_PAIRS: readonly KnownMigrationPair[] = [
  {
    id: "mrwd-weth",
    name: "MRWD / WETH",
    tokenSymbol: "MRWD",
    tokenAddress: "0xC17227AAa33C54634B6cE7AD0bf33A156563c179",
    v2PairAddress: zeroAddress,
    decimals: 18,
    defaultFeeTier: 3000,
    tag: "Q1 LP Staking",
    stakingEligible: true,
  },
  {
    id: "sd-weth",
    name: "SD / WETH",
    tokenSymbol: "SD",
    tokenAddress: "0x051c758521971f5c5a84edaf18eea12854375469",
    v2PairAddress: "0xC3D1e0b1CD05081bD7Af4cf87f681512E3E90917",
    decimals: 18,
    defaultFeeTier: 10000,
    tag: "V2 + V3 Live",
  },
  {
    id: "fba-weth",
    name: "FBA / WETH",
    tokenSymbol: "FBA",
    tokenAddress: "0xb8f3D5143ffddB99688BB31E7c2c3894a1E17263",
    v2PairAddress: "0x916ed75C0636Ddd7404DB79B7dc5CF80e8446c47",
    decimals: 18,
    defaultFeeTier: 10000,
    tag: "V2 Migration",
  },
  {
    id: "dsnak-weth",
    name: "DSNAK / WETH",
    tokenSymbol: "DSNAK",
    tokenAddress: "0x3F6eB1ddBFc665A8760BC77d00125bA486871CfB",
    v2PairAddress: zeroAddress,
    decimals: 18,
    defaultFeeTier: 10000,
    tag: "V3 Live",
  },
  {
    id: "usdc-weth",
    name: "USDC / WETH",
    tokenSymbol: "USDC",
    tokenAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    v2PairAddress: "0x88A43bbDF9D098eEC7bCEda4e2494615dfD9bB9C",
    decimals: 6,
    defaultFeeTier: 500,
    tag: "Core Pair",
  },
];

const EXCLUDED = new Set([
  WETH_BASE.toLowerCase(),
  zeroAddress,
  "0x1aeb45fd7b6c59b52da3e41558410f306cbaa56c",
  "0xc3d1e0b1cd05081bd7af4cf87f681512e3e90917",
]);
export function resolveMigrationPairForToken(address: string): KnownMigrationPair | undefined {
  const token = tokenWatchlistForChain(8453).tokens.find(
    (t) => t.address.toLowerCase() === address.toLowerCase()
  );
  if (!token || EXCLUDED.has(token.address.toLowerCase())) return undefined;
  return (
    KNOWN_V3_PAIRS.find((p) => p.tokenAddress.toLowerCase() === token.address.toLowerCase()) ?? {
      id: `token-${token.address.toLowerCase().slice(2)}`,
      name: `${token.symbol} / WETH`,
      tokenSymbol: token.symbol,
      tokenAddress: token.address,
      v2PairAddress: zeroAddress,
      decimals: token.decimals,
      defaultFeeTier: 3000,
      tag: "Portfolio token",
    }
  );
}
export const PORTFOLIO_V3_PAIRS: readonly KnownMigrationPair[] = tokenWatchlistForChain(
  8453
).tokens.flatMap((t) => {
  const pair = resolveMigrationPairForToken(t.address);
  return pair ? [pair] : [];
});
