// src/lib/amm/flash-routes.test.ts
import { decodeFunctionData, parseEther, parseUnits } from "viem";
import { describe, expect, it, vi } from "vitest";

import {
  AERODROME_CL_SWAP_ROUTER_ABI,
  AERODROME_ROUTER_ABI,
  UNISWAP_V3_SWAP_ROUTER_02_ABI,
} from "@/config/abis";

import { type BotQuoteVenues, encodeV3Path } from "./bot-market-snapshot";
import {
  type AtomicSpreadQuote,
  atomicSpreadSteps,
  bestV3Cycle,
  feeCheckedFlashArgs,
  flashPremium,
  flashTriangleTokens,
  quoteAtomicSpread,
  SPREAD_LEG2_BUFFER_BPS,
  spreadVenueLabel,
  v3ExactInputStep,
} from "./flash-routes";
import { baseProfitBudget } from "./gas-cost";

const CBBTC = "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf";
const V: BotQuoteVenues = {
  uniswapV3Quoter: "0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a",
  uniswapV3Router: "0x2626664c2603336E57B271c5C0b26F421741e481",
  aerodromeRouter: "0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43",
  aerodromeFactory: "0x420DD381b31aEf6683db6B902084cB0FFECe40Da",
  weth: "0x4200000000000000000000000000000000000006",
  usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  candidates: [{ symbol: "cbBTC", address: CBBTC, decimals: 8 }],
};
const SELF = "0x70315019D12A11556C837970675cDC8Fa54d186b";
const v3 = (out: bigint) => ({ status: "success" as const, result: [out, [], [], 0n] });
const failed = { status: "failure" as const, error: new Error("no pool") };
/** A hand-rolled multicall mock cannot satisfy viem's generic signature; the code under test only reads results. */
type Quoter = Parameters<typeof quoteAtomicSpread>[0];
const asQuoter = (client: { multicall: unknown }): Quoter => client as unknown as Quoter;

describe("flash triangle", () => {
  it("borrows and returns the same asset, cycling through USDC/midAsset", () => {
    expect(flashTriangleTokens("USDC", V, CBBTC)).toEqual({
      tokens: [V.usdc, CBBTC, V.weth, V.usdc],
    });
    expect(flashTriangleTokens("WETH", V, CBBTC)).toEqual({
      tokens: [V.weth, V.usdc, CBBTC, V.weth],
    });
  });

  it("quotes every fee combination and keeps the best", async () => {
    const { tokens } = flashTriangleTokens("USDC", V, CBBTC);
    const best = encodeV3Path(tokens, [100, 500, 500]);
    const client = {
      multicall: vi.fn(async ({ contracts }: { contracts: Array<{ args: readonly unknown[] }> }) =>
        contracts.map((c) =>
          c.args[0] === best ? v3(parseUnits("101", 6)) : v3(parseUnits("99", 6))
        )
      ),
    };
    const cycle = await bestV3Cycle(
      asQuoter(client),
      V.uniswapV3Quoter,
      tokens,
      parseUnits("100", 6)
    );

    expect(client.multicall.mock.calls[0]?.[0].contracts).toHaveLength(4 * 4 * 4);
    expect(cycle?.fees).toEqual([100, 500, 500]);
    expect(cycle?.amountOut).toBe(parseUnits("101", 6));
  });

  it("returns null when no combination has liquidity", async () => {
    const client = {
      multicall: vi.fn(async ({ contracts }: { contracts: unknown[] }) =>
        contracts.map(() => failed)
      ),
    };
    const { tokens } = flashTriangleTokens("WETH", V, CBBTC);
    expect(
      await bestV3Cycle(asQuoter(client), V.uniswapV3Quoter, tokens, parseEther("1"))
    ).toBeNull();
  });

  it("computes Aave's premium from basis points", () => {
    expect(flashPremium(parseUnits("100", 6), 5)).toBe(parseUnits("0.05", 6));
    expect(flashPremium(2_001n, 5)).toBe(2n);
    expect(flashPremium(1n, 0)).toBe(0n);
  });

  it("reprices the flash cycle's final USDC minimum including premium and rounded-up gas", async () => {
    const principal = parseUnits("100", 6);
    const owed = principal + flashPremium(principal, 5);
    const budget = baseProfitBudget("USDC", 5, 2000);
    const feeWei = parseEther("0.0004") + 1n;
    const estimate = vi.fn().mockResolvedValue(feeWei);
    const { tokens } = flashTriangleTokens("USDC", V, CBBTC);
    const args = await feeCheckedFlashArgs(
      { asset: V.usdc, principal, owed, edge: parseUnits("7", 6), recipient: SELF },
      budget,
      (minimum) => [
        v3ExactInputStep(V.uniswapV3Router, tokens, [100, 500, 500], principal, minimum, SELF),
      ],
      estimate
    );
    const minimumNet = parseUnits("6", 6) + 1n;
    expect(estimate).toHaveBeenCalledTimes(2);
    expect(args).toBe(estimate.mock.calls[1]?.[0]);
    expect(args?.[2]).toBe(minimumNet);
    const swap = decodeFunctionData({
      abi: UNISWAP_V3_SWAP_ROUTER_02_ABI,
      data: args![4][0]!.callData,
    });
    expect(swap.args?.[0]).toMatchObject({ amountOutMinimum: owed + minimumNet });
  });
});

