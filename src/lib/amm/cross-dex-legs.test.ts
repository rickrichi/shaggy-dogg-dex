import { type Address, decodeFunctionData, getAddress, zeroAddress } from "viem";
import { describe, expect, it, vi } from "vitest";

import { AERODROME_CL_SWAP_ROUTER_ABI, UNISWAP_V3_SWAP_ROUTER_02_ABI } from "@/config/abis";

import {
  quoteSpreadLeg,
  readSpreadLegFeeRate,
  spreadLegCall,
  spreadLegMinimum,
  spreadLegVenue,
  spreadModel,
  spreadModelSeed,
} from "./cross-dex-legs";

import type { BotQuoteVenues } from "./bot-market-snapshot";
import type { AtomicSpreadLoan, AtomicSpreadQuote } from "./flash-routes";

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

describe("what-if model", () => {
  const loan: AtomicSpreadLoan = {
    ...uniToCl,
    usdcMid: 2_879_610_000n, // 2 ETH sold on Uniswap
    wethOut: 1_995_639_000_000_000_000n, // bought back on Aerodrome CL
    principal: 2_000_000_000_000_000_000n,
    premium: 1_000_000_000_000_000n,
  };

  it("starts from the live round trip and reproduces its result", () => {
    const seed = spreadModelSeed(loan, 0.0005, 0.000177)!;
    expect(seed.uniswapFeeRate).toBe(0.0005);
    expect(seed.aerodromeFeeRate).toBe(0.000177);
    // Selling on Uniswap received 1,439.805 per ETH after its fee; before the fee:
    expect(seed.uniswapPrice).toBe(Number((1439.805 / 0.9995).toFixed(2)));
    const m = spreadModel(seed, true, 2)!;
    // Live: 2,879.61 USDC in; buying back spends 2,878.170195 for 1.995639 ETH.
    const live = 2879.61 - 2 * (2878.170195 / 1.995639);
    expect(m.netUsd).toBeCloseTo(live, 1);
    expect(m.netUsd).toBeLessThan(0);
    expect(m.grossUsd).toBeLessThan(0); // buying back costs more than selling paid
  });

  it("maps the prices to the right venues when Aerodrome is the sell pool", () => {
    const seed = spreadModelSeed(
      { ...loan, sellVenue: "AERODROME_CL", buyVenue: "UNISWAP" },
      0,
      0
    )!;
    expect(seed.aerodromePrice).toBe(1439.81);
    expect(seed.uniswapFeeRate).toBe(0);
    expect(spreadModel(seed, false, 2)!.sellPrice).toBe(1439.81);
  });

  it("is directional: a lower sell price than buy price is a loss, never a reversed profit", () => {
    const inputs = {
      uniswapPrice: 1439,
      aerodromePrice: 1440,
      uniswapFeeRate: 0,
      aerodromeFeeRate: 0,
    };
    expect(spreadModel(inputs, true, 2)!.netUsd).toBeCloseTo(-2, 9);
    expect(spreadModel(inputs, false, 2)!.netUsd).toBeCloseTo(2, 9);
  });

  it("charges the sell fee on proceeds and the buy fee on the cost", () => {
    const m = spreadModel(
      { uniswapPrice: 1000, aerodromePrice: 1000, uniswapFeeRate: 0.01, aerodromeFeeRate: 0.01 },
      true,
      1
    )!;
    expect(m.netUsd).toBeCloseTo(990 - 1000 / 0.99, 9);
    expect(m.feesUsd).toBeCloseTo(-m.netUsd, 9);
  });

  it("refuses unusable inputs", () => {
    expect(spreadModelSeed({ ...loan, wethOut: 0n }, 0, 0)).toBeNull();
    expect(spreadModelSeed(loan, 1, 0)).toBeNull();
    const ok = { uniswapPrice: 1, aerodromePrice: 1, uniswapFeeRate: 0, aerodromeFeeRate: 0 };
    expect(spreadModel(ok, true, 0)).toBeNull();
    expect(spreadModel({ ...ok, uniswapPrice: 0 }, true, 1)).toBeNull();
  });
});

describe("live pool fees", () => {
  it("reads Uniswap's fee from the quoted tier without a call", async () => {
    const readContract = vi.fn();
    expect(await readSpreadLegFeeRate({ readContract } as never, venues, uniToCl, "SELL")).toBe(
      0.0005
    );
    expect(readContract).not.toHaveBeenCalled();
  });

  it("reads a Slipstream pool's dynamic fee from the pool at the quoted tick spacing", async () => {
    const POOL = "0xb2cc224c1c9feE385f8ad6a55b4d94E92359DC59";
    const readContract = vi.fn(
      async ({ functionName, args }: { functionName: string; args?: unknown[] }) => {
        if (functionName === "factory") return "0x5e7BB104d84c7CB9B682AaC2F3d509f5F406809A";
        if (functionName === "getPool") return args?.[2] === 100 ? POOL : zeroAddress;
        return 177;
      }
    );
    expect(await readSpreadLegFeeRate({ readContract } as never, venues, uniToCl, "BUY")).toBe(
      0.000177
    );
  });

  it("reads the volatile pool's fee in basis points, and returns null when unreadable", async () => {
    const readContract = vi.fn(async ({ functionName }: { functionName: string }) =>
      functionName === "getPool" ? "0xcDAC0d6c6C59727a65F871236188350531885C43" : 30n
    );
    expect(await readSpreadLegFeeRate({ readContract } as never, venues, volToUni, "SELL")).toBe(
      0.003
    );
    const failing = {
      readContract: async () => {
        throw new Error("rpc down");
      },
    };
    expect(await readSpreadLegFeeRate(failing as never, venues, volToUni, "SELL")).toBeNull();
  });
});
