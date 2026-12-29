// Optional observer only: transport errors never affect the scanner's trading path.
import { randomUUID } from 'node:crypto';

export function createScannerTelemetry({ mode, router, limits, source = 'arb-scanner.mjs' }, {
  env = process.env, fetchImpl = globalThis.fetch, now = () => new Date(), autoStart = true,
} = {}) {
  const noop = () => {};
  const disabled = { enabled: false, markets: noop, scan: noop, opportunity: noop, sent: noop,
    receipt: noop, unresolved: noop, engine: noop, error: noop, stop: noop, flush: async () => false };
  const token = env.ARB_DASHBOARD_TOKEN;
  const endpoint = env.ARB_DASHBOARD_URL;
  if (!endpoint || !token) return disabled;
  try {
    const url = new URL(endpoint);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) ||
        url.username || url.password || url.search || url.hash ||
        url.pathname !== '/api/arb-scanner/ingest' || !/^[A-Za-z0-9_-]{32,256}$/.test(token)) return disabled;
  } catch { return disabled; }

  const initialTime = now().toISOString();
  const data = {
    version: 1, runId: randomUUID(), sequence: 0, startedAt: initialTime, sentAt: initialTime,
    source, mode, router, status: 'starting', lastScanAt: null, lastBlock: null,
    markets: [], counters: { scans: 0, opportunities: 0, sent: 0, confirmed: 0, reverted: 0,
      reportedProfitUsdc: '0', estimatedGasSpentUsdc: '0' },
    limits, bestRoute: null, trades: [],
  };
  let inFlight = false;
  let stopped = false;
  const protect = fn => (...args) => { try { return fn(...args); } catch { return undefined; } };
  const route = (t, gas) => t.dashboardRoute ?? ({pair: `${t.symbol}/USDC`, buyVenue: t.buy.name, sellVenue: t.sell.name,
    borrowUsdc: String(t.size), grossUsdc: String(t.gross), estimatedGasUsdc: String(gas.usdc),
    estimatedNetUsdc: String(t.gross - gas.usdc)});
  async function flush() {
    if (inFlight) return false;
    inFlight = true;
    try {
      data.sequence++;
      data.sentAt = now().toISOString();
      const body = JSON.stringify(data);
      if (Buffer.byteLength(body) > 65_536) return false;
      const response = await fetchImpl(endpoint, {method: 'POST', redirect: 'error',
        headers: {'Content-Type': 'application/json', Authorization: `Bearer ${token}`},
        body, signal: AbortSignal.timeout(8_000)});
      return response.ok;
    } catch { return false; } finally { inFlight = false; }
  }
  const timer = autoStart ? setInterval(() => { if (!stopped) void flush(); }, 5_000) : null;
  timer?.unref();
  return {
    enabled: true, flush,
    markets: protect(markets => { data.markets = Object.entries(markets).map(([symbol, vs]) => ({symbol, venues: vs.length})); }),
    scan: protect((t, gas, scans, block = t?.block) => {
      data.status = 'scanning'; data.lastScanAt = now().toISOString(); data.counters.scans = scans;
      if (block != null) data.lastBlock = String(block);
      if (t) {
        const candidate = route(t, gas);
        if (!data.bestRoute || BigInt(candidate.estimatedNetUsdc) > BigInt(data.bestRoute.estimatedNetUsdc)) data.bestRoute = candidate;
      }
    }),
    opportunity: protect(() => { data.counters.opportunities++; }),
    sent: protect((hash, t, gas) => {
      const r = route(t, gas);
      data.counters.sent++;
      data.trades.unshift({hash, status: 'submitted', submittedAt: now().toISOString(), settledAt: null,
        pair: r.pair, buyVenue: r.buyVenue, sellVenue: r.sellVenue, borrowUsdc: r.borrowUsdc,
        expectedNetUsdc: r.estimatedNetUsdc, profitUsdc: null, executionFeeWei: null, l1FeeWei: null,
        gasCostUsdcEstimate: null, blockNumber: null,
        ...Object.fromEntries(['path', 'venues', 'loanAsset', 'loanAmount', 'loanDecimals', 'estimatedBidUsdc', 'estimatedSlackUsdc']
          .filter(key => r[key] !== undefined).map(key => [key, r[key]]))});
      data.trades.length = Math.min(data.trades.length, 20);
    }),
    receipt: protect(({hash, receipt, cost, earned, burned, profit, readRawReceipt}) => {
      const t = data.trades.find(t => t.hash === hash);
      data.counters.reportedProfitUsdc = String(earned);
      data.counters.estimatedGasSpentUsdc = String(burned);
      if (!t) return;
      t.status = receipt.status === 1 ? 'success' : 'reverted';
      data.counters[receipt.status === 1 ? 'confirmed' : 'reverted']++;
      t.settledAt = now().toISOString(); t.gasCostUsdcEstimate = String(cost);
      t.blockNumber = String(receipt.blockNumber);
      t.executionFeeWei = String(receipt.gasUsed * receipt.gasPrice);
      t.profitUsdc = profit === null ? null : String(profit);
      // Fetch the OP-specific L1 receipt field asynchronously, only when observation is configured.
      // Missing fees remain null. This is independent of source scanner decisions/accounting.
      if (readRawReceipt) void Promise.resolve().then(readRawReceipt).then(raw => {
        if (raw?.transactionHash?.toLowerCase() === hash.toLowerCase() && raw.l1Fee != null)
          t.l1FeeWei = BigInt(raw.l1Fee).toString();
      }).catch(noop);
    }),
    unresolved: protect(hash => { const t = data.trades.find(t => t.hash === hash); if (t) t.status = 'unresolved'; }),
    engine: protect(activity => { data.engine = {...activity}; }),
    error: protect(() => { data.status = 'reconnecting'; }),
    stop: protect(() => { stopped = true; data.status = 'stopped'; if (timer) clearInterval(timer); }),
  };
}
