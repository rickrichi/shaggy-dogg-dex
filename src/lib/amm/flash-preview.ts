// src/lib/amm/flash-preview.ts
// The live economics for the Flash Loans page: exactly the route "Dispatch Live Aave Flash Loan"
// would take and what it returns against principal + Aave's live premium. The route comes from
// searchFlashCycles: two-hop round trips and three-hop cycles through every middle asset, on every
// Uniswap V3, Aero and Aerodrome pool of the chain searched, at four borrow sizes up to the entered
// amount, ranked by edge.
// Gas and the min-profit target are checked by Dispatch at send time and are not part of this
// preview. Pass a block-pinned client.
import { type BotQuoteVenues, type TriangularCandidate } from "./bot-market-snapshot";
import { readAavePremiumBps } from "./flash-routes";
import {
  type FlashDirection,
  type FlashSearch,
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
