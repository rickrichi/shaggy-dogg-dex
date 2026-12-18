// src/lib/amm/cross-dex-legs.ts
// The Cross-DEX tab's two single-swap buttons, sent from the wallet in native ETH. Each button
// trades one leg of the live atomic quote on exactly the pool that quote chose:
//   SELL: ETH -> USDC on quote.sellVenue (the pool paying the most USDC)
//   BUY:  USDC -> ETH on quote.buyVenue (the pool returning the most WETH)
// The minimum each swap accepts comes from a fresh quote of that same pool at click time, never
// from prices typed into the what-if model.
import { type Abi, type Address, encodeFunctionData, type PublicClient, zeroAddress } from "viem";

import {
  AERODROME_CL_QUOTER_ABI,
  AERODROME_CL_SWAP_ROUTER_ABI,
  AERODROME_ROUTER_ABI,
  UNISWAP_V3_QUOTER_V2_ABI,
  UNISWAP_V3_SWAP_ROUTER_02_ABI,
} from "@/config/abis";

import { type BotQuoteVenues } from "./bot-market-snapshot";
import { type AtomicSpreadQuote, type SpreadVenue } from "./flash-routes";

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
