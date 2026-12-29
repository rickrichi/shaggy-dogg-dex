// arb-scanner.mjs - two-leg USDC arbitrage scanner for AtomicFlashArbitrageRouter on Base.
//
//   node arb-scanner.mjs           watch prices only, never signs anything
//   node arb-scanner.mjs --live    sends real transactions when a trade clears the profit floor
//
// Safety: every trade carries an on-chain minNetProfit (gas + your margin). If the router cannot
// keep that much after repaying the loan, the whole transaction reverts and only gas is spent.

import { readFile } from 'node:fs/promises';
import { appendFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Contract, FetchRequest, Interface, JsonRpcProvider, Wallet, formatEther, formatUnits, getAddress, parseUnits } from 'ethers';
import { createScannerTelemetry } from './arb-scanner-telemetry.mjs';

const LIVE = process.argv.includes('--live');
const env = (k, d) => process.env[k] ?? d;

const CFG = {
  rpc: env('BASE_RPC_URL', 'https://mainnet.base.org'),
  account: env('ARB_ACCOUNT', 'luckmutt-deployer'),
  router: getAddress(env('ARB_ROUTER', '0x67dEF53adfFDbBce8D6f5c9761f91fB2258a5292')),
  sizes: env('ARB_SIZES', '50,250,1000,5000,25000').split(',').map((s) => parseUnits(s.trim(), 6)),
  minProfit: parseUnits(env('ARB_MIN_PROFIT', '0.05'), 6), // USDC kept after gas
  maxGasSpend: parseUnits(env('ARB_MAX_GAS_USD', '0.50'), 6), // stop once this much gas is burned
  intervalMs: Number(env('ARB_INTERVAL_MS', '1500')),
  haircut: BigInt(env('ARB_HAIRCUT_PPM', '50')), // leg 2 sells 0.005% less than leg 1 quoted
  gasLimit: 1_200_000n,
  gasEstimate: 700_000n,
  chunk: 40,
};
const LOG = 'arb-trades.log';
const telemetry = createScannerTelemetry({ mode: LIVE ? 'live' : 'watch', router: CFG.router,
  limits: { minProfitUsdc: CFG.minProfit.toString(), maxGasSpendUsdc: CFG.maxGasSpend.toString(),
    intervalMs: CFG.intervalMs, sizesUsdc: CFG.sizes.map(String) } });

const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const WETH = '0x4200000000000000000000000000000000000006';
const MULTICALL = '0xcA11bde05977b3631167028862bE2a173976CA11';
const TOKENS = {
  WETH,
  cbBTC: '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf',
  AERO: '0x940181a94A35A4569E4529A3CDfB74e38FD98631',
  cbETH: '0x2Ae3F1Ec7F1F5012CFEab0185bfc7aa3cf0DEc22',
  USDbC: '0xd9aAEc86B65D86f6A7B5B1b0c42FFA531710b6CA',
  EURC: '0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42',
  VIRTUAL: '0x0b3e328455c4059EEb9e3f84b5543F74E24e7E1b',
  DEGEN: '0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed',
  BRETT: '0x532f27101965dd16442E59d40670FaF5eBB142E4',
};

const v2 = new Interface([
  'function factory() view returns (address)',
  'function getAmountsOut(uint256,address[]) view returns (uint256[])',
  'function swapExactTokensForTokens(uint256,uint256,address[],address,uint256) returns (uint256[])',
]);
const aero = new Interface([
  'function defaultFactory() view returns (address)',
  'function getAmountsOut(uint256,(address from,address to,bool stable,address factory)[]) view returns (uint256[])',
  'function swapExactTokensForTokens(uint256,uint256,(address from,address to,bool stable,address factory)[],address,uint256) returns (uint256[])',
]);
const v3 = new Interface([
  'function factory() view returns (address)',
  'function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountOut,uint160,uint32,uint256)',
  'function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256)',
]);
const cl = new Interface([
  'function factory() view returns (address)',
  'function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,int24 tickSpacing,uint160 sqrtPriceLimitX96)) returns (uint256 amountOut,uint160,uint32,uint256)',
  'function exactInputSingle((address tokenIn,address tokenOut,int24 tickSpacing,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256)',
]);
const AERO_FACTORY = '0x420DD381b31aEf6683db6B902084cB0FFECe40Da';

