// src/config/triangular-candidates.ts
// Candidate middle assets for the triangular arbitrage cycle (WETH -> USDC -> candidate -> WETH).
// Each entry was verified on-chain (symbol(), decimals(), and a live Quoter round-trip of USDC ->
// candidate -> WETH and WETH -> candidate -> USDC) to have real depth on both legs -- the dual
// requirement this route shape needs, and the exact asymmetry that made DAI unusable here: most
// tokens pair deeply with WETH (Uniswap's default base pair) but few also pair deeply with USDC.
import type { Address } from "viem";
import type { TriangularCandidate } from "@/lib/amm/bot-market-snapshot";

const CBBTC = "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf" as Address;

/** Besides USDC and WETH, the assets Base flash cycles may pass through: SOL and AERO are cheapest there. */
export const BASE_FLASH_CONNECTORS: readonly Address[] = [CBBTC];

export const TRIANGULAR_CANDIDATES: readonly TriangularCandidate[] = [
  {
    symbol: "cbBTC",
    address: CBBTC,
    decimals: 8,
  },
  {
    symbol: "VIRTUAL",
    address: "0x0b3e328455c4059EEb9e3f84b5543F74E24e7E1b" as Address,
    decimals: 18,
  },
  { symbol: "USDT", address: "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2" as Address, decimals: 6 },
  {
    symbol: "AERO",
    address: "0x940181a94A35A4569E4529A3CDfB74e38FD98631" as Address,
    decimals: 18,
  },
  {
    symbol: "LINK",
    address: "0x88Fb150BDc53A65fe94Dea0c9BA0a6dAf8C6e196" as Address,
    decimals: 18,
  },
  {
    symbol: "AAVE",
    address: "0x63706e401c06ac8513145b7687A14804d17f814b" as Address,
    decimals: 18,
  },
  { symbol: "UNI", address: "0xc3De830EA07524a0761646a6a4e4be0e114a3C83" as Address, decimals: 18 },
  {
    symbol: "TOSHI",
    address: "0xAC1Bd2486aAf3B5C0fc3Fd868558b082a531B2B4" as Address,
    decimals: 18,
  },
  // Added 2026-12-25 after both appeared in winning trades. Best WETH cycle after Aave's fee at
  // 0.0625 / 2 WETH: new AERO -0.15% / -0.27%, DRV -0.43% / -0.96%. Not added: fBOMB (-1.9% /
  // -19.9% on the pools this page trades), O and XDP (no usable WETH pool).
  {
    // AERO's replacement token (October 2026); the AERO above is the earlier one.
    symbol: "AERO (new)",
    address: "0x3f5bF3EdAc59d650D8fDf9657a71F2f904A3a4Ee" as Address,
    decimals: 18,
  },
  { symbol: "DRV", address: "0x9d0E8f5b25384C7310CB8C6aE32C8fbeb645d083" as Address, decimals: 18 },
  // Added 2026-12-25: the four with the cheapest cycles of 44 coins measured 11 times over 32 hours,
  // each bought and sold back by a flash router on live state. Median best cycle after Aave's 0.05%
  // at $1,000 / $10,000: EURC -0.09% / -0.11%, NVDAc -0.16% / -0.25%, SOL -0.17% / -0.51% (through
  // cbBTC), VVV -0.32% / -0.42%.
  { symbol: "EURC", address: "0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42" as Address, decimals: 6 },
  { symbol: "SOL", address: "0x311935Cd80B76769bF2ecC9D8Ab7635b2139cf82" as Address, decimals: 9 },
  { symbol: "VVV", address: "0xacfE6019Ed1A7Dc6f7B508C02d1b04ec88cC21bf" as Address, decimals: 18 },
  {
    symbol: "NVDAc",
    address: "0xb20000000000000000000078ee7ce2fe4908108c" as Address,
    decimals: 8,
  },
];

/**
 * Middle assets for the Flash Loans search on Arbitrum. Checked 2026-12-19 with symbol(),
 * decimals() and live Uniswap V3 QuoterV2 round trips of 3,125 USDC (and its WETH equivalent)
 * through each token on its best fee tier. Kept: the eight cheapest round trips on at least one
 * side. Dropped: weETH, cbBTC, tBTC and rsETH (no usable USDC depth), PENDLE, LINK and UNI.
 */
export const ARBITRUM_FLASH_CANDIDATES: readonly TriangularCandidate[] = [
  { symbol: "WBTC", address: "0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f" as Address, decimals: 8 },
  {
    symbol: "USDT0",
    address: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9" as Address,
    decimals: 6,
  },
  { symbol: "ARB", address: "0x912CE59144191C1204E64559FE8253a0e49E6548" as Address, decimals: 18 },
  {
    symbol: "wstETH",
    address: "0x5979D7b546E38E414F7E9822514be443A4800529" as Address,
    decimals: 18,
  },
  { symbol: "DAI", address: "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1" as Address, decimals: 18 },
  {
    symbol: "USDC.e",
    address: "0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8" as Address,
    decimals: 6,
  },
  { symbol: "GMX", address: "0xfc5A1A6EB076a2C7aD06eD22C90d7E710E35ad0a" as Address, decimals: 18 },
  {
    symbol: "AAVE",
    address: "0xba5DdD1f9d7F570dc94a51479a000E3BCE967196" as Address,
    decimals: 18,
  },
];

/**
 * Middle assets for the Flash Loans search on Ethereum. Checked 2026-12-25 with symbol(), decimals()
 * and live Uniswap V3 cycles of 3,125 USDC. Kept: tokens with a cycle within 2% of break-even.
 * Dropped for thin V3 depth: cbBTC, wstETH, UNI, USDS, PEPE, EURC, crvUSD and MKR.
 */
export const ETHEREUM_FLASH_CANDIDATES: readonly TriangularCandidate[] = [
  { symbol: "USDT", address: "0xdAC17F958D2ee523a2206206994597C13D831ec7" as Address, decimals: 6 },
  { symbol: "DAI", address: "0x6B175474E89094C44Da98b954EedeAC495271d0F" as Address, decimals: 18 },
  { symbol: "WBTC", address: "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599" as Address, decimals: 8 },
  {
    symbol: "PYUSD",
    address: "0x6c3ea9036406852006290770BEdFcAbA0e23A0e8" as Address,
    decimals: 6,
  },
  {
    symbol: "LINK",
    address: "0x514910771AF9Ca656af840dff83E8264EcF986CA" as Address,
    decimals: 18,
  },
  {
    symbol: "AAVE",
    address: "0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9" as Address,
    decimals: 18,
  },
];
