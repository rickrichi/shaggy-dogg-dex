// Observer adapter for the user's engine. No routing, signing, bidding or control decisions.
import { createScannerTelemetry } from './arb-scanner-telemetry.mjs';

export function createEngineTelemetry({mode, router, config}, dependencies) {
  const noop = () => {};
  const disabled = {enabled: false, world: noop, scan: noop, opportunity: noop, sent: noop,
    receipt: noop, unresolved: noop, error: noop, stop: noop, flush: async () => false};
  try {
    // Engine USD values are approximate Number calculations, represented here in millionths of USD.
    // Original raw token loan units are retained separately, including WETH-funded routes.
    const micro = value => {
      if (!Number.isFinite(value)) throw Error('Invalid observer amount');
      return BigInt(Math.round(value * 1_000_000)).toString();
    };
    const observer = createScannerTelemetry({mode, router, source: 'arb-engine.mjs', limits: {
      minProfitUsdc: micro(config.minProfitUsd), maxGasSpendUsdc: micro(config.maxLossUsd),
      intervalMs: Math.max(1, Math.round(config.pollMs)), sizesUsdc: [micro(config.maxTradeUsd)],
      kind: 'netLoss', maxBidUsdc: micro(config.maxBidUsd), initialBidShareBps: Math.round(config.bidShare * 10000),
    }}, dependencies);
    if (!observer.enabled) return disabled;
    const safe = fn => (...args) => { try { return fn(...args); } catch { return undefined; } };
    let scans = 0;
    let world = {pools: 0, loops: 0};
    const activity = (stats, share) => observer.engine({...world, priceUpdates: stats.updates,
      currentBidShareBps: Math.round(share * 10000)});
    const normalize = (t, block) => ({block, dashboardRoute: {
      pair: [t.loop.start.name, ...t.loop.legs.map(leg => leg.to.name)].join(' → '),
      buyVenue: t.loop.legs[0].pool.label, sellVenue: t.loop.legs.at(-1).pool.label,
      borrowUsdc: micro(t.x * t.loop.start.usd), grossUsdc: micro(t.gross),
      estimatedGasUsdc: micro(t.base + t.bid), estimatedNetUsdc: micro(t.net),
      path: [t.loop.start.name, ...t.loop.legs.map(leg => leg.to.name)],
      venues: t.loop.legs.map(leg => leg.pool.label),
      loanAsset: t.loop.start.name, loanAmount: BigInt(t.x).toString(), loanDecimals: t.loop.start.decimals,
      estimatedBidUsdc: micro(t.bid),
      estimatedSlackUsdc: micro(Math.max(0, t.gross - t.kept)),
    }});
    return {
      enabled: true, flush: observer.flush,
      world: safe((tokens, pools, loops, stats, share) => {
        world = {pools: pools.length, loops: loops.length};
        observer.markets(Object.fromEntries(tokens.slice(0,100).map(token => [token.name,
          [...new Set(pools.filter(p => p.t0 === token || p.t1 === token).map(p => p.venue.name))]])));
        activity(stats, share);
      }),
      scan: safe((t, block, stats, share) => {
        observer.scan(t ? normalize(t, block) : null, null, ++scans, block); activity(stats, share);
      }),
      opportunity: observer.opportunity,
      sent: safe((hash, t) => observer.sent(hash, normalize(t), null)),
      receipt: safe(({hash, receipt, cost, earned, spent, profit, readRawReceipt}) => observer.receipt({
        hash, receipt, cost: micro(cost), earned: micro(earned), burned: micro(spent),
        profit: profit == null ? null : micro(profit), readRawReceipt,
      })),
      unresolved: observer.unresolved, error: observer.error, stop: observer.stop,
    };
  } catch { return disabled; }
}
