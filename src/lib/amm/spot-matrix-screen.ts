import type { Opportunity, Snapshot } from "@/types/crypto-arb";

export const MATRIX_FEED_MAX_AGE_MS = 5000;
export const MATRIX_BOOK_MAX_AGE_MS = 3000;
interface PairThreshold {
  symbol: string;
  quoteAsset: string;
  minNetEdgePct: string;
  baseAsset: string;
}
export interface MatrixCandidate {
  pair: PairThreshold;
  opp: Opportunity;
}

/** Qualify only executable-depth, fresh USD estimates against both configured profit floors. */
export function screenSpotMatrix(
  snapshot: Snapshot | null | undefined,
  pairs: readonly PairThreshold[],
  minProfitUsd: number,
  now = Date.now()
) {
  const empty = {
    total: snapshot?.opportunities?.length ?? 0,
    eligible: 0,
    best: null as MatrixCandidate | null,
    qualified: null as MatrixCandidate | null,
  };
  if (!snapshot) return { ...empty, status: "waiting" as const };
  const age = now - snapshot.ts;
  if (!Number.isFinite(age) || age < -1000 || age > MATRIX_FEED_MAX_AGE_MS)
    return { ...empty, status: "stale" as const };
  if (!Number.isFinite(snapshot.notional) || snapshot.notional <= 0)
    return { ...empty, status: "stale" as const };
  const thresholds = new Map(pairs.filter((p) => p.quoteAsset === "USD").map((p) => [p.symbol, p]));
  const candidates: MatrixCandidate[] = [];
  for (const opp of snapshot.opportunities) {
    if (!opp || typeof opp !== "object") continue;
    const pair = thresholds.get(opp.symbol);
    if (
      !pair ||
      opp.fullyFilled !== true ||
      typeof opp.buyExchange !== "string" ||
      !opp.buyExchange ||
      typeof opp.sellExchange !== "string" ||
      !opp.sellExchange ||
      opp.buyExchange === opp.sellExchange
    )
      continue;
    if (
      ![
        opp.netBps,
        opp.netPnlQuote,
        opp.notionalQuote,
        opp.maxAgeMs,
        opp.buyVwap,
        opp.sellVwap,
        opp.qtyBase,
      ].every(Number.isFinite) ||
      opp.notionalQuote < snapshot.notional * (1 - 1e-6) ||
      opp.buyVwap <= 0 ||
      opp.sellVwap <= 0 ||
      opp.qtyBase <= 0 ||
      opp.maxAgeMs < 0 ||
      opp.maxAgeMs + Math.max(0, age) > MATRIX_BOOK_MAX_AGE_MS
    )
      continue;
    candidates.push({ pair, opp });
  }
  candidates.sort((a, b) => b.opp.netPnlQuote - a.opp.netPnlQuote);
  const qualified =
    Number.isFinite(minProfitUsd) && minProfitUsd >= 0
      ? (candidates.find(({ pair, opp }) => {
          const hurdle = parseFloat(pair.minNetEdgePct) * 100;
          return (
            Number.isFinite(hurdle) &&
            hurdle >= 0 &&
            opp.netBps >= hurdle &&
            opp.netPnlQuote > 0 &&
            opp.netPnlQuote >= minProfitUsd
          );
        }) ?? null)
      : null;
  const best = [...candidates].sort((a, b) => b.opp.netBps - a.opp.netBps)[0] ?? null;
  return {
    total: snapshot.opportunities.length,
    eligible: candidates.length,
    best,
    qualified,
    status: "fresh" as const,
  };
}