describe("atomic spread", () => {
  const amount = parseEther("1");

  it("enforces the current WETH profit target and the final gas estimate on the spread's buy leg", async () => {
    const quote: AtomicSpreadQuote = {
      sellVenue: "AERODROME",
      buyVenue: "UNISWAP",
      uniswapFee: 100,
      usdcMid: parseUnits("2000", 6),
      wethOut: parseEther("1.004"),
    };
    const budget = baseProfitBudget("WETH", 5, 2000);
    const owed = amount + flashPremium(amount, 5);
    const fee = parseEther("0.0004");
    const loan = {
      asset: V.weth,
      principal: amount,
      owed,
      edge: parseEther("0.0032"),
      recipient: SELF,
    } as const;
    const buildSteps = (minimum: bigint) =>
      atomicSpreadSteps(V, quote, amount, minimum, SELF, 999n);
    const estimate = vi.fn().mockResolvedValue(fee);
    const args = await feeCheckedFlashArgs(loan, budget, buildSteps, estimate);
    const minimumNet = parseEther("0.003");
    expect(args?.[2]).toBe(minimumNet);
    expect(args).toBe(estimate.mock.calls[1]?.[0]);
    const swap = decodeFunctionData({
      abi: UNISWAP_V3_SWAP_ROUTER_02_ABI,
      data: args![4][1]!.callData,
    });
    expect(swap.args?.[0]).toMatchObject({ amountOutMinimum: owed + minimumNet });
    await expect(
      feeCheckedFlashArgs({ ...loan, edge: minimumNet - 1n }, budget, buildSteps, estimate)
    ).resolves.toBeNull();
    await expect(
      feeCheckedFlashArgs(loan, baseProfitBudget("WETH", 6, 2000), buildSteps, estimate)
    ).resolves.toBeNull();
  });

  it("picks the direction that returns more WETH", async () => {
    const client = {
      multicall: vi
        .fn()
        // leg 1: Uniswap tiers (500 best), then Aerodrome
        .mockResolvedValueOnce([
          v3(parseUnits("2380", 6)),
          v3(parseUnits("2390", 6)),
          failed,
          failed,
          { status: "success", result: [amount, parseUnits("2385", 6)] },
        ])
        // leg 2: Aerodrome after Uniswap, then Uniswap tiers after Aerodrome
        .mockResolvedValueOnce([
          { status: "success", result: [parseUnits("2390", 6), parseEther("1.002")] },
          v3(parseEther("0.998")),
          failed,
          failed,
          failed,
        ]),
    };
    const quote = await quoteAtomicSpread(asQuoter(client), V, amount);

    expect(quote).toEqual({
      sellVenue: "UNISWAP",
      buyVenue: "AERODROME",
      uniswapFee: 500,
      usdcMid: parseUnits("2390", 6),
      wethOut: parseEther("1.002"),
    });
  });

  it("builds two legs that pay the router, with leg 1's minimum covering leg 2's input", () => {
    const quote: AtomicSpreadQuote = {
      sellVenue: "AERODROME",
      buyVenue: "UNISWAP",
      uniswapFee: 100,
      usdcMid: parseUnits("2400", 6),
      wethOut: parseEther("1.001"),
    };
    const [leg1, leg2] = atomicSpreadSteps(V, quote, amount, parseEther("1.0006"), SELF, 999n);
    const leg2In = (parseUnits("2400", 6) * (10_000n - SPREAD_LEG2_BUFFER_BPS)) / 10_000n;

    expect(leg1).toMatchObject({ target: V.aerodromeRouter, tokenIn: V.weth, amountIn: amount });
    const sell = decodeFunctionData({ abi: AERODROME_ROUTER_ABI, data: leg1!.callData });
    expect(sell.functionName).toBe("swapExactTokensForTokens");
    expect(sell.args).toEqual([
      amount,
      leg2In,
      [{ from: V.weth, to: V.usdc, stable: false, factory: V.aerodromeFactory }],
      SELF,
      999n,
    ]);

    expect(leg2).toMatchObject({ target: V.uniswapV3Router, tokenIn: V.usdc, amountIn: leg2In });
    const buy = decodeFunctionData({ abi: UNISWAP_V3_SWAP_ROUTER_02_ABI, data: leg2!.callData });
    expect(buy.functionName).toBe("exactInput");
    expect(buy.args?.[0]).toEqual({
      path: encodeV3Path([V.usdc, V.weth], [100]),
      recipient: SELF,
      amountIn: leg2In,
      amountOutMinimum: parseEther("1.0006"),
    });
  });
});

