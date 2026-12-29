// src/lib/amm/flash-search.ts
// Opportunity search for the Flash Loans tab. An Aave flash loan borrows asset A (USDC or WETH)
// and must repay principal + premium in A, so every candidate route is a cycle that starts and
// ends in A. The search covers two-hop round trips (A -> X -> A, buying on one pool and selling on
// another) and three-hop cycles in both directions (A -> B -> M -> A and A -> M -> B -> A, where B
// is the other of USDC/WETH), for every configured middle asset, at the borrow
// sizes the caller asks for. Where the chain names connectors (cbBTC on Base), B may be one of
// those too. Every hop may use any pool the router can trade on the chain searched:
// Uniswap V3 fee tiers and Aero CL pools, plus on Base legacy Aerodrome Slipstream, volatile and
// stable pools. Each route's
// edge is its quoted output minus principal and Aave's premium at that size; gas is charged by
// the dispatch fee check.
import { type Address, type PublicClient } from "viem";

import { type BotQuoteVenues, type TriangularCandidate } from "./bot-market-snapshot";
import { flashPremium } from "./flash-routes";
import { type RpcCoverage } from "./triangular-search";
import { type CycleHop, type CycleSeed, type CycleVenues, quoteVenueCycles } from "./venue-cycles";

/** One chain's flash-search venues: its cycle venues, its USDC and WETH, and its middle assets. */
export type FlashVenues = CycleVenues &
  Pick<BotQuoteVenues, "weth" | "usdc" | "candidates"> & {
    /** Assets besides USDC and WETH that three-hop cycles may pass through on the way to a middle asset. */
    readonly connectors?: readonly Address[] | undefined;
  };

export type FlashAsset = "USDC" | "WETH";
export type FlashDirection =
  | "ROUND_TRIP"
  | "ASSET_BASE_MID_ASSET"
  | "ASSET_MID_BASE_ASSET"
  | "ASSET_CONNECTOR_MID_ASSET"
  | "ASSET_MID_CONNECTOR_ASSET";

export interface FlashSearchRow {
  /** The middle asset; for a round trip through the other base asset, that asset. */
  readonly candidate: TriangularCandidate;
  readonly direction: FlashDirection;
  readonly principal: bigint;
  readonly tokens: readonly Address[];
  readonly hops: readonly CycleHop[];
  readonly amountOut: bigint;
  readonly premium: bigint;
  readonly owed: bigint;
  /** Output minus principal and premium, in the borrowed asset's units. */
  readonly edge: bigint;
}

export interface FlashSearch {
  readonly asset: FlashAsset;
  readonly requestedPrincipal: bigint;
  readonly sizes: readonly bigint[];
  readonly premiumBps: number;
  readonly candidates: number;
  /** Token pairs whose pools were discovered across all venues. */
  readonly pairs: number;
  readonly routesScreened: number;
  readonly fullPathsVerified: number;
  readonly quoteCalls: number;
  readonly rpcRetries: number;
  readonly rpcUnavailable: number;
  /** Best edge first. */
  readonly rows: readonly FlashSearchRow[];
}

const sameAddress = (a: Address, b: Address) => a.toLowerCase() === b.toLowerCase();

export function flashSearchSizes(principal: bigint): bigint[] {
  return [
    ...new Set([principal, principal / 2n, principal / 4n, principal / 8n].filter((x) => x > 0n)),
  ];
}

export interface FlashSearchOptions {
  /** Exact borrow sizes to quote instead of the requested principal and 1/2, 1/4 and 1/8 of it. */
  readonly sizes?: readonly bigint[];
  /** Skip two-hop round trips and quote only three-hop cycles. */
  readonly trianglesOnly?: boolean;
}

/** Requires a block-pinned client so every hop and premium belongs to one state. */
export async function searchFlashCycles(
  client: Pick<PublicClient, "multicall">,
  venues: FlashVenues,
  asset: FlashAsset,
  requestedPrincipal: bigint,
  premiumBps: number,
  options: FlashSearchOptions = {}
): Promise<FlashSearch> {
  if (requestedPrincipal <= 0n) throw new Error("A positive borrow amount is required.");
  if (!Number.isInteger(premiumBps) || premiumBps < 0 || premiumBps > 10_000)
    throw new Error("Invalid flash-loan premium.");
  const start: Address = asset === "USDC" ? venues.usdc : venues.weth;
  const other: Address = asset === "USDC" ? venues.weth : venues.usdc;
  const seen = new Set<string>();
  const candidates = venues.candidates.filter((c) => {
    const key = c.address.toLowerCase();
    if (key === venues.weth.toLowerCase() || key === venues.usdc.toLowerCase() || seen.has(key))
      return false;
    seen.add(key);
    return true;
  });
  const otherAsset: TriangularCandidate =
    asset === "USDC"
      ? { symbol: "WETH", address: venues.weth, decimals: 18 }
      : { symbol: "USDC", address: venues.usdc, decimals: 6 };
  interface Tag {
    candidate: TriangularCandidate;
    direction: FlashDirection;
  }
  const sizes = options.sizes ?? flashSearchSizes(requestedPrincipal);
  const roundTrips = options.trianglesOnly ? [] : [otherAsset, ...candidates];
  const seeds: Array<CycleSeed<Tag>> = sizes.flatMap((principal) => [
    ...roundTrips.map((candidate) => ({
      tag: { candidate, direction: "ROUND_TRIP" as const },
      principal,
      tokens: [start, candidate.address, start],
    })),
    ...candidates.flatMap((candidate) => [
      {
        tag: { candidate, direction: "ASSET_BASE_MID_ASSET" as const },
        principal,
        tokens: [start, other, candidate.address, start],
      },
      {
        tag: { candidate, direction: "ASSET_MID_BASE_ASSET" as const },
        principal,
        tokens: [start, candidate.address, other, start],
      },
      ...(venues.connectors ?? [])
        .filter((via) => ![candidate.address, start, other].some((a) => sameAddress(a, via)))
        .flatMap((via) => [
          {
            tag: { candidate, direction: "ASSET_CONNECTOR_MID_ASSET" as const },
            principal,
            tokens: [start, via, candidate.address, start],
          },
          {
            tag: { candidate, direction: "ASSET_MID_CONNECTOR_ASSET" as const },
            principal,
            tokens: [start, candidate.address, via, start],
          },
        ]),
    ]),
  ]);
  const rpc: RpcCoverage = { retries: 0, unavailable: 0 };
  const { cycles, quoteCalls, poolsByPair } = await quoteVenueCycles(client, venues, seeds, rpc);
  const rows: FlashSearchRow[] = cycles
    .map((c) => {
      const premium = flashPremium(c.principal, premiumBps);
      const owed = c.principal + premium;
      return {
        candidate: c.tag.candidate,
        direction: c.tag.direction,
        principal: c.principal,
        tokens: c.tokens,
        hops: c.hops,
        amountOut: c.amountOut,
        premium,
        owed,
        edge: c.amountOut - owed,
      };
    })
    .sort((a, b) => (a.edge === b.edge ? 0 : a.edge > b.edge ? -1 : 1));
  return {
    asset,
    requestedPrincipal,
    sizes,
    premiumBps,
    candidates: candidates.length,
    pairs: poolsByPair,
    routesScreened: seeds.length,
    fullPathsVerified: rows.length,
    quoteCalls: quoteCalls + rpc.retries,
    rpcRetries: rpc.retries,
    rpcUnavailable: rpc.unavailable,
    rows,
  };
}
