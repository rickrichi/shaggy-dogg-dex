// src/lib/amm/flash-preview.ts
// The flash-loan search shared by the Flash Loans panel, "Dispatch Live Aave Flash Loan" and the
// Auto-Pilot: the best cycle any loan up to the entered maximum can fund, and what it returns
// against principal + Aave's live premium. Routes come from searchFlashCycles: two-hop round trips
// and three-hop cycles through every middle asset, on every pool of the chain searched.
// Gas and the min-profit target are checked by Dispatch at send time and are not part of this
// preview. Pass a block-pinned client.
import { type BotQuoteVenues, type TriangularCandidate } from "./bot-market-snapshot";
import { readAaveAvailable, readAavePremiumBps } from "./flash-routes";
import {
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
      /** The selected borrow size: the most profitable one up to the entered maximum. */
      principal: bigint;
      premium: bigint;
      owed: bigint;
      /** amountOut - owed; negative when the cycle loses money before gas. */
      edge: bigint;
      search: FlashSearch;
    }
  | { kind: "held"; reason: string; search?: FlashSearch };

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

/** Smallest loan searched, about $100: a trade that pays only below this cannot matter. */
export const SMALLEST_LOAN = { USDC: 100_000_000n, WETH: 50_000_000_000_000_000n } as const;

/** Borrow sizes from the maximum down to the smallest loan, each a quarter of the one before. */
export function flashBorrowSizes(maximum: bigint, smallest: bigint): bigint[] {
  const sizes = [maximum];
  for (let size = maximum / 4n; size > 0n && size >= smallest; size /= 4n) sizes.push(size);
  return sizes;
}

const byEdge = (a: FlashSearchRow, b: FlashSearchRow) =>
  a.edge === b.edge ? 0 : a.edge > b.edge ? -1 : 1;

/** Both searches as one, so the panel reports everything that was quoted. */
function combine(a: FlashSearch, b: FlashSearch): FlashSearch {
  return {
    ...a,
    sizes: [...new Set([...a.sizes, ...b.sizes])].sort((x, y) => (x > y ? -1 : 1)),
    routesScreened: a.routesScreened + b.routesScreened,
    fullPathsVerified: a.fullPathsVerified + b.fullPathsVerified,
    quoteCalls: a.quoteCalls + b.quoteCalls,
    rpcRetries: a.rpcRetries + b.rpcRetries,
    rpcUnavailable: a.rpcUnavailable + b.rpcUnavailable,
    rows: [...a.rows, ...b.rows].sort(byEdge),
  };
}

/**
 * The best cycle funded by an Aave flash loan of up to `maximum` of `asset`, net of Aave's premium.
 * Price impact only grows with size, so a pool path that pays at some size pays at every smaller
 * one: quoting every route at the smallest size finds each route that can pay above it, and only
 * those are quoted at larger sizes. The borrow is then moved to where the profit peaks. When nothing
 * pays, the result is the least-losing route at the smallest size. Pass a block-pinned client.
 */
export async function liveSizedFlash(
  client: Pick<PublicClient, "multicall" | "readContract">,
  venues: FlashVenues,
  aavePool: Address,
  asset: string,
  maximum: bigint,
  trianglesOnly = false
): Promise<FlashPreview> {
  if (asset !== "USDC" && asset !== "WETH") {
    return { kind: "held", reason: "Flash routes borrow USDC or WETH only." };
  }
  if (maximum <= 0n) return { kind: "held", reason: "Enter a maximum to borrow." };
  const [premiumBps, available] = await Promise.all([
    readAavePremiumBps(client, aavePool),
    readAaveAvailable(client, aavePool, asset === "WETH" ? venues.weth : venues.usdc),
  ]);
  const cap = available < maximum ? available : maximum;
  if (cap <= 0n) return { kind: "held", reason: `There is no ${asset} to borrow right now.` };
  const quote = (candidates: FlashVenues["candidates"], sizes: readonly bigint[]) =>
    searchFlashCycles(client, { ...venues, candidates }, asset, cap, premiumBps, {
      sizes,
      trianglesOnly,
    });
  const sizes = flashBorrowSizes(cap, SMALLEST_LOAN[asset]);
  let search = await quote(venues.candidates, sizes.slice(-1));
  if (!search.rows[0]) {
    return {
      kind: "held",
      reason:
        search.rpcUnavailable > 0
          ? `RPC errors left ${search.rpcUnavailable} quotes unavailable; no complete route verified.`
          : "No complete cycle quotes on any Uniswap V3, Aero or Aerodrome pool right now.",
      search,
    };
  }
  const paying = search.rows.filter((row) => row.edge > 0n).map((row) => row.candidate);
  if (paying.length && sizes.length > 1) {
    search = combine(search, await quote(paying, sizes.slice(0, -1)));
  }
  // The grid steps by 4x: first try 2x and 1/2 of the best size, then 3/2 and 3/4.
  for (const [up, down] of [
    [8n, 2n],
    [6n, 3n],
  ] as const) {
    const best: FlashSearchRow = search.rows[0]!;
    if (best.edge <= 0n) break;
    const larger = (best.principal * up) / 4n;
    const around = [larger < cap ? larger : cap, (best.principal * down) / 4n];
    search = combine(search, await quote([best.candidate], around));
  }
  return routeFrom(search.rows[0]!, premiumBps, search);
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
