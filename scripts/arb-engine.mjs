// arb-engine.mjs - event-driven flash-loan arbitrage engine for AtomicFlashArbitrageRouter on Base.
//
//   node arb-engine.mjs           watch only, never signs anything
//   node arb-engine.mjs --live    sends real transactions, bidding part of the profit for block position
//
// How it differs from arb-scanner.mjs:
//   - Pool changes stream in (HTTP polling, plus a WebSocket when one is up). Prices are computed locally.
//   - Searches 2- and 3-swap loops starting from USDC or WETH and solves for the best size.
//   - Bids a share of the expected profit as a priority fee and submits straight to the sequencer.
//
// Safety: a trade can never return less than it borrowed; if there is no profit it reverts. Gas and the bid are
// paid either way, so bids and total losses are capped below.

import { readFile } from 'node:fs/promises';
import { appendFileSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Contract, FetchRequest, Interface, JsonRpcProvider, Wallet, WebSocketProvider, ZeroAddress, getAddress, id } from 'ethers';
import { createEngineTelemetry } from './arb-engine-telemetry.mjs';
import { createCoalescingRunner, readProfitAccountingVersion, realizedProfitUnits } from './arb-engine-safety.mjs';

const LIVE = process.argv.includes('--live');
const env = (k, d) => process.env[k] ?? d;
const num = (k, d) => {
  const v = Number(env(k, d));
  if (!Number.isFinite(v) || v < 0) throw new Error(`${k} must be a positive number`);
  return v;
};

const CFG = {
  // Prices are polled over HTTP, so the engine keeps working when a WebSocket drops. The WebSocket only makes it faster.
  http: env('BASE_HTTP_URL', 'https://mainnet.base.org,https://base-rpc.publicnode.com,https://base.drpc.org').split(',').map((u) => u.trim()),
  ws: env('BASE_WS_URL', 'wss://base-rpc.publicnode.com').split(',').map((u) => u.trim()).filter((u) => u && u !== 'none'),
  pollMs: num('ARB_POLL_MS', '600'),
  sequencer: env('BASE_SEQUENCER_URL', 'https://mainnet-sequencer.base.org'),
  account: env('ARB_ACCOUNT', 'luckmutt-deployer'),
  bidShare: Math.min(num('ARB_BID_SHARE', '0.6'), 0.9), // opening share of profit offered as priority fee
  bidFloor: 0.4, // the share falls towards this after wins...
  bidCeiling: 0.9, // ...and climbs towards this after losses
  maxBidUsd: num('ARB_MAX_BID_USD', '1'), // most a single missed trade can cost, besides base gas
  discover: num('ARB_DISCOVER', process.env.ARB_NETWORK_FILE ? '0' : '40'), // extra tokens found from active pools; 0 turns it off
  minProfitUsd: num('ARB_MIN_PROFIT', '0.01'), // kept after gas and bid
  maxLossUsd: num('ARB_MAX_LOSS_USD', '2'), // stop when gas spent exceeds earnings by this much
  minPoolUsd: num('ARB_MIN_POOL_USD', '2000'), // ignore dust pools
  maxTradeUsd: num('ARB_MAX_TRADE_USD', '100000'),
  resyncMs: 60_000,
};
const LOG = 'arb-trades.log';

const NET = env('ARB_NETWORK_FILE', '') ? JSON.parse(readFileSync(process.env.ARB_NETWORK_FILE, 'utf8')) : {
  router: '0x67dEF53adfFDbBce8D6f5c9761f91fB2258a5292',
  multicall: '0xcA11bde05977b3631167028862bE2a173976CA11',
  tokens: {
    USDC: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    WETH: '0x4200000000000000000000000000000000000006',
    cbBTC: '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf',
    AERO: '0x940181a94A35A4569E4529A3CDfB74e38FD98631',
    cbETH: '0x2Ae3F1Ec7F1F5012CFEab0185bfc7aa3cf0DEc22',
    USDbC: '0xd9aAEc86B65D86f6A7B5B1b0c42FFA531710b6CA',
    EURC: '0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42',
    VIRTUAL: '0x0b3e328455c4059EEb9e3f84b5543F74E24e7E1b',
    DEGEN: '0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed',
    BRETT: '0x532f27101965dd16442E59d40670FaF5eBB142E4',
  },
  venues: [
    { name: 'UniswapV2', kind: 'v2', router: '0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24', factory: '0x8909Dc15e40173Ff4699343b6eB8132c65e18eC6' },
    { name: 'Aerodrome', kind: 'aero', router: '0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43', factory: '0x420DD381b31aEf6683db6B902084cB0FFECe40Da' },
    { name: 'UniswapV3', kind: 'v3', router: '0x2626664c2603336E57B271c5C0b26F421741e481', factory: '0x33128a8fC17869897dcE68Ed026d694621f6FDfD', tiers: [100, 500, 3000, 10000] },
    { name: 'PancakeV3', kind: 'v3', router: '0x678Aa4bF4E210cf2166753e054d5b7c31cc7fa86', factory: '0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865', tiers: [100, 500, 2500, 10000] },
    { name: 'Aero', kind: 'cl', router: '0x9Ee35Bf1bd69a03c6F0393582030fCe8Bb93D418', factory: '0x9CB220581b91b0C83223012FE69688b92aD07a76', tiers: [1, 10, 50, 100, 200, 2000] },
    { name: 'Slipstream', kind: 'cl', router: '0xBE6D8f0d05cC4be24d5167a3eF062215bE6D18a5', factory: '0x5e7BB104d84c7CB9B682AaC2F3d509f5F406809A', tiers: [1, 50, 100, 200, 2000] },
    { name: 'Slipstream2', kind: 'cl', router: '0xcbBb8035cAc7D4B3Ca7aBb74cF7BdF900215Ce0D', factory: '0xaDe65c38CD4849aDBA595a4323a8C7DdfE89716a', tiers: [1, 10, 50, 100, 200, 2000] },
    { name: 'Slipstream3', kind: 'cl', router: '0x698Cb2b6dd822994581fEa6eA4Fc755d1363A92F', factory: '0xf8f2eB4940CFE7d13603DDDD87f123820Fc061Ef', tiers: [1, 10, 50, 100, 200, 2000] },
  ],
};

