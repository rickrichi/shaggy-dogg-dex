import { type Address, decodeFunctionData, getAddress, zeroAddress } from "viem";
import { describe, expect, it, vi } from "vitest";

import { AERODROME_CL_SWAP_ROUTER_ABI, UNISWAP_V3_SWAP_ROUTER_02_ABI } from "@/config/abis";

import { quoteSpreadLeg, spreadLegCall, spreadLegMinimum, spreadLegVenue } from "./cross-dex-legs";

import type { BotQuoteVenues } from "./bot-market-snapshot";
import type { AtomicSpreadQuote } from "./flash-routes";

const WETH = "0x4200000000000000000000000000000000000006" as Address;
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as Address;
const ME = getAddress("0x00000000000000000000000000000000c0ffee01");
const venues: BotQuoteVenues = {
  uniswapV3Quoter: "0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a",
  uniswapV3Router: "0x2626664c2603336E57B271c5C0b26F421741e481",
  aerodromeRouter: "0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43",
  aerodromeFactory: "0x420DD381b31aEf6683db6B902084cB0FFECe40Da",
  aerodromeCl: {
    quoter: "0x254cF9E1E6e233aa1AC962CB9B05b2cfeAaE15b0",
    router: "0xBE6D8f0d05cC4be24d5167a3eF062215bE6D18a5",
    tickSpacings: [1, 10, 50, 100, 200],
  },
  weth: WETH,
  usdc: USDC,
  candidates: [],
};
const base = { uniswapFee: 500, usdcMid: 0n, wethOut: 0n } as const;
const uniToCl: AtomicSpreadQuote = {
  ...base,
  sellVenue: "UNISWAP",
  buyVenue: "AERODROME_CL",
  aerodromeTickSpacing: 100,
};
const clToUni: AtomicSpreadQuote = {
  ...base,
  sellVenue: "AERODROME_CL",
  buyVenue: "UNISWAP",
  aerodromeTickSpacing: 100,
};
const volToUni: AtomicSpreadQuote = { ...base, sellVenue: "AERODROME", buyVenue: "UNISWAP" };
const D = 1_800_000_000n;

