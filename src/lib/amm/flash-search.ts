// src/lib/amm/flash-search.ts
// Opportunity search for the Flash Loans tab. An Aave flash loan borrows asset A (USDC or WETH)
// and must repay principal + premium in A, so every candidate route is a three-hop Uniswap V3
// cycle that starts and ends in A. The search covers every configured middle asset M, both
// cycle directions (A -> B -> M -> A and A -> M -> B -> A, where B is the other of USDC/WETH),
// and the requested principal plus 1/2, 1/4 and 1/8 of it. Each route's edge is the full-path
// output minus principal and Aave's premium at that size. Gas is identical in shape across these
// routes and is charged by the dispatch fee check, so the ranking by edge is unaffected by it.
import { type Address, type PublicClient } from "viem";

import { type BotQuoteVenues, type TriangularCandidate, type V3Path } from "./bot-market-snapshot";
import { flashPremium } from "./flash-routes";
import { type CycleSeed, quoteThreeHopCycles, type RpcCoverage } from "./triangular-search";

export type FlashAsset = "USDC" | "WETH";
export type FlashDirection = "ASSET_BASE_MID_ASSET" | "ASSET_MID_BASE_ASSET";

export interface FlashSearchRow {
  readonly candidate: TriangularCandidate;
  readonly direction: FlashDirection;
  readonly principal: bigint;
  readonly path: V3Path;
  readonly amounts: readonly [bigint, bigint, bigint, bigint];
  readonly premium: bigint;
  readonly owed: bigint;
  /** Full-path output minus principal and premium, in the borrowed asset's units. */
  readonly edge: bigint;
}

export interface FlashSearch {
  readonly asset: FlashAsset;
  readonly requestedPrincipal: bigint;
  readonly sizes: readonly bigint[];
  readonly premiumBps: number;
  readonly candidates: number;
  readonly routesScreened: number;
  readonly fullPathsVerified: number;
  readonly quoteCalls: number;
  readonly rpcRetries: number;
  readonly rpcUnavailable: number;
  /** Best edge first. */
  readonly rows: readonly FlashSearchRow[];
}

export function flashSearchSizes(principal: bigint): bigint[] {
  return [
    ...new Set([principal, principal / 2n, principal / 4n, principal / 8n].filter((x) => x > 0n)),
  ];
}

/** Requires a block-pinned client so every hop and premium belongs to one state. */
export async function searchFlashCycles(
  client: Pick<PublicClient, "multicall">,
  venues: BotQuoteVenues,
  asset: FlashAsset,
  requestedPrincipal: bigint,
  premiumBps: number
): Promise<FlashSearch> {
  if (requestedPrincipal <= 0n) throw new Error("A positive borrow amount is required.");
  if (!Number.isInteger(premiumBps) || premiumBps < 0 || premiumBps > 10_000)
    throw new Error("Invalid Aave premium.");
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
  const sizes = flashSearchSizes(requestedPrincipal);
  const seeds: Array<CycleSeed<{ candidate: TriangularCandidate; direction: FlashDirection }>> =
    sizes.flatMap((principal) =>
      candidates.flatMap((candidate) => [
        {
          tag: { candidate, direction: "ASSET_BASE_MID_ASSET" as const },
          principal,
          tokens: [start, other, candidate.address, start] as V3Path["tokens"],
        },
        {
          tag: { candidate, direction: "ASSET_MID_BASE_ASSET" as const },
          principal,
          tokens: [start, candidate.address, other, start] as V3Path["tokens"],
        },
      ])
    );
  const rpc: RpcCoverage = { retries: 0, unavailable: 0 };
  const { cycles, quoteCalls } = await quoteThreeHopCycles(
    client,
    venues.uniswapV3Quoter,
    seeds,
    rpc
  );
  const rows: FlashSearchRow[] = cycles
    .map((c) => {
      const premium = flashPremium(c.principal, premiumBps);
      const owed = c.principal + premium;
      return {
        candidate: c.tag.candidate,
        direction: c.tag.direction,
        principal: c.principal,
        path: c.path,
        amounts: c.amounts,
        premium,
        owed,
        edge: c.amounts[3] - owed,
      };
    })
    .sort((a, b) => (a.edge === b.edge ? 0 : a.edge > b.edge ? -1 : 1));
  return {
    asset,
    requestedPrincipal,
    sizes,
    premiumBps,
    candidates: candidates.length,
    routesScreened: seeds.length,
    fullPathsVerified: rows.length,
    quoteCalls: quoteCalls + rpc.retries,
    rpcRetries: rpc.retries,
    rpcUnavailable: rpc.unavailable,
    rows,
  };
}
