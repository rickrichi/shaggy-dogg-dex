// src/lib/amm/cross-dex-legs.ts
// The Cross-DEX tab's two single-swap buttons, sent from the wallet in native ETH. Each button
// trades one leg of the live atomic quote on exactly the pool that quote chose:
//   SELL: ETH -> USDC on quote.sellVenue (the pool paying the most USDC)
//   BUY:  USDC -> ETH on quote.buyVenue (the pool returning the most WETH)
// The minimum each swap accepts comes from a fresh quote of that same pool at click time, never
// from prices typed into the what-if model.
import {
  type Abi,
  type Address,
  encodeFunctionData,
  formatEther,
  formatUnits,
  parseAbi,
  type PublicClient,
  zeroAddress,
} from "viem";

import {
  AERODROME_CL_QUOTER_ABI,
  AERODROME_CL_SWAP_ROUTER_ABI,
  AERODROME_ROUTER_ABI,
  UNISWAP_V3_QUOTER_V2_ABI,
  UNISWAP_V3_SWAP_ROUTER_02_ABI,
} from "@/config/abis";

import { type BotQuoteVenues } from "./bot-market-snapshot";
import {
  type AtomicSpreadLoan,
  type AtomicSpreadQuote,
  spreadLeg2Input,
  type SpreadVenue,
} from "./flash-routes";

export type SpreadLeg = "SELL" | "BUY";
export const SPREAD_LEG_SLIPPAGE_BPS = 50n;

/** SwapRouter02's sentinel for "this router", so it holds the WETH until unwrapWETH9. */
const ROUTER02_SELF: Address = "0x0000000000000000000000000000000000000002";

export interface SpreadLegCall {
  readonly address: Address;
  readonly abi: Abi;
  readonly functionName: string;
  readonly args: readonly unknown[];
  readonly value?: bigint;
}

export const spreadLegVenue = (quote: AtomicSpreadQuote, leg: SpreadLeg): SpreadVenue =>
  leg === "SELL" ? quote.sellVenue : quote.buyVenue;

export const spreadLegMinimum = (quoted: bigint) =>
  (quoted * (10_000n - SPREAD_LEG_SLIPPAGE_BPS)) / 10_000n;

function legTokens(venues: BotQuoteVenues, leg: SpreadLeg) {
  return leg === "SELL"
    ? { tokenIn: venues.weth, tokenOut: venues.usdc }
    : { tokenIn: venues.usdc, tokenOut: venues.weth };
}

function clConfig(venues: BotQuoteVenues, quote: AtomicSpreadQuote) {
  if (!venues.aerodromeCl || quote.aerodromeTickSpacing === undefined)
    throw new Error("Aerodrome CL leg needs the CL router and the quoted tick spacing");
  return { ...venues.aerodromeCl, tickSpacing: quote.aerodromeTickSpacing };
}

/** One pool's output for `amountIn`, or null when it cannot quote. Pass a block-pinned client. */
export async function quoteSpreadLeg(
  client: Pick<PublicClient, "multicall">,
  venues: BotQuoteVenues,
  quote: AtomicSpreadQuote,
  leg: SpreadLeg,
  amountIn: bigint
): Promise<bigint | null> {
  if (amountIn <= 0n) return null;
  const { tokenIn, tokenOut } = legTokens(venues, leg);
  const venue = spreadLegVenue(quote, leg);
  const call =
    venue === "UNISWAP"
      ? {
          address: venues.uniswapV3Quoter,
          abi: UNISWAP_V3_QUOTER_V2_ABI as Abi,
          functionName: "quoteExactInputSingle",
          args: [{ tokenIn, tokenOut, amountIn, fee: quote.uniswapFee, sqrtPriceLimitX96: 0n }],
        }
      : venue === "AERODROME_CL"
        ? {
            address: clConfig(venues, quote).quoter,
            abi: AERODROME_CL_QUOTER_ABI as Abi,
            functionName: "quoteExactInputSingle",
            args: [
              {
                tokenIn,
                tokenOut,
                amountIn,
                tickSpacing: clConfig(venues, quote).tickSpacing,
                sqrtPriceLimitX96: 0n,
              },
            ],
          }
        : {
            address: venues.aerodromeRouter,
            abi: AERODROME_ROUTER_ABI as Abi,
            functionName: "getAmountsOut",
            args: [
              amountIn,
              [{ from: tokenIn, to: tokenOut, stable: false, factory: venues.aerodromeFactory }],
            ],
          };
  let results;
  try {
    results = await client.multicall({ allowFailure: true, contracts: [call] });
  } catch {
    return null;
  }
  const r = results[0];
  if (r?.status !== "success") return null;
  const out = Array.isArray(r.result) ? (r.result as readonly bigint[]) : null;
  const amount = venue === "AERODROME" ? out?.at(-1) : out?.[0];
  return typeof amount === "bigint" && amount > 0n ? amount : null;
}