describe("atomic spread through Aerodrome CL pools", () => {
  const amount = parseEther("1");
  const CL_QUOTER = "0x254cF9E1E6e233aa1AC962CB9B05b2cfeAaE15b0" as const;
  const CL_ROUTER = "0xBE6D8f0d05cC4be24d5167a3eF062215bE6D18a5" as const;
  const VCL: BotQuoteVenues = {
    ...V,
    aerodromeCl: { quoter: CL_QUOTER, router: CL_ROUTER, tickSpacings: [1, 100] },
  };
  interface Call {
    address: string;
    functionName: string;
    args: readonly unknown[];
  }
  const isSell = (c: Call) =>
    c.functionName === "getAmountsOut"
      ? (c.args[1] as Array<{ from: string }>)[0]!.from === V.weth
      : (c.args[0] as { tokenIn: string }).tokenIn === V.weth;
  /** A client that prices each call by venue: `uni` per fee tier, `vol` volatile, `cl` per tick spacing. */
  const pricing = (p: {
    uniSell: Record<number, bigint>;
    uniBuy: Record<number, bigint>;
    volSell: bigint;
    volBuy: bigint;
    clSell: Record<number, bigint>;
    clBuy: Record<number, bigint>;
  }) => ({
    multicall: vi.fn(async ({ contracts }: { contracts: Call[] }) =>
      contracts.map((c) => {
        const sell = isSell(c);
        if (c.functionName === "getAmountsOut") {
          const out = sell ? p.volSell : p.volBuy;
          return out > 0n ? { status: "success" as const, result: [0n, out] } : failed;
        }
        const params = c.args[0] as { fee?: number; tickSpacing?: number };
        const out =
          c.address === CL_QUOTER
            ? (sell ? p.clSell : p.clBuy)[params.tickSpacing!]
            : (sell ? p.uniSell : p.uniBuy)[params.fee!];
        return out ? v3(out) : failed;
      })
    ),
  });

  it("keeps a complete Uniswap to CL route when Aerodrome cannot quote the opposite first leg", async () => {
    const client = pricing({
      uniSell: { 500: parseUnits("2000", 6) },
      uniBuy: {},
      volSell: 0n,
      volBuy: 0n,
      clSell: {},
      clBuy: { 100: parseEther("1.01") },
    });
    expect(await quoteAtomicSpread(asQuoter(client), VCL, amount)).toMatchObject({
      sellVenue: "UNISWAP",
      buyVenue: "AERODROME_CL",
      wethOut: parseEther("1.01"),
    });
  });
  it("keeps a complete CL to Uniswap route when Uniswap cannot sell first", async () => {
    const client = pricing({
      uniSell: {},
      uniBuy: { 500: parseEther("1.02") },
      volSell: 0n,
      volBuy: 0n,
      clSell: { 100: parseUnits("2000", 6) },
      clBuy: {},
    });
    expect(await quoteAtomicSpread(asQuoter(client), VCL, amount)).toMatchObject({
      sellVenue: "AERODROME_CL",
      buyVenue: "UNISWAP",
      wethOut: parseEther("1.02"),
    });
  });

  it("asks the CL quoter for every tick spacing on both legs", async () => {
    const client = pricing({
      uniSell: { 500: parseUnits("2390", 6) },
      uniBuy: { 500: parseEther("0.99") },
      volSell: parseUnits("2370", 6),
      volBuy: parseEther("0.99"),
      clSell: { 100: parseUnits("2391", 6) },
      clBuy: { 100: parseEther("0.999") },
    });
    await quoteAtomicSpread(asQuoter(client), VCL, amount);
    const [leg1, leg2] = client.multicall.mock.calls.map((call) => call[0].contracts as Call[]);
    const clSpacings = (cs: Call[]) =>
      cs
        .filter((c) => c.address === CL_QUOTER)
        .map((c) => (c.args[0] as { tickSpacing: number }).tickSpacing);
    expect(leg1).toHaveLength(4 + 1 + 2);
    expect(clSpacings(leg1!)).toEqual([1, 100]);
    expect(leg2).toHaveLength(1 + 2 + 4);
    expect(clSpacings(leg2!)).toEqual([1, 100]);
  });

  it("sells into the deep CL pool when it pays more than the volatile pool", async () => {
    const client = pricing({
      uniSell: { 500: parseUnits("2390", 6) },
      uniBuy: { 500: parseEther("0.9995") },
      volSell: parseUnits("2365", 6),
      volBuy: parseEther("0.99"),
      clSell: { 1: parseUnits("2300", 6), 100: parseUnits("2392", 6) },
      clBuy: { 100: parseEther("0.998") },
    });
    expect(await quoteAtomicSpread(asQuoter(client), VCL, amount)).toEqual({
      sellVenue: "AERODROME_CL",
      buyVenue: "UNISWAP",
      uniswapFee: 500,
      aerodromeTickSpacing: 100,
      usdcMid: parseUnits("2392", 6),
      wethOut: parseEther("0.9995"),
    });
  });

  it("buys back on the CL pool when that direction ends with more WETH", async () => {
    const client = pricing({
      uniSell: { 500: parseUnits("2390", 6) },
      uniBuy: { 500: parseEther("0.997") },
      volSell: parseUnits("2365", 6),
      volBuy: parseEther("0.99"),
      clSell: { 100: parseUnits("2380", 6) },
      clBuy: { 1: parseEther("0.95"), 100: parseEther("1.001") },
    });
    expect(await quoteAtomicSpread(asQuoter(client), VCL, amount)).toEqual({
      sellVenue: "UNISWAP",
      buyVenue: "AERODROME_CL",
      uniswapFee: 500,
      aerodromeTickSpacing: 100,
      usdcMid: parseUnits("2390", 6),
      wethOut: parseEther("1.001"),
    });
  });

  it("keeps the volatile pool as a candidate and reports no tick spacing for it", async () => {
    const client = pricing({
      uniSell: { 500: parseUnits("2390", 6) },
      uniBuy: { 500: parseEther("0.99") },
      volSell: parseUnits("2400", 6),
      volBuy: parseEther("0.98"),
      clSell: {},
      clBuy: {},
    });
    const quote = await quoteAtomicSpread(asQuoter(client), VCL, amount);
    expect(quote).toEqual({
      sellVenue: "AERODROME",
      buyVenue: "UNISWAP",
      uniswapFee: 500,
      usdcMid: parseUnits("2400", 6),
      wethOut: parseEther("0.99"),
    });
    expect(quote).not.toHaveProperty("aerodromeTickSpacing");
  });

  it("encodes the CL leg for the Slipstream router (selector 0xa026383e) paying the router", () => {
    const quote: AtomicSpreadQuote = {
      sellVenue: "UNISWAP",
      buyVenue: "AERODROME_CL",
      uniswapFee: 500,
      aerodromeTickSpacing: 100,
      usdcMid: parseUnits("2400", 6),
      wethOut: parseEther("1.001"),
    };
    const [leg1, leg2] = atomicSpreadSteps(VCL, quote, amount, parseEther("1.0006"), SELF, 999n);
    const leg2In = (parseUnits("2400", 6) * (10_000n - SPREAD_LEG2_BUFFER_BPS)) / 10_000n;
    expect(leg1).toMatchObject({ target: V.uniswapV3Router, tokenIn: V.weth, amountIn: amount });
    expect(leg2).toMatchObject({ target: CL_ROUTER, tokenIn: V.usdc, amountIn: leg2In });
    expect(leg2!.callData.slice(0, 10)).toBe("0xa026383e");
    const buy = decodeFunctionData({ abi: AERODROME_CL_SWAP_ROUTER_ABI, data: leg2!.callData });
    expect(buy.args?.[0]).toEqual({
      tokenIn: V.usdc,
      tokenOut: V.weth,
      tickSpacing: 100,
      recipient: SELF,
      deadline: 999n,
      amountIn: leg2In,
      amountOutMinimum: parseEther("1.0006"),
      sqrtPriceLimitX96: 0n,
    });
  });

  it("refuses a CL leg without the CL router or a tick spacing", () => {
    const quote: AtomicSpreadQuote = {
      sellVenue: "AERODROME_CL",
      buyVenue: "UNISWAP",
      uniswapFee: 500,
      usdcMid: parseUnits("2400", 6),
      wethOut: parseEther("1.001"),
    };
    expect(() => atomicSpreadSteps(VCL, quote, amount, 1n, SELF, 999n)).toThrow(/tick spacing/);
    expect(() =>
      atomicSpreadSteps(V, { ...quote, aerodromeTickSpacing: 100 }, amount, 1n, SELF, 999n)
    ).toThrow(/CL router/);
  });

  it("names the pool each leg uses", () => {
    const quote: AtomicSpreadQuote = {
      sellVenue: "AERODROME_CL",
      buyVenue: "UNISWAP",
      uniswapFee: 500,
      aerodromeTickSpacing: 100,
      usdcMid: 1n,
      wethOut: 1n,
    };
    expect(spreadVenueLabel("AERODROME_CL", quote)).toBe("Aerodrome CL (tick spacing 100)");
    expect(spreadVenueLabel("UNISWAP", quote)).toBe("Uniswap V3 0.05%");
    expect(spreadVenueLabel("AERODROME", quote)).toBe("Aerodrome volatile");
  });
});
