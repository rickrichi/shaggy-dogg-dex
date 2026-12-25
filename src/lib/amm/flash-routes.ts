// src/lib/amm/flash-routes.ts
// Routes for AtomicFlashArbitrageRouter.executeGenericArbitrage, priced live on Base:
//   flash triangle  - borrow USDC or WETH from Aave, run a Uniswap V3 cycle back to it
//   atomic spread   - borrow WETH, sell it for USDC on the venue paying more, buy WETH back on the
//                     other venue, all inside one flash loan
// The router repays Aave and reverts unless it ends with principal + premium + minNetProfit, so a
// route either completes with that profit or nothing happens.

import {
  type Abi,
  type Address,
  encodeFunctionData,
  erc20Abi,
  type Hex,
  parseAbi,
  type PublicClient,
} from "viem";

import {
  AERODROME_CL_QUOTER_ABI,
  AERODROME_CL_SWAP_ROUTER_ABI,
  AERODROME_ROUTER_ABI,
  UNISWAP_V3_QUOTER_V2_ABI,
  UNISWAP_V3_SWAP_ROUTER_02_ABI,
} from "@/config/abis";

import { type BotQuoteVenues, encodeV3Path } from "./bot-market-snapshot";
import { feeCheckedCall } from "./gas-cost";
import { V3_FEE_TIERS } from "./uniswap-v3";

import type { baseProfitBudget } from "./gas-cost";

const ALL_TIERS: readonly number[] = V3_FEE_TIERS.map((tier) => tier.fee);

const AAVE_POOL_PREMIUM_ABI = [
  {
    type: "function",
    name: "FLASHLOAN_PREMIUM_TOTAL",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint128" }],
  },
] as const;

/** One step of executeGenericArbitrage: the router approves `tokenIn` to `target`, then calls it. */
export interface SwapStep {
  readonly target: Address;
  readonly tokenIn: Address;
  readonly amountIn: bigint;
  readonly callData: Hex;
}

export type FlashArbitrageArgs = readonly [Address, bigint, bigint, Address, readonly SwapStep[]];

/** Both the final swap and the flash router enforce the selected net target plus buffered fees. */
export async function feeCheckedFlashArgs(
  loan: { asset: Address; principal: bigint; owed: bigint; edge: bigint; recipient: Address },
  budget: ReturnType<typeof baseProfitBudget>,
  buildSteps: (minimumOutput: bigint) => readonly SwapStep[],
  estimateFee: (args: FlashArbitrageArgs) => Promise<bigint>
) {
  return feeCheckedCall<FlashArbitrageArgs>(
    (minimumProfit) => [
      loan.asset,
      loan.principal,
      minimumProfit,
      loan.recipient,
      buildSteps(loan.owed + minimumProfit),
    ],
    estimateFee,
    (loan.edge * 70n) / 100n,
    budget.target,
    loan.edge,
    budget.feeInAsset
  );
}

export interface V3Cycle {
  readonly tokens: readonly Address[];
  readonly fees: readonly number[];
  readonly amountOut: bigint;
}

/** AERODROME is the volatile (constant-product) pool; AERODROME_CL a Slipstream pool. */
export type SpreadVenue = "UNISWAP" | "AERODROME" | "AERODROME_CL";

export interface AtomicSpreadQuote {
  readonly sellVenue: SpreadVenue; // WETH -> USDC here (pays more USDC per WETH)
  readonly buyVenue: SpreadVenue; // USDC -> WETH here
  readonly uniswapFee: number; // V3 tier used for the Uniswap leg
  readonly aerodromeTickSpacing?: number; // set when the Aerodrome leg is AERODROME_CL
  readonly usdcMid: bigint; // USDC out of the first leg
  readonly wethOut: bigint; // WETH out of the second leg
}

/** A readable name for one leg of a spread, including the pool it uses. */
export function spreadVenueLabel(venue: SpreadVenue, quote: AtomicSpreadQuote): string {
  if (venue === "UNISWAP") return `Uniswap V3 ${(quote.uniswapFee / 10_000).toFixed(2)}%`;
  if (venue === "AERODROME_CL")
    return `Aerodrome CL (tick spacing ${quote.aerodromeTickSpacing ?? "?"})`;
  return "Aerodrome volatile";
}

export interface AtomicSpreadLoan extends AtomicSpreadQuote {
  readonly principal: bigint;
  readonly premium: bigint;
}

type Quoter = Pick<PublicClient, "multicall">;
interface ReadCall {
  address: Address;
  abi: Abi;
  functionName: string;
  args: readonly unknown[];
}

function quotedAmount(
  result: { status: string; result?: unknown } | undefined
): bigint | undefined {
  if (result?.status !== "success") return undefined;
  const value = Array.isArray(result.result) ? result.result[0] : result.result;
  return typeof value === "bigint" && value > 0n ? value : undefined;
}