describe("Cross-DEX wallet legs", () => {
  it("trades each leg on the pool the live quote chose", () => {
    expect(spreadLegVenue(uniToCl, "SELL")).toBe("UNISWAP");
    expect(spreadLegVenue(uniToCl, "BUY")).toBe("AERODROME_CL");
  });

  it("takes 0.5% off the click-time quote for the minimum", () => {
    expect(spreadLegMinimum(10_000n)).toBe(9_950n);
  });

  it("sells native ETH on Uniswap with refundETH, paying the wallet", () => {
    const c = spreadLegCall(venues, uniToCl, "SELL", 2n, 3n, ME, D);
    expect(c.address).toBe(venues.uniswapV3Router);
    expect(c.value).toBe(2n);
    const [deadline, data] = c.args as [bigint, Array<`0x${string}`>];
    expect(deadline).toBe(D);
    const swap = decodeFunctionData({ abi: UNISWAP_V3_SWAP_ROUTER_02_ABI, data: data[0]! });
    expect(swap.args?.[0]).toMatchObject({
      tokenIn: WETH,
      tokenOut: USDC,
      fee: 500,
      recipient: ME,
      amountIn: 2n,
      amountOutMinimum: 3n,
    });
    expect(
      decodeFunctionData({ abi: UNISWAP_V3_SWAP_ROUTER_02_ABI, data: data[1]! })
    ).toMatchObject({ functionName: "refundETH" });
  });

  it("buys ETH on Uniswap: the router keeps WETH, then unwraps at least the minimum to the wallet", () => {
    const c = spreadLegCall(venues, clToUni, "BUY", 5n, 7n, ME, D);
    expect(c.value).toBeUndefined();
    const [, data] = c.args as [bigint, Array<`0x${string}`>];
    const swap = decodeFunctionData({ abi: UNISWAP_V3_SWAP_ROUTER_02_ABI, data: data[0]! });
    expect(swap.args?.[0]).toMatchObject({
      tokenIn: USDC,
      tokenOut: WETH,
      recipient: "0x0000000000000000000000000000000000000002",
    });
    expect(decodeFunctionData({ abi: UNISWAP_V3_SWAP_ROUTER_02_ABI, data: data[1]! }).args).toEqual(
      [7n, ME]
    );
  });

  it("buys ETH on Aerodrome CL at the quoted tick spacing and unwraps to the wallet", () => {
    const c = spreadLegCall(venues, uniToCl, "BUY", 5n, 7n, ME, D);
    expect(c.address).toBe(venues.aerodromeCl!.router);
    const [data] = c.args as [Array<`0x${string}`>];
    const swap = decodeFunctionData({ abi: AERODROME_CL_SWAP_ROUTER_ABI, data: data[0]! });
    expect(swap.args?.[0]).toMatchObject({
      tokenIn: USDC,
      tokenOut: WETH,
      tickSpacing: 100,
      recipient: zeroAddress,
      deadline: D,
      amountIn: 5n,
      amountOutMinimum: 7n,
    });
    expect(decodeFunctionData({ abi: AERODROME_CL_SWAP_ROUTER_ABI, data: data[1]! })).toMatchObject(
      { functionName: "unwrapWETH9", args: [7n, ME] }
    );
  });

  it("sells native ETH on Aerodrome CL with refundETH", () => {
    const c = spreadLegCall(venues, clToUni, "SELL", 2n, 3n, ME, D);
    expect(c.value).toBe(2n);
    const [data] = c.args as [Array<`0x${string}`>];
    expect(
      decodeFunctionData({ abi: AERODROME_CL_SWAP_ROUTER_ABI, data: data[0]! }).args?.[0]
    ).toMatchObject({ tokenIn: WETH, recipient: ME });
    expect(decodeFunctionData({ abi: AERODROME_CL_SWAP_ROUTER_ABI, data: data[1]! })).toMatchObject(
      { functionName: "refundETH" }
    );
  });

  it("uses the volatile router's ETH functions for the volatile pool", () => {
    const sell = spreadLegCall(venues, volToUni, "SELL", 2n, 3n, ME, D);
    expect(sell).toMatchObject({
      address: venues.aerodromeRouter,
      functionName: "swapExactETHForTokens",
      value: 2n,
    });
    const buy = spreadLegCall(venues, { ...volToUni, buyVenue: "AERODROME" }, "BUY", 5n, 7n, ME, D);
    expect(buy).toMatchObject({ functionName: "swapExactTokensForETH" });
    expect(buy.args.slice(0, 2)).toEqual([5n, 7n]);
  });

  it("refuses zero amounts and a CL leg without a tick spacing", () => {
    expect(() => spreadLegCall(venues, uniToCl, "SELL", 0n, 1n, ME, D)).toThrow();
    expect(() => spreadLegCall(venues, uniToCl, "SELL", 1n, 0n, ME, D)).toThrow();
    const noSpacing: AtomicSpreadQuote = {
      ...base,
      sellVenue: "AERODROME_CL",
      buyVenue: "UNISWAP",
    };
    expect(() => spreadLegCall(venues, noSpacing, "SELL", 1n, 1n, ME, D)).toThrow(/tick spacing/);
  });

  it("quotes the exact pool: fee tier, tick spacing or volatile route", async () => {
    const multicall = vi.fn(async ({ contracts }: { contracts: Array<{ functionName: string }> }) =>
      contracts.map((c) => ({
        status: "success" as const,
        result: c.functionName === "getAmountsOut" ? [1n, 42n] : [41n, 0n, 0, 0n],
      }))
    );
    const client = { multicall } as never;
    expect(await quoteSpreadLeg(client, venues, uniToCl, "SELL", 2n)).toBe(41n);
    expect(multicall.mock.calls[0]![0].contracts[0]).toMatchObject({
      address: venues.uniswapV3Quoter,
      args: [{ tokenIn: WETH, tokenOut: USDC, amountIn: 2n, fee: 500 }],
    });
    expect(await quoteSpreadLeg(client, venues, uniToCl, "BUY", 5n)).toBe(41n);
    expect(multicall.mock.calls[1]![0].contracts[0]).toMatchObject({
      address: venues.aerodromeCl!.quoter,
      args: [{ tokenIn: USDC, tokenOut: WETH, amountIn: 5n, tickSpacing: 100 }],
    });
    expect(await quoteSpreadLeg(client, venues, volToUni, "SELL", 2n)).toBe(42n);
  });

  it("returns null when the pool cannot quote", async () => {
    const failing = { multicall: async () => [{ status: "failure", error: new Error("x") }] };
    expect(await quoteSpreadLeg(failing as never, venues, uniToCl, "SELL", 2n)).toBeNull();
    const throwing = {
      multicall: async () => {
        throw new Error("rpc down");
      },
    };
    expect(await quoteSpreadLeg(throwing as never, venues, uniToCl, "SELL", 2n)).toBeNull();
  });
});
