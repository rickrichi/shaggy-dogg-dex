// src/lib/amm/spread-sizing.ts
// Sizes the Cross-DEX spread for the Auto-Pilot: the most profitable WETH flash loan up to a maximum.
import { type BotQuoteVenues } from "./bot-market-snapshot";
import { flashBorrowSizes, SMALLEST_LOAN } from "./flash-preview";
import {
  type AtomicSpreadLoan,
  flashPremium,
  quoteAtomicSpread,
  readAaveAvailable,
  readAavePremiumBps,
} from "./flash-routes";

import type { Address, PublicClient } from "viem";

/** WETH left after repaying Aave, before gas; negative when the spread loses money. */
export const spreadEdge = (loan: AtomicSpreadLoan) => loan.wethOut - loan.principal - loan.premium;

/**
 * The best atomic spread funded by an Aave loan of up to `maximum` WETH. Price impact only grows with
 * size, so a spread that pays at some size also pays at every smaller one: the smallest loan is
 * quoted first, and larger ones only when it pays. The loan then moves to where the profit peaks.
 * When nothing pays, the result is the smallest loan's quote. Pass a block-pinned client.
 */
export async function liveSizedSpread(
  client: Pick<PublicClient, "multicall" | "readContract">,
  venues: BotQuoteVenues,
  aavePool: Address,
  maximum: bigint
): Promise<AtomicSpreadLoan | null> {
  if (maximum <= 0n) return null;
  const [premiumBps, available] = await Promise.all([
    readAavePremiumBps(client, aavePool),
    readAaveAvailable(client, aavePool, venues.weth),
  ]);
  const cap = available < maximum ? available : maximum;
  if (cap <= 0n) return null;
  const quote = async (principal: bigint): Promise<AtomicSpreadLoan | null> => {
    const route = await quoteAtomicSpread(client, venues, principal);
    return route && { ...route, principal, premium: flashPremium(principal, premiumBps) };
  };
  const better = (best: AtomicSpreadLoan, others: ReadonlyArray<AtomicSpreadLoan | null>) =>
    others.reduce<AtomicSpreadLoan>(
      (top, loan) => (loan && spreadEdge(loan) > spreadEdge(top) ? loan : top),
      best
    );
  const sizes = flashBorrowSizes(cap, SMALLEST_LOAN.WETH);
  const smallest = await quote(sizes.at(-1)!);
  if (!smallest || spreadEdge(smallest) <= 0n) return smallest;
  let best = better(smallest, await Promise.all(sizes.slice(0, -1).map(quote)));
  // The sizes step by 4x: first try 2x and 1/2 of the best one, then 3/2 and 3/4.
  for (const [up, down] of [
    [8n, 2n],
    [6n, 3n],
  ] as const) {
    const larger = (best.principal * up) / 4n;
    const around = [larger < cap ? larger : cap, (best.principal * down) / 4n];
    best = better(best, await Promise.all(around.map(quote)));
  }
  return best;
}