const v2Venue = (name, router) => ({
  name, target: router, quoter: router,
  quote: (a, b, x) => v2.encodeFunctionData('getAmountsOut', [x, [a, b]]),
  read: (d) => v2.decodeFunctionResult('getAmountsOut', d)[0].at(-1),
  swap: (a, b, x, min, to, dl) => v2.encodeFunctionData('swapExactTokensForTokens', [x, min, [a, b], to, dl]),
});
const aeroVenue = (stable) => {
  const route = (a, b) => [{ from: a, to: b, stable, factory: AERO_FACTORY }];
  const router = '0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43';
  return {
    name: `Aerodrome-${stable ? 'stable' : 'volatile'}`, target: router, quoter: router,
    quote: (a, b, x) => aero.encodeFunctionData('getAmountsOut', [x, route(a, b)]),
    read: (d) => aero.decodeFunctionResult('getAmountsOut', d)[0].at(-1),
    swap: (a, b, x, min, to, dl) => aero.encodeFunctionData('swapExactTokensForTokens', [x, min, route(a, b), to, dl]),
  };
};
const v3Venue = (name, router, quoter, fee) => ({
  name: `${name}-${fee / 10000}%`, target: router, quoter,
  quote: (tokenIn, tokenOut, amountIn) => v3.encodeFunctionData('quoteExactInputSingle', [{ tokenIn, tokenOut, amountIn, fee, sqrtPriceLimitX96: 0n }]),
  read: (d) => v3.decodeFunctionResult('quoteExactInputSingle', d)[0],
  swap: (tokenIn, tokenOut, amountIn, amountOutMinimum, recipient) =>
    v3.encodeFunctionData('exactInputSingle', [{ tokenIn, tokenOut, fee, recipient, amountIn, amountOutMinimum, sqrtPriceLimitX96: 0n }]),
});
const clVenue = (tickSpacing) => ({
  name: `Slipstream-${tickSpacing}`, target: '0xBE6D8f0d05cC4be24d5167a3eF062215bE6D18a5', quoter: '0x254cF9E1E6e233aa1AC962CB9B05b2cfeAaE15b0',
  quote: (tokenIn, tokenOut, amountIn) => cl.encodeFunctionData('quoteExactInputSingle', [{ tokenIn, tokenOut, amountIn, tickSpacing, sqrtPriceLimitX96: 0n }]),
  read: (d) => cl.decodeFunctionResult('quoteExactInputSingle', d)[0],
  swap: (tokenIn, tokenOut, amountIn, amountOutMinimum, recipient, deadline) =>
    cl.encodeFunctionData('exactInputSingle', [{ tokenIn, tokenOut, tickSpacing, recipient, deadline, amountIn, amountOutMinimum, sqrtPriceLimitX96: 0n }]),
});

const VENUES = [
  v2Venue('UniswapV2', '0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24'),
  aeroVenue(false), aeroVenue(true),
  ...[100, 500, 3000, 10000].map((f) => v3Venue('UniswapV3', '0x2626664c2603336E57B271c5C0b26F421741e481', '0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a', f)),
  ...[100, 500, 2500, 10000].map((f) => v3Venue('PancakeV3', '0x678Aa4bF4E210cf2166753e054d5b7c31cc7fa86', '0xB048Bbc1Ee6b733FFfCFb9e9CeF7375518e25997', f)),
  ...[1, 50, 100, 200, 2000].map(clVenue),
];

const ROUTER_ABI = [
  'function admin() view returns (address)',
  'function isOperator(address) view returns (bool)',
  'function aavePool() view returns (address)',
  'function executeGenericArbitrage(address asset,uint256 amount,uint256 minNetProfit,address profitRecipient,(address target,address tokenIn,uint256 amountIn,bytes callData)[] steps)',
  'event FlashArbitrageExecuted(address indexed asset,uint256 amount,uint256 premium,uint256 netProfit,address indexed recipient)',
];