// Optional private reporting stays independent of discovery, pricing and submission.
const telemetry = createEngineTelemetry({mode: LIVE ? 'live' : 'watch', router: NET.router, config: CFG});

const ABI = new Interface([
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
  'function balanceOf(address) view returns (uint256)',
  'function factory() view returns (address)',
  'function defaultFactory() view returns (address)',
  'function getPair(address,address) view returns (address)',
  'function getFee(address,bool) view returns (uint256)',
  'function fee() view returns (uint24)',
  'function tickSpacing() view returns (int24)',
  'function tickSpacings() view returns (int24[])',
  'function liquidity() view returns (uint128)',
  'function getReserves() view returns (uint256,uint256,uint256)',
  'function FLASHLOAN_PREMIUM_TOTAL() view returns (uint128)',
]);
const GET = {
  aero: new Interface(['function getPool(address,address,bool) view returns (address)']),
  v3: new Interface(['function getPool(address,address,uint24) view returns (address)']),
  cl: new Interface(['function getPool(address,address,int24) view returns (address)']),
};
// Every slot0 variant starts with sqrtPriceX96 then tick, so only those two words are decoded.
const SLOT0 = new Interface(['function slot0() view returns (uint160,int24)']);
const SWAP = {
  v2: new Interface(['function swapExactTokensForTokens(uint256,uint256,address[],address,uint256)']),
  aero: new Interface(['function swapExactTokensForTokens(uint256,uint256,(address,address,bool,address)[],address,uint256)']),
  v3: new Interface(['function exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))']),
  cl: new Interface(['function exactInputSingle((address,address,int24,address,uint256,uint256,uint256,uint160))']),
};
const ROUTER = new Interface([
  'function profitAccountingVersion() view returns (uint8)',
  'function admin() view returns (address)',
  'function isOperator(address) view returns (bool)',
  'function aavePool() view returns (address)',
  'function executeGenericArbitrage(address,uint256,uint256,address,(address,address,uint256,bytes)[])',
  'event FlashArbitrageExecuted(address indexed asset,uint256 amount,uint256 premium,uint256 netProfit,address indexed recipient)',
]);
const TOPIC = {
  sync112: id('Sync(uint112,uint112)'),
  sync256: id('Sync(uint256,uint256)'),
  swap: id('Swap(address,address,int256,int256,uint160,uint128,int24)'),
  swapCake: id('Swap(address,address,int256,int256,uint160,uint128,int24,uint128,uint128)'),
  mint: id('Mint(address,address,int24,int24,uint128,uint256,uint256)'),
  burn: id('Burn(address,int24,int24,uint128,uint256,uint256)'),
};

const Q96 = 2 ** 96;
const HAIRCUT = 1 - 3e-6; // each leg asks for 0.0003% less than computed, to absorb rounding
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const usd = (x) => `${x < 0 ? '-' : ''}$${Math.abs(x).toFixed(4)}`;
const say = (m) => console.log(`${new Date().toLocaleTimeString()}  ${m}`);
const record = (m) => { say(m); appendFileSync(LOG, `${new Date().toISOString()}  ${m}\n`); };
const fatal = (m) => Object.assign(new Error(m), { fatal: true });
const stats = { earned: 0, spent: 0, sent: 0, won: 0, updates: 0, feeReads: 0, best: -Infinity, bestLabel: '' };
const cooldown = new Map();
const losses = new Map(); // consecutive losses per route
let share = CFG.bidShare;

// ---- local pool maths ------------------------------------------------------------------------------

// Tokens out for `x` in, or NaN when the trade would leave the range where the local maths is exact.
function amountOut(p, zeroForOne, x) {
  const y = x * (1 - p.fee);
  if (p.kind === 'v2' || p.kind === 'aero') {
    const [a, b] = zeroForOne ? [p.r0, p.r1] : [p.r1, p.r0];
    return (y * b) / (a + y);
  }
  if (zeroForOne) {
    const next = (p.L * p.s) / (p.L + y * p.s);
    return next < p.lo ? NaN : p.L * (p.s - next);
  }
  const next = p.s + y / p.L;
  return next > p.hi ? NaN : p.L * (1 / p.s - 1 / next);
}

const rate = (p, zeroForOne) => {
  const price = p.kind === 'v2' || p.kind === 'aero' ? p.r1 / p.r0 : p.s * p.s;
  return (zeroForOne ? price : 1 / price) * (1 - p.fee);
};

function setPrice(p, sqrtPriceX96, tick, liquidity) {
  p.s = Number(sqrtPriceX96) / Q96;
  p.L = Number(liquidity);
  const lower = Math.floor(Number(tick) / p.spacing) * p.spacing;
  p.lo = 1.0001 ** (lower / 2);
  p.hi = 1.0001 ** ((lower + p.spacing) / 2);
}

const walk = (legs, x) => {
  for (const leg of legs) x = amountOut(leg.pool, leg.zeroForOne, x) * HAIRCUT;
  return x;
};

// Largest-profit input for a loop. Profit is concave in size, so a golden-section search is enough.
function solve(legs, cap) {
  const gain = (x) => { const y = walk(legs, x); return Number.isNaN(y) ? -Infinity : y - x; };
  let hi = cap;
  while (hi > 1 && gain(hi) === -Infinity) hi /= 2;
  if (gain(hi) !== -Infinity && hi < cap) { // walk back up to the edge of the exact range
    let bad = hi * 2;
    for (let i = 0; i < 20; i++) { const mid = (hi + bad) / 2; gain(mid) === -Infinity ? (bad = mid) : (hi = mid); }
  }
  let lo = 0;
  const g = 0.6180339887;
  let a = hi - g * (hi - lo), b = lo + g * (hi - lo), fa = gain(a), fb = gain(b);
  for (let i = 0; i < 45; i++) {
    if (fa < fb) { lo = a; a = b; fa = fb; b = lo + g * (hi - lo); fb = gain(b); }
    else { hi = b; b = a; fb = fa; a = hi - g * (hi - lo); fa = gain(a); }
  }
  const x = Math.floor((lo + hi) / 2);
  return { x, profit: gain(x) };
}