/** Aave's live flash-loan premium in basis points (5 on Base at the time of writing). */
export async function readAavePremiumBps(
  client: Pick<PublicClient, "readContract">,
  pool: Address
) {
  return Number(
    await client.readContract({
      address: pool,
      abi: AAVE_POOL_PREMIUM_ABI,
      functionName: "FLASHLOAN_PREMIUM_TOTAL",
    })
  );
}

/** What Aave can lend of `asset`: the token balance its reserve holds. */
export async function readAaveAvailable(
  client: Pick<PublicClient, "readContract">,
  pool: Address,
  asset: Address
): Promise<bigint> {
  const aToken = await client.readContract({
    address: pool,
    abi: parseAbi(["function getReserveAToken(address asset) view returns (address)"]),
    functionName: "getReserveAToken",
    args: [asset],
  });
  return client.readContract({
    address: asset,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [aToken],
  });
}

export const flashPremium = (amount: bigint, premiumBps: number) =>
  (amount * BigInt(premiumBps) + 9_999n) / 10_000n;

/**
 * Best Uniswap V3 cycle through `tokens` (first == last) over every fee-tier combination.
 * Null when no combination has liquidity.
 */
export async function bestV3Cycle(
  client: Quoter,
  quoter: Address,
  tokens: readonly Address[],
  amountIn: bigint
): Promise<V3Cycle | null> {
  const hopTiers = tokens.slice(1).map(() => ALL_TIERS);
  const combos = hopTiers.reduce<number[][]>(
    (acc, tiers) => acc.flatMap((prefix) => tiers.map((fee) => [...prefix, fee])),
    [[]]
  );
  let results;
  try {
    results = await client.multicall({
      allowFailure: true,
      contracts: combos.map((fees) => ({
        address: quoter,
        abi: UNISWAP_V3_QUOTER_V2_ABI as Abi,
        functionName: "quoteExactInput",
        args: [encodeV3Path(tokens, fees), amountIn],
      })),
    });
  } catch {
    return null;
  }
  let best: V3Cycle | null = null;
  combos.forEach((fees, i) => {
    const out = quotedAmount(results[i]);
    if (out !== undefined && (!best || out > best.amountOut))
      best = { tokens, fees, amountOut: out };
  });
  return best;
}

/**
 * The flash triangle for a borrowed asset: USDC -> midAsset -> WETH -> USDC, or
 * WETH -> USDC -> midAsset -> WETH. `midAsset` is the caller's choice (typically the top result
 * from rankMidAssetCandidates) since `venues` no longer carries one fixed middle asset.
 */
export function flashTriangleTokens(
  asset: "USDC" | "WETH",
  venues: BotQuoteVenues,
  midAsset: Address
) {
  const { weth, usdc } = venues;
  return asset === "USDC"
    ? { tokens: [usdc, midAsset, weth, usdc] as const }
    : { tokens: [weth, usdc, midAsset, weth] as const };
}

/**
 * Both directions of the WETH/USDC spread for `amountWeth` (wei): sell on one venue, buy back on the
 * other. Returns the direction that ends with more WETH, or null when neither complete direction can quote.
 */