/** The wallet transaction for one leg: native ETH in for SELL, native ETH out for BUY. */
export function spreadLegCall(
  venues: BotQuoteVenues,
  quote: AtomicSpreadQuote,
  leg: SpreadLeg,
  amountIn: bigint,
  minimumOut: bigint,
  recipient: Address,
  deadline: bigint
): SpreadLegCall {
  if (amountIn <= 0n || minimumOut <= 0n) throw new Error("Invalid Cross-DEX leg amounts");
  const { tokenIn, tokenOut } = legTokens(venues, leg);
  const nativeIn = leg === "SELL";
  const venue = spreadLegVenue(quote, leg);
  if (venue === "AERODROME") {
    const routes = [
      { from: tokenIn, to: tokenOut, stable: false, factory: venues.aerodromeFactory },
    ];
    return nativeIn
      ? {
          address: venues.aerodromeRouter,
          abi: AERODROME_ROUTER_ABI as Abi,
          functionName: "swapExactETHForTokens",
          args: [minimumOut, routes, recipient, deadline],
          value: amountIn,
        }
      : {
          address: venues.aerodromeRouter,
          abi: AERODROME_ROUTER_ABI as Abi,
          functionName: "swapExactTokensForETH",
          args: [amountIn, minimumOut, routes, recipient, deadline],
        };
  }
  if (venue === "UNISWAP") {
    const swap = encodeFunctionData({
      abi: UNISWAP_V3_SWAP_ROUTER_02_ABI,
      functionName: "exactInputSingle",
      args: [
        {
          tokenIn,
          tokenOut,
          fee: quote.uniswapFee,
          recipient: nativeIn ? recipient : ROUTER02_SELF,
          amountIn,
          amountOutMinimum: minimumOut,
          sqrtPriceLimitX96: 0n,
        },
      ],
    });
    const settle = nativeIn
      ? encodeFunctionData({ abi: UNISWAP_V3_SWAP_ROUTER_02_ABI, functionName: "refundETH" })
      : encodeFunctionData({
          abi: UNISWAP_V3_SWAP_ROUTER_02_ABI,
          functionName: "unwrapWETH9",
          args: [minimumOut, recipient],
        });
    return {
      address: venues.uniswapV3Router,
      abi: UNISWAP_V3_SWAP_ROUTER_02_ABI as Abi,
      functionName: "multicall",
      args: [deadline, [swap, settle]],
      ...(nativeIn ? { value: amountIn } : {}),
    };
  }
  const cl = clConfig(venues, quote);
  const swap = encodeFunctionData({
    abi: AERODROME_CL_SWAP_ROUTER_ABI,
    functionName: "exactInputSingle",
    args: [
      {
        tokenIn,
        tokenOut,
        tickSpacing: cl.tickSpacing,
        // address(0) makes this periphery router keep the WETH for unwrapWETH9.
        recipient: nativeIn ? recipient : zeroAddress,
        deadline,
        amountIn,
        amountOutMinimum: minimumOut,
        sqrtPriceLimitX96: 0n,
      },
    ],
  });
  const settle = nativeIn
    ? encodeFunctionData({ abi: AERODROME_CL_SWAP_ROUTER_ABI, functionName: "refundETH" })
    : encodeFunctionData({
        abi: AERODROME_CL_SWAP_ROUTER_ABI,
        functionName: "unwrapWETH9",
        args: [minimumOut, recipient],
      });
  return {
    address: cl.router,
    abi: AERODROME_CL_SWAP_ROUTER_ABI as Abi,
    functionName: "multicall",
    args: [[swap, settle]],
    ...(nativeIn ? { value: amountIn } : {}),
  };
}

const clQuoterAbi = parseAbi(["function factory() view returns (address)"]);
const clFactoryAbi = parseAbi(["function getPool(address,address,int24) view returns (address)"]);
const clPoolAbi = parseAbi(["function fee() view returns (uint24)"]);
const volatileFactoryAbi = parseAbi([
  "function getPool(address,address,bool) view returns (address)",
  "function getFee(address,bool) view returns (uint256)",
]);

/**
 * The live swap fee of the pool one leg trades, as a fraction (0.0005 = 0.05%), or null when it
 * cannot be read. Slipstream fees are dynamic, so they are read from the pool itself.
 */