const request = new FetchRequest(CFG.rpc);
request.timeout = 15_000;
const provider = new JsonRpcProvider(request, 8453, { staticNetwork: true, batchMaxCount: 1, pollingInterval: 500 });
const multicall = new Contract(MULTICALL, ['function aggregate3((address target,bool allowFailure,bytes callData)[]) payable returns ((bool success,bytes returnData)[])'], provider);
const router = new Contract(CFG.router, ROUTER_ABI, provider);

const usd = (x) => `$${Number(formatUnits(x, 6)).toFixed(4)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const max = (a, b) => (a > b ? a : b);
const say = (msg) => console.log(`${new Date().toLocaleTimeString()}  ${msg}`);
const record = (msg) => { say(msg); appendFileSync(LOG, `${new Date().toISOString()}  ${msg}\n`); };

// Each job is { venue, from, to, amount }. Returns amounts out, or 0n where the pool cannot quote.
async function quoteAll(jobs, blockTag) {
  const out = [];
  for (let i = 0; i < jobs.length; i += CFG.chunk) {
    const part = jobs.slice(i, i + CFG.chunk);
    const calls = part.map((j) => ({ target: j.venue.quoter, allowFailure: true, callData: j.venue.quote(j.from, j.to, j.amount) }));
    const res = await multicall.aggregate3.staticCall(calls, { blockTag });
    res.forEach((r, k) => {
      try { out.push(r.success && r.returnData !== '0x' ? part[k].venue.read(r.returnData) : 0n); } catch { out.push(0n); }
    });
  }
  return out;
}

async function verifyContracts() {
  if (BigInt(await provider.send('eth_chainId', [])) !== 8453n) throw new Error('RPC is not Base mainnet');
  const erc20 = ['function symbol() view returns (string)'];
  for (const [name, address] of Object.entries({ USDC, ...TOKENS })) {
    const symbol = await new Contract(address, erc20, provider).symbol().catch(() => '?');
    if (symbol !== name) {
      if (name === 'USDC' || name === 'WETH') throw new Error(`${name} address check failed`);
      say(`Skipping ${name}: could not confirm its contract`);
      delete TOKENS[name];
    }
  }
  const seen = new Map();
  const ok = async (v) => {
    const key = v.target + v.quoter;
    if (!seen.has(key)) {
      const factory = async (a) => new Contract(a, v3, provider).factory();
      seen.set(key, v.target === v.quoter
        ? (await provider.getCode(v.target)) !== '0x'
        : await Promise.all([factory(v.target), factory(v.quoter)]).then(([a, b]) => a === b).catch(() => false));
    }
    return seen.get(key);
  };
  const good = [];
  for (const v of VENUES) (await ok(v)) ? good.push(v) : say(`Skipping ${v.name}: router and quoter do not match`);
  return good;
}

async function discover(venues) {
  const jobs = Object.entries(TOKENS).flatMap(([symbol, token]) => venues.map((venue) => ({ symbol, venue, from: USDC, to: token, amount: CFG.sizes[0] })));
  const quotes = await quoteAll(jobs, 'latest');
  const markets = {};
  jobs.forEach((j, i) => { if (quotes[i] > 0n) (markets[j.symbol] ??= []).push(j.venue); });
  for (const s of Object.keys(markets)) if (markets[s].length < 2) delete markets[s];
  return markets;
}

async function scan(markets, premiumBps) {
  const block = await provider.getBlockNumber();
  const leg1 = Object.entries(markets).flatMap(([symbol, vs]) => CFG.sizes.flatMap((size) => vs.map((venue) => ({ symbol, size, venue, from: USDC, to: TOKENS[symbol], amount: size }))));
  const q1 = await quoteAll(leg1, block);

  // Only the best first leg for each token and size can lead to the best round trip.
  const best = new Map();
  leg1.forEach((j, i) => {
    const key = `${j.symbol}:${j.size}`;
    if (q1[i] > (best.get(key)?.out ?? 0n)) best.set(key, { ...j, out: q1[i] });
  });
  const leg2 = [...best.values()].flatMap((b) => {
    const amount = b.out - (b.out * CFG.haircut) / 1_000_000n;
    return markets[b.symbol].filter((v) => v !== b.venue).map((venue) => ({ first: b, venue, from: b.to, to: USDC, amount }));
  });
  const q2 = await quoteAll(leg2, block);

  let top = null;
  leg2.forEach((j, i) => {
    if (!q2[i]) return;
    const gross = q2[i] - j.first.size - (j.first.size * premiumBps + 9999n) / 10_000n;
    if (!top || gross > top.gross) top = { symbol: j.first.symbol, size: j.first.size, buy: j.first.venue, sell: j.venue, mid: j.amount, gross, block };
  });
  return top;
}

async function gasCost(ethPrice) {
  const block = await provider.getBlock('latest');
  const tip = 2_000_000n; // 0.002 gwei
  const maxFee = block.baseFeePerGas * 2n + tip;
  const wei = (block.baseFeePerGas + tip) * CFG.gasEstimate;
  return { tip, maxFee, usdc: (wei * ethPrice * 12n) / (10n ** 18n * 10n) + 1n }; // +20% covers the L1 fee
}

function buildTrade(t, minNet, recipient, premium) {
  const token = TOKENS[t.symbol];
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 60);
  return [USDC, t.size, minNet, recipient, [
    { target: t.buy.target, tokenIn: USDC, amountIn: t.size, callData: t.buy.swap(USDC, token, t.size, t.mid, CFG.router, deadline) },
    { target: t.sell.target, tokenIn: token, amountIn: t.mid, callData: t.sell.swap(token, USDC, t.mid, t.size + premium + minNet, CFG.router, deadline) },
  ]];
}

function askHidden(prompt) {
  if (!process.stdin.isTTY) throw new Error('Run this in an interactive terminal so the password can be typed');
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl.question(prompt, (answer) => { rl.close(); process.stdout.write('\n'); resolve(answer); });
    rl._writeToOutput = () => {};
  });
}

async function unlock() {
  const dir = env('FOUNDRY_DIR', join(homedir(), '.foundry'));
  const json = await readFile(join(dir, 'keystores', CFG.account), 'utf8');
  const wallet = await Wallet.fromEncryptedJson(json, await askHidden(`Password for ${CFG.account}: `));
  const [admin, operator] = await Promise.all([router.admin(), router.isOperator(wallet.address)]);
  if (wallet.address !== admin && !operator) throw new Error(`${wallet.address} is not authorized on the router`);
  return wallet.connect(provider);
}

async function main() {
  say(LIVE ? 'LIVE mode: real transactions will be sent' : 'WATCH mode: nothing will be sent');
  const venues = await verifyContracts();
  const pool = await router.aavePool();
  const premiumBps = await new Contract(pool, ['function FLASHLOAN_PREMIUM_TOTAL() view returns (uint128)'], provider).FLASHLOAN_PREMIUM_TOTAL();
  const markets = await discover(venues);
  if (!Object.keys(markets).length) throw new Error('No token has two working pools; check the RPC');
  say(`Loan fee ${premiumBps} bps. Watching ${Object.entries(markets).map(([s, v]) => `${s} (${v.length})`).join(', ')}`);
  telemetry.markets(markets);

  const wallet = LIVE ? await unlock() : null;
  if (wallet) say(`Signing as ${wallet.address}; profit goes there`);
  const [ethPrice] = (await quoteAll(markets.WETH?.map((venue) => ({ venue, from: WETH, to: USDC, amount: 10n ** 16n })) ?? [], 'latest'))
    .sort((a, b) => (a < b ? 1 : -1)).map((x) => x * 100n);
  if (!ethPrice) throw new Error('Could not price ETH in USDC');

  const cooldown = new Map();
  let burned = 0n, earned = 0n, wait = CFG.intervalMs, scans = 0;
  let bestSeen = null;
  process.on('SIGINT', () => { telemetry.stop(); say(`Stopped after ${scans} scans. Earned ${usd(earned)}, gas ${usd(burned)}`); process.exit(0); });

  for (;;) {
    try {
      const t = await scan(markets, premiumBps);
      const gas = await gasCost(ethPrice);
      scans++;
      telemetry.scan(t, gas, scans);
      wait = CFG.intervalMs;
      if (t) {
        const net = t.gross - gas.usdc;
        const label = `${t.symbol} ${formatUnits(t.size, 6)} USDC  ${t.buy.name} -> ${t.sell.name}  net ${usd(net)}`;
        if (bestSeen === null || net > bestSeen) { bestSeen = net; say(`Best so far: ${label}`); }
        else if (scans % 20 === 0) say(`Scan ${scans}: ${label}`);

        const key = `${t.symbol}:${t.buy.name}:${t.sell.name}`;
        if (net >= CFG.minProfit && (cooldown.get(key) ?? 0) < Date.now()) {
          record(`Opportunity: ${label}`);
          telemetry.opportunity();
          if (wallet) {
            // Demand at least gas + margin, or half the quoted profit if that is higher.
            const minNet = max(gas.usdc + CFG.minProfit, t.gross / 2n);
            const premium = (t.size * premiumBps + 9999n) / 10_000n;
            const tx = await router.connect(wallet).executeGenericArbitrage(...buildTrade(t, minNet, wallet.address, premium),
              { gasLimit: CFG.gasLimit, maxFeePerGas: gas.maxFee, maxPriorityFeePerGas: gas.tip });
            record(`Sent ${tx.hash}`);
            telemetry.sent(tx.hash, t, gas);
            const receipt = await provider.waitForTransaction(tx.hash, 1, 60_000).catch(() => null);
            if (!receipt) telemetry.unresolved(tx.hash);
            if (!receipt) throw Object.assign(new Error(`${tx.hash} is still unconfirmed; check it before restarting`), { fatal: true });
            const cost = (receipt.gasUsed * receipt.gasPrice * ethPrice) / 10n ** 18n + 1n;
            burned += cost;
            if (receipt.status === 1) {
              const event = receipt.logs.map((l) => { try { return router.interface.parseLog(l); } catch { return null; } }).find((e) => e?.name === 'FlashArbitrageExecuted');
              earned += event?.args.netProfit ?? 0n;
              record(`PROFIT ${usd(event?.args.netProfit ?? 0n)}, gas ${usd(cost)}  https://basescan.org/tx/${tx.hash}`);
            } else {
              cooldown.set(key, Date.now() + 30_000);
              record(`Reverted: the price moved first. Gas lost ${usd(cost)}`);
            }
            if (telemetry.enabled) {
              try {
                const telemetryEvent = receipt.logs.filter(l => l.address.toLowerCase() === CFG.router.toLowerCase())
                  .map(l => { try { return router.interface.parseLog(l); } catch { return null; } })
                  .find(e => e?.name === 'FlashArbitrageExecuted');
                telemetry.receipt({hash: tx.hash, receipt, cost, earned, burned,
                  profit: telemetryEvent?.args.netProfit ?? null,
                  readRawReceipt: () => provider.send('eth_getTransactionReceipt', [tx.hash])});
              } catch { /* Optional observation must not affect execution or loss checks. */ }
            }
            if (burned >= CFG.maxGasSpend && burned > earned) throw Object.assign(new Error(`Gas limit reached: spent ${usd(burned)}, earned ${usd(earned)}`), { fatal: true });
          }
        }
      }
    } catch (e) {
      telemetry.error();
      if (e.fatal) throw e;
      if (e.code === 'INSUFFICIENT_FUNDS') throw new Error('The wallet needs more ETH on Base for gas');
      wait = Math.min(wait * 2, 30_000);
      say(`RPC problem (${(e.shortMessage ?? e.message ?? String(e)).slice(0, 100)}); retrying in ${wait / 1000}s`);
    }
    await sleep(wait);
  }
}

main().catch((e) => { telemetry.stop(); console.error(`Stopped: ${e.shortMessage ?? e.message}`); process.exit(1); });