export async function quoteAtomicSpread(
  client: Quoter,
  venues: BotQuoteVenues,
  amountWeth: bigint
): Promise<AtomicSpreadQuote | null> {
  const { weth, usdc } = venues;
  const quoter = { address: venues.uniswapV3Quoter, abi: UNISWAP_V3_QUOTER_V2_ABI as Abi };
  const aero = (from: Address, to: Address, amount: bigint): ReadCall => ({
    address: venues.aerodromeRouter,
    abi: AERODROME_ROUTER_ABI as Abi,
    functionName: "getAmountsOut",
    args: [amount, [{ from, to, stable: false, factory: venues.aerodromeFactory }]],
  });
  const uni = (from: Address, to: Address, amount: bigint, fee: number): ReadCall => ({
    ...quoter,
    functionName: "quoteExactInputSingle",
    args: [{ tokenIn: from, tokenOut: to, amountIn: amount, fee, sqrtPriceLimitX96: 0n }],
  });
  const cl = venues.aerodromeCl;
  const spacings = cl?.tickSpacings ?? [];
  const clQuote = (from: Address, to: Address, amount: bigint, tickSpacing: number): ReadCall => ({
    address: cl?.quoter ?? venues.aerodromeRouter,
    abi: AERODROME_CL_QUOTER_ABI as Abi,
    functionName: "quoteExactInputSingle",
    args: [{ tokenIn: from, tokenOut: to, amountIn: amount, tickSpacing, sqrtPriceLimitX96: 0n }],
  });
  const aeroOut = (r: { status: string; result?: unknown } | undefined) =>
    r?.status === "success" ? ((r.result as readonly bigint[]).at(-1) ?? 0n) : 0n;
  /** Best Aerodrome pool from [volatile, ...each tick spacing] results. */
  const bestAero = (
    volatile: { status: string; result?: unknown } | undefined,
    clResults: ReadonlyArray<{ status: string; result?: unknown } | undefined>
  ): { venue: SpreadVenue; tickSpacing?: number; out: bigint } | null => {
    let best: { venue: SpreadVenue; tickSpacing?: number; out: bigint } | null = null;
    const v = aeroOut(volatile);
    if (v > 0n) best = { venue: "AERODROME", out: v };
    clResults.forEach((r, i) => {
      const out = quotedAmount(r);
      const tickSpacing = spacings[i];
      if (out !== undefined && tickSpacing !== undefined && (!best || out > best.out))
        best = { venue: "AERODROME_CL", tickSpacing, out };
    });
    return best;
  };
  const bestTier = (rs: ReadonlyArray<{ status: string; result?: unknown } | undefined>) =>
    rs.reduce<{ fee: number; out: bigint } | null>((best, r, i) => {
      const out = quotedAmount(r);
      const fee = ALL_TIERS[i];
      return out !== undefined && fee !== undefined && (!best || out > best.out)
        ? { fee, out }
        : best;
    }, null);

  try {
    // Leg 1 on each venue.
    const tiers = ALL_TIERS.length;
    const first = await client.multicall({
      allowFailure: true,
      contracts: [
        ...ALL_TIERS.map((fee) => uni(weth, usdc, amountWeth, fee)),
        aero(weth, usdc, amountWeth),
        ...spacings.map((ts) => clQuote(weth, usdc, amountWeth, ts)),
      ],
    });
    const uniSell = bestTier(first.slice(0, tiers));
    const aeroSell = bestAero(first[tiers], first.slice(tiers + 1));
    if (!uniSell && !aeroSell) return null;

    // Leg 2 on the other venue, sized by leg 1.
    const uniLeg2In = uniSell ? spreadLeg2Input(uniSell.out) : 0n;
    const aeroBuyCalls = uniSell
      ? [aero(usdc, weth, uniLeg2In), ...spacings.map((ts) => clQuote(usdc, weth, uniLeg2In, ts))]
      : [];
    const second = await client.multicall({
      allowFailure: true,
      contracts: [
        ...aeroBuyCalls,
        ...(aeroSell
          ? ALL_TIERS.map((fee) => uni(usdc, weth, spreadLeg2Input(aeroSell.out), fee))
          : []),
      ],
    });
    const aeroBuy = uniSell ? bestAero(second[0], second.slice(1, aeroBuyCalls.length)) : null;
    const uniBuy = aeroSell ? bestTier(second.slice(aeroBuyCalls.length)) : null;

    const tickSpacingOf = (pick: { tickSpacing?: number }) =>
      pick.tickSpacing === undefined ? {} : { aerodromeTickSpacing: pick.tickSpacing };
    const candidates: AtomicSpreadQuote[] = [];
    if (uniSell && aeroBuy) {
      candidates.push({
        sellVenue: "UNISWAP",
        buyVenue: aeroBuy.venue,
        uniswapFee: uniSell.fee,
        ...tickSpacingOf(aeroBuy),
        usdcMid: uniSell.out,
        wethOut: aeroBuy.out,
      });
    }
    if (aeroSell && uniBuy) {
      candidates.push({
        sellVenue: aeroSell.venue,
        buyVenue: "UNISWAP",
        uniswapFee: uniBuy.fee,
        ...tickSpacingOf(aeroSell),
        usdcMid: aeroSell.out,
        wethOut: uniBuy.out,
      });
    }
    return candidates.reduce<AtomicSpreadQuote | null>(
      (best, c) => (!best || c.wethOut > best.wethOut ? c : best),
      null
    );
  } catch {
    return null;
  }
}

export async function liveAtomicSpread(
  client: Pick<PublicClient, "multicall" | "readContract">,
  venues: BotQuoteVenues,
  aavePool: Address,
  principal: bigint
): Promise<AtomicSpreadLoan | null> {
  if (principal <= 0n) return null;
  const [route, premiumBps] = await Promise.all([
    quoteAtomicSpread(client, venues, principal),
    readAavePremiumBps(client, aavePool),
  ]);
  return route && { ...route, principal, premium: flashPremium(principal, premiumBps) };
}