export async function readSpreadLegFeeRate(
  client: Pick<PublicClient, "readContract">,
  venues: BotQuoteVenues,
  quote: AtomicSpreadQuote,
  leg: SpreadLeg
): Promise<number | null> {
  const venue = spreadLegVenue(quote, leg);
  if (venue === "UNISWAP") return quote.uniswapFee / 1_000_000;
  try {
    if (venue === "AERODROME_CL") {
      const cl = clConfig(venues, quote);
      const factory = await client.readContract({
        address: cl.quoter,
        abi: clQuoterAbi,
        functionName: "factory",
      });
      const pool = await client.readContract({
        address: factory,
        abi: clFactoryAbi,
        functionName: "getPool",
        args: [venues.weth, venues.usdc, cl.tickSpacing],
      });
      if (pool === zeroAddress) return null;
      const fee = await client.readContract({ address: pool, abi: clPoolAbi, functionName: "fee" });
      return Number(fee) / 1_000_000;
    }
    const pool = await client.readContract({
      address: venues.aerodromeFactory,
      abi: volatileFactoryAbi,
      functionName: "getPool",
      args: [venues.weth, venues.usdc, false],
    });
    if (pool === zeroAddress) return null;
    const fee = await client.readContract({
      address: venues.aerodromeFactory,
      abi: volatileFactoryAbi,
      functionName: "getFee",
      args: [pool, false],
    });
    return Number(fee) / 10_000; // basis points
  } catch {
    return null;
  }
}

export interface SpreadModelSeed {
  readonly uniswapPrice: number;
  readonly aerodromePrice: number;
  readonly uniswapFeeRate: number;
  readonly aerodromeFeeRate: number;
}

/**
 * Starting prices for the what-if model from the live round trip: the sell pool's price is what
 * selling `principal` ETH receives there, the buy pool's is what buying ETH back costs there, both
 * at the trade size and stated before the pool fee (the model charges the fee separately).
 */
export function spreadModelSeed(
  quote: AtomicSpreadLoan,
  sellFeeRate: number,
  buyFeeRate: number
): SpreadModelSeed | null {
  const units = Number(formatEther(quote.principal));
  const received = Number(formatUnits(quote.usdcMid, 6));
  const spent = Number(formatUnits(spreadLeg2Input(quote.usdcMid), 6));
  const bought = Number(formatEther(quote.wethOut));
  if (!(units > 0 && received > 0 && spent > 0 && bought > 0)) return null;
  if (!(sellFeeRate >= 0 && sellFeeRate < 1 && buyFeeRate >= 0 && buyFeeRate < 1)) return null;
  const sellPrice = received / units / (1 - sellFeeRate);
  const buyPrice = (spent / bought) * (1 - buyFeeRate);
  const round = (x: number) => Number(x.toFixed(2));
  return quote.sellVenue === "UNISWAP"
    ? {
        uniswapPrice: round(sellPrice),
        aerodromePrice: round(buyPrice),
        uniswapFeeRate: sellFeeRate,
        aerodromeFeeRate: buyFeeRate,
      }
    : {
        uniswapPrice: round(buyPrice),
        aerodromePrice: round(sellPrice),
        uniswapFeeRate: buyFeeRate,
        aerodromeFeeRate: sellFeeRate,
      };
}

export interface SpreadModelInputs {
  readonly uniswapPrice: number;
  readonly aerodromePrice: number;
  readonly uniswapFeeRate: number;
  readonly aerodromeFeeRate: number;
}

export interface SpreadModelResult {
  readonly sellPrice: number;
  readonly buyPrice: number;
  readonly sellFeeRate: number;
  readonly buyFeeRate: number;
  /** (sell price - buy price) x units, before pool fees. Negative when buying back costs more. */
  readonly grossUsd: number;
  readonly feesUsd: number;
  readonly netUsd: number;
}

/**
 * The what-if round trip in a fixed direction: sell `units` ETH at the sell pool's price less its
 * fee, buy the same ETH back at the buy pool's price plus its fee. Prices are before pool fees.
 */
export function spreadModel(
  inputs: SpreadModelInputs,
  sellOnUniswap: boolean,
  units: number
): SpreadModelResult | null {
  const sellPrice = sellOnUniswap ? inputs.uniswapPrice : inputs.aerodromePrice;
  const buyPrice = sellOnUniswap ? inputs.aerodromePrice : inputs.uniswapPrice;
  const sellFeeRate = sellOnUniswap ? inputs.uniswapFeeRate : inputs.aerodromeFeeRate;
  const buyFeeRate = sellOnUniswap ? inputs.aerodromeFeeRate : inputs.uniswapFeeRate;
  if (!(sellPrice > 0 && buyPrice > 0 && units > 0)) return null;
  if (!(sellFeeRate >= 0 && sellFeeRate < 1 && buyFeeRate >= 0 && buyFeeRate < 1)) return null;
  const received = sellPrice * (1 - sellFeeRate) * units;
  const paid = (buyPrice / (1 - buyFeeRate)) * units;
  const grossUsd = (sellPrice - buyPrice) * units;
  const netUsd = received - paid;
  return {
    sellPrice,
    buyPrice,
    sellFeeRate,
    buyFeeRate,
    grossUsd,
    feesUsd: grossUsd - netUsd,
    netUsd,
  };
}