// ---- chain access ----------------------------------------------------------------------------------

const MC = new Interface(['function aggregate3((address,bool,bytes)[]) payable returns ((bool success,bytes data)[])']);
async function many(provider, calls, blockTag = 'latest', size = 150) {
  const out = [];
  for (let i = 0; i < calls.length; i += size) {
    const part = calls.slice(i, i + size);
    const data = MC.encodeFunctionData('aggregate3', [part.map((c) => [c.to, true, c.iface.encodeFunctionData(c.fn, c.args ?? [])])]);
    let raw;
    for (let n = 0; ; n++) {
      try { raw = await provider.call({ to: NET.multicall, data, blockTag }); break; } catch (e) { if (n >= 3) throw e; await sleep(300 * 2 ** n); }
    }
    MC.decodeFunctionResult('aggregate3', raw)[0].forEach((r, k) => {
      try { out.push(r.success ? part[k].iface.decodeFunctionResult(part[k].fn, r.data) : null); } catch { out.push(null); }
    });
  }
  return out;
}

async function loadTokens(provider) {
  const names = Object.keys(NET.tokens);
  const res = await many(provider, names.flatMap((n) => [{ to: NET.tokens[n], iface: ABI, fn: 'symbol' }, { to: NET.tokens[n], iface: ABI, fn: 'decimals' }]));
  const tokens = [];
  names.forEach((name, i) => {
    if (res[2 * i]?.[0] === name && res[2 * i + 1]) tokens.push({ name, address: getAddress(NET.tokens[name]), decimals: Number(res[2 * i + 1][0]) });
    else if (i < 2) throw fatal(`Could not confirm the ${name} contract`);
    else say(`Skipping ${name}: could not confirm its contract`);
  });
  return tokens;
}