/** A Uniswap V3 exactInput step paying `recipient`, reverting below `minimumOut`. */
export function v3ExactInputStep(
  router: Address,
  tokens: readonly Address[],
  fees: readonly number[],
  amountIn: bigint,
  minimumOut: bigint,
  recipient: Address
): SwapStep {
  const tokenIn = tokens[0];
  if (!tokenIn || amountIn <= 0n) throw new Error("Invalid V3 step");
  return {
    target: router,
    tokenIn,
    amountIn,
    callData: encodeFunctionData({
      abi: UNISWAP_V3_SWAP_ROUTER_02_ABI,
      functionName: "exactInput",
      args: [
        { path: encodeV3Path(tokens, fees), recipient, amountIn, amountOutMinimum: minimumOut },
      ],
    }),
  };
}

/** An Aerodrome volatile (or, with `stable`, stable) single-hop step paying `recipient`, reverting below `minimumOut`. */
export function aerodromeStep(
  venues: Pick<BotQuoteVenues, "aerodromeRouter" | "aerodromeFactory">,
  from: Address,
  to: Address,
  amountIn: bigint,
  minimumOut: bigint,
  recipient: Address,
  deadline: bigint,
  stable = false
): SwapStep {
  if (amountIn <= 0n) throw new Error("Invalid Aerodrome step");
  return {
    target: venues.aerodromeRouter,
    tokenIn: from,
    amountIn,
    callData: encodeFunctionData({
      abi: AERODROME_ROUTER_ABI,
      functionName: "swapExactTokensForTokens",
      args: [
        amountIn,
        minimumOut,
        [{ from, to, stable, factory: venues.aerodromeFactory }],
        recipient,
        deadline,
      ],
    }),
  };
}

/** An Aerodrome Slipstream single-pool step paying `recipient`, reverting below `minimumOut`. */
export function aerodromeClStep(
  router: Address,
  from: Address,
  to: Address,
  tickSpacing: number,
  amountIn: bigint,
  minimumOut: bigint,
  recipient: Address,
  deadline: bigint
): SwapStep {
  if (amountIn <= 0n || !Number.isInteger(tickSpacing) || tickSpacing <= 0)
    throw new Error("Invalid Aerodrome CL step");
  return {
    target: router,
    tokenIn: from,
    amountIn,
    callData: encodeFunctionData({
      abi: AERODROME_CL_SWAP_ROUTER_ABI,
      functionName: "exactInputSingle",
      args: [
        {
          tokenIn: from,
          tokenOut: to,
          tickSpacing,
          recipient,
          deadline,
          amountIn,
          amountOutMinimum: minimumOut,
          sqrtPriceLimitX96: 0n,
        },
      ],
    }),
  };
}

// Leg 2 spends slightly less than leg 1 was quoted to return, so a tiny adverse move between quote
// and inclusion does not revert the whole route. The unspent USDC stays in the router (admin can
// rescueTokens); leg 1's minimum guarantees leg 2 always has its input.
export const SPREAD_LEG2_BUFFER_BPS = 5n;
export const spreadLeg2Input = (usdcMid: bigint) =>
  (usdcMid * (10_000n - SPREAD_LEG2_BUFFER_BPS)) / 10_000n;

/** The two steps of an atomic spread, with the router (`self`) receiving every leg. */
export function atomicSpreadSteps(
  venues: BotQuoteVenues,
  quote: AtomicSpreadQuote,
  amountWeth: bigint,
  minimumWethOut: bigint,
  self: Address,
  deadline: bigint
): SwapStep[] {
  const { weth, usdc } = venues;
  const leg2In = spreadLeg2Input(quote.usdcMid);
  const clLeg = (from: Address, to: Address, amountIn: bigint, minimumOut: bigint): SwapStep => {
    if (!venues.aerodromeCl || quote.aerodromeTickSpacing === undefined)
      throw new Error("Aerodrome CL leg needs the CL router and the quoted tick spacing");
    return aerodromeClStep(
      venues.aerodromeCl.router,
      from,
      to,
      quote.aerodromeTickSpacing,
      amountIn,
      minimumOut,
      self,
      deadline
    );
  };
  const leg =
    (venue: SpreadVenue) =>
    (from: Address, to: Address, amountIn: bigint, minimumOut: bigint): SwapStep =>
      venue === "UNISWAP"
        ? v3ExactInputStep(
            venues.uniswapV3Router,
            [from, to],
            [quote.uniswapFee],
            amountIn,
            minimumOut,
            self
          )
        : venue === "AERODROME_CL"
          ? clLeg(from, to, amountIn, minimumOut)
          : aerodromeStep(venues, from, to, amountIn, minimumOut, self, deadline);
  return [
    leg(quote.sellVenue)(weth, usdc, amountWeth, leg2In),
    leg(quote.buyVenue)(usdc, weth, leg2In, minimumWethOut),
  ];
}
