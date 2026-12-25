// src/lib/amm/flash-preview.ts
// The live economics for the Flash Loans page: exactly the route "Dispatch Live Aave Flash Loan"
// would take and what it returns against principal + Aave's live premium. The route comes from
// searchFlashCycles: two-hop round trips and three-hop cycles through every middle asset, on every
// Uniswap V3, Aero and Aerodrome pool of the chain searched, at four borrow sizes up to the entered
// amount, ranked by edge.
// Gas and the min-profit target are checked by Dispatch at send time and are not part of this
// preview. Pass a block-pinned client.
import { type BotQuoteVenues, type TriangularCandidate } from "./bot-market-snapshot";
import { readAaveAvailable, readAavePremiumBps } from "./flash-routes";
import {
  type FlashAsset,
  type FlashDirection,
  type FlashSearch,
  type FlashSearchRow,
  type FlashVenues,
  searchFlashCycles,
} from "./flash-search";
import { type CycleHop } from "./venue-cycles";

import type { Address, PublicClient } from "viem";

export type FlashPreview =
  | {
      kind: "route";
      mid: TriangularCandidate;
      direction: FlashDirection;
      cycle: { tokens: readonly Address[]; hops: readonly CycleHop[]; amountOut: bigint };
      premiumBps: number;
      /** The selected borrow size: the entered amount or a smaller searched size. */
      principal: bigint;
      premium: bigint;
      owed: bigint;
      /** amountOut - owed; negative when the cycle loses money before gas. */
      edge: bigint;
      search: FlashSearch;
    }
  | { kind: "held"; reason: string; search?: FlashSearch };

export async function liveFlashPreview(
  client: Pick<PublicClient, "multicall" | "readContract">,
  venues: FlashVenues,
  aavePool: Address,
  asset: string,
  principal: bigint
): Promise<FlashPreview> {
  if (asset !== "USDC" && asset !== "WETH") {
    return { kind: "held", reason: "Flash routes borrow USDC or WETH only." };
  }
  if (principal <= 0n) return { kind: "held", reason: "Enter a borrow amount." };
  const premiumBps = await readAavePremiumBps(client, aavePool);
  const search = await searchFlashCycles(client, venues, asset, principal, premiumBps);
  const best = search.rows[0];
  if (!best) {
    return {
      kind: "held",
      reason:
        search.rpcUnavailable > 0
          ? `RPC errors left ${search.rpcUnavailable} quotes unavailable; no complete route verified.`
          : "No complete cycle quotes on any Uniswap V3, Aero or Aerodrome pool right now.",
      search,
    };
  }
  return routeFrom(best, premiumBps, search);
}

function routeFrom(best: FlashSearchRow, premiumBps: number, search: FlashSearch): FlashPreview {
  return {
    kind: "route",
    mid: best.candidate,
    direction: best.direction,
    cycle: { tokens: best.tokens, hops: best.hops, amountOut: best.amountOut },
    premiumBps,
    principal: best.principal,
    premium: best.premium,
    owed: best.owed,
    edge: best.edge,
    search,
  };
}

/** Borrow sizes from the maximum down to 1/64 of it: price impact makes the best size span decades. */
export function flashBorrowSizes(maximum: bigint): bigint[] {
  return [
    ...new Set([maximum, maximum / 4n, maximum / 16n, maximum / 64n].filter((size) => size > 0n)),
  ];
}
/** The probe is this fraction of the maximum: small enough to find every route that pays at any size above it. */
const PROBE_DIVISOR = 256n;

/**
 * The best cycle funded by an Aave flash loan of up to `maximum` of `asset`, net of Aave's premium,
 * found with far fewer quotes than liveFlashPreview so that the Auto-Pilot can act on it in time. Price impact only grows with size, so a pool path that pays at some size pays
 * at every smaller one: a probe of every route at 1/256 of the maximum finds each route that can
 * pay above it, and only those are quoted at larger sizes. The borrow is then moved to where the
 * profit peaks. When nothing pays, the result is the least-losing probe. Pass a block-pinned client.
 */
export async function liveSizedFlash(
  client: Pick<PublicClient, "multicall" | "readContract">,
  venues: FlashVenues,
  aavePool: Address,
  asset: FlashAsset,
  maximum: bigint,
  trianglesOnly = false
): Promise<FlashPreview> {
  if (maximum <= 0n) return { kind: "held", reason: "Enter a maximum borrow." };
  const [premiumBps, available] = await Promise.all([
    readAavePremiumBps(client, aavePool),
    readAaveAvailable(client, aavePool, asset === "WETH" ? venues.weth : venues.usdc),
  ]);
  const cap = available < maximum ? available : maximum;
  if (cap <= 0n) return { kind: "held", reason: `Aave has no ${asset} to lend right now.` };
  const quote = (searched: FlashVenues, sizes: readonly bigint[]) =>
    searchFlashCycles(client, searched, asset, cap, premiumBps, { sizes, trianglesOnly });
  const probe = cap / PROBE_DIVISOR;
  const search = await quote(venues, [probe > 0n ? probe : cap]);
  let best = search.rows[0];
  if (!best) {
    return {
      kind: "held",
      reason:
        search.rpcUnavailable > 0
          ? `RPC errors left ${search.rpcUnavailable} quotes unavailable; no complete route verified.`
          : "No complete route quotes right now.",
      search,
    };
  }
  const paying = search.rows.filter((row) => row.edge > 0n).map((row) => row.candidate);
  if (paying.length) {
    const sized = await quote({ ...venues, candidates: paying }, flashBorrowSizes(cap));
    const top = sized.rows[0];
    if (top && top.edge > best.edge) best = top;
  }
  // The grid steps by 4x: first try 2x and 1/2 of the best size, then 3/2 and 3/4.
  for (const [up, down] of [
    [8n, 2n],
    [6n, 3n],
  ] as const) {
    if (best.edge <= 0n) break;
    const size: bigint = best.principal;
    const larger: bigint = (size * up) / 4n;
    const around = await quote({ ...venues, candidates: [best.candidate] }, [
      larger < cap ? larger : cap,
      (size * down) / 4n,
    ]);
    const next: FlashSearchRow | undefined = around.rows[0];
    if (next && next.edge > best.edge) best = next;
  }
  return routeFrom(best, premiumBps, search);
}

/** "USDC → cbBTC → WETH → USDC" from a cycle's token addresses. */
export function routeLabel(
  tokens: readonly Address[],
  venues: Pick<BotQuoteVenues, "usdc" | "weth" | "candidates">
): string {
  const name = (a: Address) => {
    const lower = a.toLowerCase();
    if (lower === venues.usdc.toLowerCase()) return "USDC";
    if (lower === venues.weth.toLowerCase()) return "WETH";
    return (
      venues.candidates.find((c) => c.address.toLowerCase() === lower)?.symbol ?? a.slice(0, 8)
    );
  };
  return tokens.map(name).join(" → ");
}