// Less-traded tokens have fewer bots. Take them from the most active Base pools on GeckoTerminal.
let discovered = null;
async function discoverTokens(provider, known) {
  if (!CFG.discover) return [];
  if (!discovered) {
    const count = new Map();
    for (let page = 1; page <= 10; page++) {
      try {
        const res = await fetch(`https://api.geckoterminal.com/api/v2/networks/base/pools?page=${page}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
        if (!res.ok) break;
        for (const p of (await res.json()).data ?? []) for (const side of ['base_token', 'quote_token']) {
          const address = /^base_(0x[0-9a-fA-F]{40})$/.exec(p.relationships?.[side]?.data?.id ?? '')?.[1];
          if (address && !known.has(getAddress(address))) count.set(getAddress(address), (count.get(getAddress(address)) ?? 0) + 1);
        }
      } catch { break; }
      await sleep(2_200); // stay inside the free rate limit
    }
    discovered = [...count].sort((a, b) => b[1] - a[1]).slice(0, CFG.discover).map(([a]) => a);
  }
  const res = await many(provider, discovered.flatMap((to) => [{ to, iface: ABI, fn: 'symbol' }, { to, iface: ABI, fn: 'decimals' }]));
  return discovered.flatMap((address, i) => {
    const decimals = res[2 * i + 1];
    if (!decimals || Number(decimals[0]) > 36) return [];
    const symbol = String(res[2 * i]?.[0] ?? '').replace(/[^\w.$-]/g, '').slice(0, 12); // token names are untrusted text
    return [{ name: symbol || address.slice(0, 8), address, decimals: Number(decimals[0]), extra: true }];
  });
}

async function findPools(provider, tokens) {
  const checks = await many(provider, NET.venues.map((v) => ({ to: v.router, iface: ABI, fn: v.kind === 'aero' ? 'defaultFactory' : 'factory' })));
  const venues = NET.venues.filter((v, i) => {
    const ok = checks[i] && getAddress(checks[i][0]) === getAddress(v.factory);
    if (!ok) say(`Skipping ${v.name}: its router and factory do not match`);
    return ok;
  });
  // Slipstream factories publish their own tiers; the lists above are only a fallback.
  const clVenues = venues.filter((v) => v.kind === 'cl');
  const tiers = await many(provider, clVenues.map((v) => ({ to: v.factory, iface: ABI, fn: 'tickSpacings' })));
  clVenues.forEach((v, i) => { if (tiers[i]?.[0].length) v.tiers = [...tiers[i][0]].map(Number); });
  const asks = [];
  for (let i = 0; i < tokens.length; i++) for (let j = i + 1; j < tokens.length; j++) {
    if (tokens[j].extra && i > 1) continue; // discovered tokens are only paired with USDC and WETH
    const [t0, t1] = BigInt(tokens[i].address) < BigInt(tokens[j].address) ? [tokens[i], tokens[j]] : [tokens[j], tokens[i]];
    for (const v of venues) for (const tier of v.tiers ?? [null]) {
      const call = v.kind === 'v2' ? { iface: ABI, fn: 'getPair', args: [t0.address, t1.address] }
        : { iface: GET[v.kind], fn: 'getPool', args: [t0.address, t1.address, v.kind === 'aero' ? false : tier] };
      asks.push({ venue: v, tier, t0, t1, to: v.factory, ...call });
    }
  }
  const found = await many(provider, asks);
  const pools = asks.flatMap((a, i) => (found[i] && found[i][0] !== ZeroAddress
    ? [{ address: getAddress(found[i][0]), kind: a.venue.kind, venue: a.venue, tier: a.tier, t0: a.t0, t1: a.t1, label: a.venue.name + (a.tier ? `-${a.tier}` : ''), block: 0 }] : []));

  const extra = await many(provider, pools.flatMap((p) => [
    { to: p.t0.address, iface: ABI, fn: 'balanceOf', args: [p.address] },
    { to: p.t1.address, iface: ABI, fn: 'balanceOf', args: [p.address] },
    { to: p.address, iface: ABI, fn: 'tickSpacing' },
  ]));
  pools.forEach((p, i) => { p.b0 = Number(extra[3 * i]?.[0] ?? 0); p.b1 = Number(extra[3 * i + 1]?.[0] ?? 0); p.spacing = Number(extra[3 * i + 2]?.[0] ?? 0); });
  return pools.filter((p) => p.b0 > 0 && p.b1 > 0 && (p.kind === 'v2' || p.kind === 'aero' || p.spacing > 0));
}

async function loadState(provider, pools) {
  const block = await provider.getBlockNumber();
  const res = await many(provider, pools.flatMap((p) => (p.kind === 'v2' ? [{ to: p.address, iface: ABI, fn: 'getReserves' }, { to: p.address, iface: ABI, fn: 'factory' }]
    : p.kind === 'aero' ? [{ to: p.address, iface: ABI, fn: 'getReserves' }, { to: p.venue.factory, iface: ABI, fn: 'getFee', args: [p.address, false] }]
      : [{ to: p.address, iface: SLOT0, fn: 'slot0' }, { to: p.address, iface: ABI, fn: 'liquidity' }])), block);
  const cl = pools.filter((p) => p.kind === 'cl');
  const clFees = await many(provider, cl.map((p) => ({ to: p.address, iface: ABI, fn: 'fee' })), block);
  cl.forEach((p, i) => { p.fee = clFees[i] ? Number(clFees[i][0]) / 1e6 : NaN; p.feeAt = Date.now(); });
  pools.forEach((p, i) => {
    const [a, b] = [res[2 * i], res[2 * i + 1]];
    p.ok = Boolean(a && b);
    if (!p.ok || p.block > block) return; // a newer event already updated this pool
    if (p.kind === 'v2' || p.kind === 'aero') {
      p.r0 = Number(a[0]); p.r1 = Number(a[1]);
      p.fee = p.kind === 'v2' ? 0.003 : Number(b[0]) / 10_000;
    } else {
      if (p.kind === 'v3') p.fee = p.tier / 1e6;
      setPrice(p, a[0], a[1], b[0]);
    }
    p.block = block;
    p.log = Infinity; // this read already includes every event in that block
  });
}

// USD per raw token unit, taken from the deepest pool against USDC, else against WETH.
function priceTokens(tokens, pools) {
  const [usdc, weth] = tokens;
  usdc.usd = 1 / 10 ** usdc.decimals;
  const via = (t, q) => {
    const ps = pools.filter((p) => p.ok && ((p.t0 === t && p.t1 === q) || (p.t0 === q && p.t1 === t)));
    const deep = ps.sort((a, b) => (b.t0 === q ? b.b0 : b.b1) - (a.t0 === q ? a.b0 : a.b1))[0];
    return deep ? (rate(deep, deep.t0 === t) / (1 - deep.fee)) * q.usd : 0;
  };
  weth.usd = via(weth, usdc);
  if (!weth.usd) throw new Error('Could not price WETH');
  for (const t of tokens.slice(2)) t.usd = via(t, usdc) || via(t, weth);
}

function buildLoops(tokens, pools) {
  const table = new Map();
  const add = (pool, zeroForOne, from, to) => { const k = from.address + to.address; if (!table.has(k)) table.set(k, []); table.get(k).push({ pool, zeroForOne, from, to }); };
  for (const p of pools) { add(p, true, p.t0, p.t1); add(p, false, p.t1, p.t0); }
  const legs = (from, to) => table.get(from.address + to.address) ?? [];
  const loops = [];
  for (const start of tokens.slice(0, 2)) for (const x of tokens) {
    if (x === start) continue;
    const out = legs(start, x);
    for (const a of out) {
      for (const b of legs(x, start)) if (a.pool !== b.pool) loops.push({ start, legs: [a, b] });
      for (const y of tokens) if (y !== x && y !== start) for (const b of legs(x, y)) for (const c of legs(y, start)) loops.push({ start, legs: [a, b, c] });
    }
  }
  for (const p of pools) p.loops = [];
  for (const l of loops) l.key = l.legs.map((x) => x.pool.address).join();
  for (const l of loops) for (const leg of l.legs) leg.pool.loops.push(l);
  return loops;
}

// ---- trading ---------------------------------------------------------------------------------------

const name = (loop) => [loop.start.name, ...loop.legs.map((l) => `(${l.pool.label}) ${l.to.name}`)].join(' > ');

const SLACK_SHARE = 0.25; // share of the margin given up as drift room on routes that need fixed amounts
const fixedLegs = (legs) => legs.slice(1).filter((l) => l.pool.kind !== 'v3').length;

function evaluate(loops, ctx) {
  let top = null;
  for (const loop of loops) {
    let product = 1;
    for (const l of loop.legs) product *= rate(l.pool, l.zeroForOne);
    if (!(product > 1.000005)) continue; // cheap test: skips almost everything
    const { x, profit } = solve(loop.legs, CFG.maxTradeUsd / loop.start.usd);
    const gross = profit * loop.start.usd;
    const kept = gross * (fixedLegs(loop.legs) ? 1 - SLACK_SHARE : 1);
    if (kept > (top?.kept ?? 0)) top = { loop, x, gross, kept };
  }
  if (!top) return null;
  // Measured on Base: Aero swaps cost about twice as much gas as the others.
  const gasUnits = 170_000 + top.loop.legs.reduce((n, l) => n + (l.pool.venue.name === 'Aero' ? 215_000 : 125_000), 0);
  const base = gasUnits * ctx.baseFee * ctx.ethUsd * 1.1;
  const room = top.kept - base - CFG.minProfitUsd;
  const bid = Math.max(0, Math.min(room * share, CFG.maxBidUsd));
  return { ...top, gasUnits, base, bid, net: top.kept - base - bid };
}

// Prices drift slightly before a trade lands, so middle swaps must not insist on the exact quote.
//   - Uniswap/Pancake V3 routers can spend whatever arrives, so the previous swap pays them directly.
//   - Other routers need a fixed amount, so a slice of the margin is set aside as slack.
// Only the last swap enforces a profit. Gas is spent either way, so any profit beats a revert.
function encodeTrade(t, recipient) {
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 30);
  const { legs, start } = t.loop;
  const margin = Math.min(t.gross / (t.x * start.usd), 0.02);
  const fixed = fixedLegs(legs);
  const slack = fixed ? (margin * SLACK_SHARE) / fixed : 0;
  const steps = [];
  let amount = BigInt(t.x);
  let prepaid = false;
  legs.forEach((leg, i) => {
    const { venue, tier } = leg.pool;
    const [from, to] = [leg.from.address, leg.to.address];
    const next = legs[i + 1];
    const quoted = amountOut(leg.pool, leg.zeroForOne, Number(amount));
    const forward = next?.pool.kind === 'v3';
    const out = BigInt(Math.floor(quoted * HAIRCUT * (forward || !next ? 1 : 1 - slack)));
    const min = !next ? BigInt(t.x) + 1n : forward ? BigInt(Math.floor(quoted * (1 - margin))) : out;
    const payTo = forward ? next.pool.venue.router : NET.router;
    const spend = prepaid ? 0n : amount; // 0 tells a V3 router to use its own balance
    const callData = venue.kind === 'v2' ? SWAP.v2.encodeFunctionData('swapExactTokensForTokens', [spend, min, [from, to], payTo, deadline])
      : venue.kind === 'aero' ? SWAP.aero.encodeFunctionData('swapExactTokensForTokens', [spend, min, [[from, to, false, venue.factory]], payTo, deadline])
        : venue.kind === 'v3' ? SWAP.v3.encodeFunctionData('exactInputSingle', [[from, to, tier, payTo, spend, min, 0n]])
          : SWAP.cl.encodeFunctionData('exactInputSingle', [[from, to, tier, payTo, deadline, spend, min, 0n]]);
    steps.push([venue.router, from, spend, callData]);
    amount = out;
    prepaid = forward;
  });
  return ROUTER.encodeFunctionData('executeGenericArbitrage', [start.address, BigInt(t.x), 1n, recipient, steps]);
}

// Legacy routers include idle balances in payouts; v2 routers retain those balances.
// Track reserves so legacy events are adjusted without subtracting them again on v2.
async function readLeftovers(ctx) {
  await Promise.all(Object.keys(ctx.leftovers).map(async (token) => {
    const c = new Contract(token, ['function balanceOf(address) view returns (uint256)'], ctx.provider);
    ctx.leftovers[token] = await c.balanceOf(NET.router).catch(() => ctx.leftovers[token]);
  }));
}

async function trade(t, ctx) {
  const tip = BigInt(Math.floor((t.bid / ctx.ethUsd / t.gasUnits) * 1e18));
  const base = BigInt(Math.ceil(ctx.baseFee * 1e18));
  const raw = await ctx.wallet.signTransaction({
    type: 2, chainId: ctx.chainId, nonce: ctx.nonce, to: NET.router, value: 0n, data: encodeTrade(t, ctx.wallet.address),
    gasLimit: BigInt(Math.ceil(t.gasUnits * 1.6) + 400_000), maxPriorityFeePerGas: tip, maxFeePerGas: base * 2n + tip,
  });
  const started = Date.now();
  const legs = t.loop.legs.map((l) => l.pool);
  const seen = Math.max(...legs.map((p) => p.block)); // newest price behind this decision
  const sends = [ctx.provider, ctx.sequencer].filter(Boolean).map((p) => p.send('eth_sendRawTransaction', [raw]));
  const hash = await Promise.any(sends).catch((e) => { throw e.errors?.[0] ?? e; });
  ctx.nonce++;
  stats.sent++;
  telemetry.sent(hash, t);
  record(`SENT  ${name(t.loop)}  size $${(t.x * t.loop.start.usd).toFixed(2)}  expected ${usd(t.net)} after bidding ${usd(t.bid)}  ${hash}`);
  let receipt = null;
  for (let n = 0; !receipt && Date.now() - started < 60_000; n++) { // ask one server at a time, not all of them at once
    await sleep(n ? 300 : 200);
    const rpc = n % 3 ? ctx.readers[n % ctx.readers.length] : ctx.pick();
    receipt = await Promise.race([rpc.getTransactionReceipt(hash), sleep(1_500)]).catch(() => null) ?? null;
  }
  if (!receipt) { telemetry.unresolved(hash); throw fatal(`${hash} is still unconfirmed. Check it before restarting`); }
  for (const log of receipt.logs) ctx.onLog(log); // this trade moved prices: apply that now instead of waiting to hear about it
  const cost = Number(receipt.gasUsed * receipt.gasPrice) * 1e-18 * ctx.ethUsd;
  stats.spent += cost;
  const { key } = t.loop;
  let dashboardProfit = null;
  const timing = `Landed ${receipt.blockNumber - seen} blocks after its newest price, place ${receipt.index} in the block`;
  if (receipt.status === 1) {
    const ev = receipt.logs.map((l) => { try { return ROUTER.parseLog(l); } catch { return null; } }).find((e) => e?.name === 'FlashArbitrageExecuted');
    const { address } = t.loop.start;
    const got = Number(realizedProfitUnits(ev?.args.netProfit ?? 0n, ctx.leftovers[address], ctx.profitAccountingVersion)) * t.loop.start.usd;
    ctx.leftovers[address] = 0n;
    await readLeftovers(ctx);
    stats.earned += got;
    if (ev) dashboardProfit = got;
    stats.won++;
    cooldown.set(key, Date.now() + 400);
    losses.delete(key);
    share = Math.max(CFG.bidFloor, share - 0.02);
    record(`WON   ${usd(got)} for ${usd(cost)} gas, kept ${usd(got - cost)}. ${timing}`);
  } else {
    share = Math.min(CFG.bidCeiling, share + 0.05);
    const streak = (losses.get(key) ?? 0) + 1;
    losses.set(key, streak);
    // Three misses in a row usually means a taxed or trapped token, or a route someone else owns.
    cooldown.set(key, Date.now() + (streak >= 3 ? 3_600_000 : 5_000));
    record(`LOST  the price or fee moved first. Cost ${usd(cost)}. ${timing}. Next bid ${(share * 100).toFixed(0)}% of profit${streak >= 3 ? '. Route paused for an hour' : ''}`);
  }
  telemetry.receipt({hash, receipt, cost, earned: stats.earned, spent: stats.spent, profit: dashboardProfit,
    readRawReceipt: () => ctx.provider.send('eth_getTransactionReceipt', [hash])});
  if (stats.spent - stats.earned >= CFG.maxLossUsd) throw fatal(`Loss limit reached: spent ${usd(stats.spent)}, earned ${usd(stats.earned)}`);
}

// ---- main loop -------------------------------------------------------------------------------------

function askHidden(prompt) {
  if (!process.stdin.isTTY) throw fatal('Run this in an interactive terminal so the password can be typed');
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl.question(prompt, (a) => { rl.close(); process.stdout.write('\n'); resolve(a); });
    rl._writeToOutput = () => {};
  });
}

async function unlock() {
  const json = await readFile(join(env('FOUNDRY_DIR', join(homedir(), '.foundry')), 'keystores', CFG.account), 'utf8');
  try { return await Wallet.fromEncryptedJson(json, await askHidden(`Password for ${CFG.account}: `)); } catch (e) { throw fatal(e.shortMessage ?? e.message); }
}

let world = null; // tokens, pools and loops survive a reconnect

async function buildWorld(provider) {
  const tokens = await loadTokens(provider);
  if (CFG.discover && !discovered) say('Looking for less-crowded tokens (about 25 seconds)');
  tokens.push(...await discoverTokens(provider, new Set(tokens.map((t) => t.address))));
  let pools = await findPools(provider, tokens);
  await loadState(provider, pools);
  priceTokens(tokens, pools);
  pools = pools.filter((p) => p.ok && p.fee < 0.05 && Math.min(p.b0 * p.t0.usd, p.b1 * p.t1.usd) * 2 >= CFG.minPoolUsd);
  return { tokens, pools, loops: buildLoops(tokens, pools) };
}

async function session(key, url) {
  const request = new FetchRequest(url);
  request.timeout = 10_000;
  request.setThrottleParams({ maxAttempts: 2, slotInterval: 1_000 }); // by default ethers keeps hammering a server that says stop
  const provider = new JsonRpcProvider(request, 8453, { staticNetwork: true, batchMaxCount: 1 });
  let failed;
  const dropped = new Promise((_, reject) => { failed = reject; });
  dropped.catch(() => {});
  const timers = [];
  let open = true;
  const sockets = new Set();
  let readers = [];
  try {
    const chainId = Number(BigInt(await provider.send('eth_chainId', [])));
    if (chainId !== 8453) throw fatal('The endpoint is not Base mainnet');
    world ??= await buildWorld(provider);
    const { tokens, pools, loops } = world;
    telemetry.world(tokens, pools, loops, stats, share);

    const ctx = { provider, chainId, wallet: null, nonce: 0, ethUsd: tokens[1].usd * 1e18, baseFee: 0, leftovers: Object.fromEntries(tokens.slice(0, 2).map((x) => [x.address, 0n])) };
    ctx.readers = [provider, ...CFG.http.filter((u) => u !== url).map((u) => {
      const q = new FetchRequest(u);
      q.timeout = 5_000;
      q.setThrottleParams({ maxAttempts: 1 });
      return new JsonRpcProvider(q, 8453, { staticNetwork: true, batchMaxCount: 1 });
    })];
    // All servers are read at once. Each is asked less often, but together they answer sooner, and one failing changes nothing.
    const hosts = [url, ...CFG.http.filter((u) => u !== url)].map((u) => new URL(u).host);
    const feeds = ctx.readers.map((rpc, i) => ({ rpc, host: hosts[i], ms: 500, gap: CFG.pollMs, good: 0, fails: 0, down: false }));
    const pick = () => (feeds.filter((f) => !f.down).sort((a, b) => a.ms - b.ms)[0] ?? feeds[0]).rpc;
    ctx.pick = pick;
    ctx.freshAt = 0;
    ctx.pushAt = 0; // last time a live stream delivered a price
    readers = ctx.readers.slice(1);
    await readLeftovers(ctx);
    const call = async (fn, args) => ROUTER.decodeFunctionResult(fn, await provider.call({ to: NET.router, data: ROUTER.encodeFunctionData(fn, args) }))[0];
    ctx.profitAccountingVersion = await readProfitAccountingVersion(() => call('profitAccountingVersion'));
    if ((await new Contract(await call('aavePool'), ABI, provider).FLASHLOAN_PREMIUM_TOTAL()) !== 0n) throw fatal('The router lender charges a fee; this engine expects the zero-fee Morpho adapter');
    if (key) {
      if (await call('admin') !== key.address && !(await call('isOperator', [key.address]))) throw fatal(`${key.address} is not authorized on the router`);
      ctx.wallet = key;
      ctx.nonce = await provider.getTransactionCount(key.address, 'pending');
      if (CFG.sequencer !== 'none') ctx.sequencer = new JsonRpcProvider(CFG.sequencer, chainId, { staticNetwork: true, batchMaxCount: 1 });
    }

    const byAddress = new Map(pools.map((p) => [p.address.toLowerCase(), p]));
    const filter = { address: pools.map((p) => p.address), topics: [Object.values(TOPIC)] };
    const touched = new Set();
    const dirty = new Map(); // pool -> block whose state must be re-read
    let scheduled = false;
    let head = 0;
    const refusals = new Map(); // server -> latest reason, shown in the status line
    let ticks = 0;
    let live = 0;

    // Slipstream and Aero fees rise when the price moves, which is exactly when a route looks good.
    // So any such pool in a promising route gets its fee re-read before the route is believed.
    const stale = (loop) => loop.legs.map((l) => l.pool).filter((p) => p.kind === 'cl' && (Date.now() - p.feeAt > 1_500 || p.feeAt < (p.movedAt ?? 0)));
    const confirm = async (list) => {
      for (let i = 0; i < 6; i++) {
        const now = Date.now();
        const t = evaluate(list.filter((l) => (cooldown.get(l.key) ?? 0) < now && !(dirty.size && l.legs.some((x) => dirty.has(x.pool)))), ctx);
        if (!t || t.net < Math.min(CFG.minProfitUsd, stats.best)) return t && !stale(t.loop).length ? t : null;
        const old = stale(t.loop);
        if (!old.length) return t;
        const at = Date.now();
        const fees = await many(pick(), old.map((p) => ({ to: p.address, iface: ABI, fn: 'fee' })));
        old.forEach((p, k) => { p.fee = fees[k] ? Number(fees[k][0]) / 1e6 : NaN; p.feeAt = at; stats.feeReads++; });
      }
      return null;
    };

    const runCheck = createCoalescingRunner(async (list) => {
      try { await act(await confirm(list)); } catch { /* a failed fee read is retried on the next change */ }
    }, () => setTimeout(() => check(loops), 50));
    const check = async (list) => {
      if (!open || !ctx.baseFee || Date.now() - ctx.freshAt > 2_000) return; // never trade on prices from a dead feed
      await runCheck(list); // includes submission and the receipt wait inside trade()
    };

    const act = async (t) => {
      const now = Date.now();
      telemetry.scan(t, head, stats, share);
      if (!t) return;
      if (t.net > stats.best) { stats.best = t.net; stats.bestLabel = name(t.loop); say(`Best so far ${usd(t.net)}: ${stats.bestLabel}`); }
      if (t.net < CFG.minProfitUsd) return;
      telemetry.opportunity();
      if (!ctx.wallet) {
        cooldown.set(t.loop.key, now + 5_000);
        record(`FOUND ${name(t.loop)}  size $${(t.x * t.loop.start.usd).toFixed(2)}  ${usd(t.net)} after bidding ${usd(t.bid)}`);
        return;
      }
      try { await trade(t, ctx); } catch (e) {
        if (e.fatal) return failed(e);
        if (e.code === 'INSUFFICIENT_FUNDS' || /insufficient funds/i.test(e.message)) return failed(fatal('The wallet needs more ETH on Base for gas'));
        say(`Send failed: ${(e.shortMessage ?? e.message).slice(0, 120)}`);
        cooldown.set(t.loop.key, Date.now() + 5_000);
        ctx.nonce = await pick().getTransactionCount(ctx.wallet.address, 'pending').catch(() => ctx.nonce);
      } finally { setTimeout(() => check(loops), 450); } // prices moved while this trade was in flight
    };

    const flush = async () => {
      scheduled = false;
      const list = new Set([...touched].flatMap((p) => p.loops));
      touched.clear();
      await check([...list]);
    };
    const touch = (p) => { touched.add(p); if (!scheduled) { scheduled = true; setImmediate(flush); } };

    // The same log arrives from several feeds, in any order. Only one newer than what is already applied counts.
    const wanted = new Set(Object.values(TOPIC));
    const onLog = (log) => {
      const t = log.topics[0];
      if (!wanted.has(t)) return; // receipts also carry transfers and hook events
      const p = byAddress.get(log.address.toLowerCase());
      const block = Number(log.blockNumber);
      const at = Number(log.logIndex ?? log.index);
      if (!p || block < p.block || (block === p.block && at <= (p.log ?? -1))) return;
      const word = (i) => BigInt(`0x${log.data.slice(2 + 64 * i, 66 + 64 * i)}`);
      if (t === TOPIC.mint || t === TOPIC.burn) { dirty.set(p, block); return; }
      const before = p.s ?? p.r0;
      if (t === TOPIC.sync112 || t === TOPIC.sync256) { p.r0 = Number(word(0)); p.r1 = Number(word(1)); }
      else setPrice(p, word(2), BigInt.asIntN(256, word(4)), word(3));
      p.block = block;
      p.log = at;
      p.movedAt = Date.now();
      if ((p.s ?? p.r0) === before) return;
      stats.updates++;
      touch(p);
    };

    ctx.onLog = onLog;

    const resync = async () => { await loadState(pick(), pools); ctx.freshAt = Date.now(); for (const p of pools) touched.add(p); await flush(); };

    // Each server sets its own pace: refusals slow it down, a run of good answers speeds it up again.
    // Nothing is torn down when servers refuse; trading pauses until prices are live again.
    const poll = async (feed, offset) => {
      await sleep(offset);
      let last = 0;
      while (open) {
        const began = Date.now();
        try {
          if (!last) last = await feed.rpc.getBlockNumber() - 5;
          const logs = await feed.rpc.send('eth_getLogs', [{ ...filter, fromBlock: `0x${last.toString(16)}`, toBlock: 'latest' }]);
          const gone = Date.now() - ctx.freshAt > 10_000; // servers refused, the PC slept or the network was down
          feed.down = false;
          feed.fails = 0;
          if (++feed.good % 20 === 0) feed.gap = Math.max(CFG.pollMs, feed.gap * 0.9);
          feed.ms = feed.ms * 0.8 + (Date.now() - began) * 0.2;
          if (gone) { last = 0; await resync(); continue; }
          for (const log of logs) { onLog(log); last = Math.max(last, Number(log.blockNumber)); }
          last = Math.max(last, head - 25);
          ctx.freshAt = Date.now();
          // While a stream is pushing prices, polling is only a safety net, so the servers have no reason to refuse.
          const until = () => began + (Date.now() - ctx.pushAt < 1_500 ? 4_000 : feed.gap);
          do await sleep(50); while (open && Date.now() < until());
        } catch (e) {
          if (!open) return;
          feed.down = true;
          feed.good = 0;
          feed.gap = Math.min(feed.gap * 1.5, 5_000);
          refusals.set(feed.host, (e.shortMessage ?? e.message).slice(0, 50));
          await sleep(Math.min(2_000 * 2 ** feed.fails++, 30_000));
        }
      }
    };

    const stream = async (link) => {
      for (let n = 0, wait = 2_000; open; n++) {
        const ws = new WebSocketProvider(link, 8453, { staticNetwork: true });
        const socket = ws.websocket;
        sockets.add(socket);
        const began = Date.now();
        const reason = await new Promise((resolve) => {
          socket.onerror = (e) => resolve(e.message ?? 'error');
          socket.onclose = (e) => resolve(`code ${e?.code ?? '?'}${e?.reason ? ` ${e.reason}` : ''}`);
          ws.on(filter, (log) => { ctx.freshAt = ctx.pushAt = Date.now(); onLog(log); }).catch((e) => resolve(e.shortMessage ?? e.message));
        });
        ws.removeAllListeners().catch(() => {});
        ws.destroy().catch?.(() => {});
        sockets.delete(socket);
        try { socket.close(); } catch { /* already closed */ }
        wait = Date.now() - began > 20_000 ? 2_000 : Math.min(wait * 2, 60_000);
        if (n === 0 && open) say(`Live feed ${new URL(link).host} dropped (${String(reason).slice(0, 80)}). Polling carries on; it will keep retrying quietly`);
        await sleep(wait);
      }
    };

    let blockAt = 0;
    const onBlock = async () => {
      if (!dirty.size && Date.now() - blockAt < 8_000) return;
      blockAt = Date.now();
      try {
        const b = await pick().getBlock('latest');
        ctx.baseFee = Number(b.baseFeePerGas) * 1e-18;
        head = Math.max(head, b.number);
        const marks = [...dirty].filter(([, block]) => block <= head);
        const due = marks.map(([p]) => p);
        if (!due.length) return;
        await loadState(pick(), due);
        for (const [p, block] of marks) if (dirty.get(p) === block) dirty.delete(p);
        for (const p of due) touch(p);
      } catch { /* the next tick retries */ }
    };
    await onBlock();
    if (!ctx.baseFee) throw new Error('Could not read the latest block');
    await loadState(provider, pools);
    ctx.freshAt = Date.now();
    say(`Tracking ${pools.length} pools and ${loops.length} loops across ${new Set(pools.flatMap((p) => [p.t0, p.t1])).size} tokens. ${feeds.length} servers read in turn, at best every ${Math.round(CFG.pollMs / feeds.length)} ms. ETH ${usd(ctx.ethUsd)}`);
    timers.push(setInterval(onBlock, 1_000));
    timers.push(setInterval(() => { ticks++; if (Date.now() - ctx.freshAt <= 2_000) live++; }, 250));
    timers.push(setInterval(async () => {
      const health = `Prices live ${Math.round((live / ticks) * 100)}% of the last minute, ${Date.now() - ctx.pushAt < 5_000 ? 'pushed by the live stream' : 'by polling'}${refusals.size ? ` (refused by ${[...refusals].map(([h, w]) => `${h}: ${w}`).join('; ')})` : ''}`;
      ticks = 0; live = 0; refusals.clear();
      say(health);
      try {
        await resync();
        priceTokens(tokens, pools);
        ctx.ethUsd = tokens[1].usd * 1e18;
        say(`${stats.updates} price updates. Sent ${stats.sent}, won ${stats.won}. Earned ${usd(stats.earned)}, gas ${usd(stats.spent)}${stats.bestLabel ? `. Best seen ${usd(stats.best)}` : ''}`);
      } catch { /* the next resync retries */ }
    }, CFG.resyncMs));
    feeds.forEach((f, i) => poll(f, (i * CFG.pollMs) / feeds.length).catch(failed));
    for (const link of CFG.ws) stream(link).catch((e) => say(`Live feed unavailable (${(e.message ?? '').slice(0, 80)}). Polling carries on`));
    await check(loops);
    await dropped;
  } finally {
    open = false;
    timers.forEach(clearInterval);
    for (const x of sockets) try { x.close(); } catch { /* already closed */ }
    provider.destroy();
    readers.forEach((p) => p.destroy());
  }
}

process.on('SIGINT', () => { telemetry.stop(); say(`Stopped. Sent ${stats.sent}, won ${stats.won}. Earned ${usd(stats.earned)}, gas ${usd(stats.spent)}`); process.exit(0); });
let lastHiccup = 0;
process.on('unhandledRejection', (e) => { if (/provider destroyed/.test(e?.message) || Date.now() - lastHiccup < 60_000) return; lastHiccup = Date.now(); say(`Network hiccup: ${(e?.shortMessage ?? e?.message ?? String(e)).slice(0, 120)}`); });
process.removeAllListeners('warning');

try {
  say(LIVE ? 'LIVE mode: real transactions will be sent' : 'WATCH mode: nothing will be sent');
  const key = LIVE ? await unlock() : null;
  if (key) say(`Signing as ${key.address}. Bidding ${(share * 100).toFixed(0)}% of profit to start, at most ${usd(CFG.maxBidUsd)} per trade`);
  for (let n = 0, wait = 1_000; ; n++) {
    const began = Date.now();
    try { await session(key, CFG.http[n % CFG.http.length]); } catch (e) {
      if (e.fatal) throw e;
      telemetry.error();
      wait = Date.now() - began > 60_000 ? 1_000 : Math.min(wait * 2, 30_000);
      say(`${(e.shortMessage ?? e.message).slice(0, 140)}. Switching endpoint in ${wait / 1000}s`);
      await sleep(wait);
    }
  }
} catch (e) {
  telemetry.stop();
  console.error(`Stopped: ${e.shortMessage ?? e.message}`);
  process.exit(1);
}
