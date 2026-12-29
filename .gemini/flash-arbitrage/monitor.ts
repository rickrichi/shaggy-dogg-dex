/** Base swap-driven research worker. Reads, quotes and simulates; never signs or broadcasts. */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import {
  type Abi,
  type Address,
  createPublicClient,
  decodeEventLog,
  decodeFunctionResult,
  encodeFunctionData,
  erc20Abi,
  fallback,
  formatEther,
  formatUnits,
  type Hex,
  http,
  parseAbi,
  parseUnits,
  serializeTransaction,
  toHex,
} from "viem";
import { base } from "viem/chains";

import {
  type ProfitCycle,
  profitCycleSteps,
  profitPairKey,
  type ProfitPool,
  profitPoolLabel,
} from "../../scripts/lib/profit-venues";
import { flashPremium, readAavePremiumBps } from "../../src/lib/amm/flash-routes";
import {
  fetchForensicScanContext,
  quoteClientAtBlock,
} from "../../src/lib/amm/profitability-forensics";

import {
  applyMarketLog,
  candidateIsFresh,
  type DirtyRoute,
  discoverMonitorMarkets,
  fetchLogShards,
  freshPsmOptions,
  type Market,
  type MarketLog,
  type MonitorRoute,
  optimisticCycleRatio,
  parseRpcSettings,
  quoteCachedCycles,
  readSpotStates,
  refineLoanSize,
  RouteQueue,
  type Spot,
  takeRouteBatch,
  TOPICS,
} from "./monitor-core";
import { loadSeed } from "./seed";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(ROOT, "../..");
const args = process.argv.slice(2);
if (args.includes("--help")) {
  console.log(
    "Read-only Base swap monitor\nOptions: --duration-seconds N (0 = continuous), --max-routes N, --probe-usdc 25,1000, --max-borrow-usdc 50000, --min-net-usd 0.01, --status, --stop"
  );
  process.exit(0);
}
if (args.includes("--status")) {
  const latest = JSON.parse(readFileSync(resolve(ROOT, "latest.json"), "utf8")) as {
    output: string;
  };
  if (!resolve(latest.output).startsWith(resolve(ROOT)))
    throw new Error("Status path is outside the monitor directory");
  console.log(readFileSync(resolve(latest.output, "summary.json"), "utf8"));
  process.exit(0);
}
if (args.includes("--stop")) {
  writeFileSync(resolve(ROOT, "STOP"), `Requested at ${new Date().toISOString()}\n`);
  console.log("Stop requested for this .gemini research worker");
  process.exit(0);
}
function option(name: string, defaultValue: string) {
  const i = args.indexOf(name);
  if (i < 0) return defaultValue;
  if (!args[i + 1] || args[i + 1]!.startsWith("--")) throw new Error(`Missing ${name}`);
  return args[i + 1]!;
}
function numeric(name: string, value: number, minimum: number) {
  const parsed = Number(option(name, String(value)));
  if (!Number.isFinite(parsed) || parsed < minimum) throw new Error(`Invalid ${name}`);
  return parsed;
}
const durationSeconds = numeric("--duration-seconds", 0, 0);
const pollMs = numeric("--poll-ms", 2000, 200);
const maxRoutes = Math.floor(numeric("--max-routes", 4, 1));
const maxEventAgeMs = numeric("--max-event-age-ms", 4000, 100);
const maxQuoteAgeMs = numeric("--max-quote-age-ms", 3000, 100);
const maxBorrowUsdc = numeric("--max-borrow-usdc", 50000, 25);
const minNetUsd = numeric("--min-net-usd", 0.01, 0);
const probeUsdc = option("--probe-usdc", "25,1000").split(",").map(Number);
if (probeUsdc.some((x) => !Number.isFinite(x) || x < 25 || x > maxBorrowUsdc))
  throw new Error("Invalid probe sizes");
if (args.includes("--live")) throw new Error("This research worker has no live trading mode");

const {
  path: seedPath,
  seed,
  routes: seedRoutes,
} = loadSeed(
  resolve(REPO, "dogfood-output"),
  resolve(ROOT, "seed.json"),
  option("--seed-scan", "") ? resolve(REPO, option("--seed-scan", "")) : undefined
);
if (
  seed.chainId !== 8453 ||
  seed.router.toLowerCase() !== "0xe0d49ac193c56aa8fc11e90d97e13c80b23d12e5"
)
  throw new Error("Unexpected seed router or chain");
const artifact = JSON.parse(readFileSync(resolve(ROOT, "router-artifact.json"), "utf8")) as {
  abi: Abi;
  deployedBytecode: { object: Hex };
};
const rpcSettings = Object.assign(
  {},
  ...[".env.bot", ".env.private-routing"].map((file) => {
    const path = resolve(REPO, file);
    return existsSync(path) ? parseRpcSettings(readFileSync(path, "utf8")) : {};
  })
) as ReturnType<typeof parseRpcSettings>;
const configuredHttp =
  process.env.BASE_RPC_HTTP ||
  process.env.PRIVATE_BASE_RPC_HTTP ||
  rpcSettings.PRIVATE_BASE_RPC_HTTP ||
  rpcSettings.BASE_RPC_HTTP;
const configuredWs = process.env.BASE_RPC_WS || rpcSettings.BASE_RPC_WS;
let shardLogRequests = false;
const client = createPublicClient({
  chain: base,
  transport: fallback(
    [
      http(configuredHttp || "https://base-rpc.publicnode.com", {
        timeout: 8000,
        retryCount: 0,
      }),
      ...(configuredHttp
        ? [http("https://base-rpc.publicnode.com", { timeout: 8000, retryCount: 0 })]
        : []),
      http("https://base.drpc.org", { timeout: 8000, retryCount: 0 }),
      http("https://mainnet.base.org", { timeout: 8000, retryCount: 0 }),
    ],
    { retryCount: 0 }
  ),
});
// Log catch-up has an independent provider budget from high-volume quoter calls.
const logClient = createPublicClient({
  chain: base,
  transport: fallback(
    [
      http(process.env.BASE_LOG_RPC_HTTP || "https://base-mainnet.public.blastapi.io", {
        timeout: 8000,
        retryCount: 0,
      }),
      http("https://1rpc.io/base", { timeout: 8000, retryCount: 0 }),
      ...(configuredHttp ? [http(configuredHttp, { timeout: 8000, retryCount: 0 })] : []),
    ],
    { retryCount: 0 }
  ),
});
const startedAt = new Date().toISOString();
const clockAnchor = { utc: startedAt, monotonicMs: performance.now() };
const output = resolve(ROOT, "runs", startedAt.replace(/[:.]/g, "-"));
mkdirSync(output, { recursive: true });
const stringify = (v: unknown) =>
  JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x));
const safeError = (e: unknown) => (e instanceof Error ? e.name : "Unknown error");
const eventsPath = resolve(output, "events.jsonl");
function record(event: string, fields: object = {}, consoleOutput = false) {
  const line = stringify({
    at: new Date().toISOString(),
    monotonicMs: performance.now(),
    event,
    ...fields,
  });
  if (existsSync(eventsPath) && statSync(eventsPath).size > 32 * 1024 * 1024)
    renameSync(eventsPath, resolve(output, "events.previous.jsonl"));
  appendFileSync(eventsPath, `${line}\n`);
  if (consoleOutput) console.log(line);
}
function save(name: string, value: unknown) {
  const target = resolve(output, name);
  writeFileSync(`${target}.tmp`, `${stringify(value)}\n`);
  renameSync(`${target}.tmp`, target);
}
const metrics = {
  receivedLogs: 0,
  swapEvents: 0,
  stateUpdates: 0,
  duplicateLogs: 0,
  routesScreened: 0,
  spotFiltered: 0,
  unknownScreens: 0,
  coalesced: 0,
  quoteBatches: 0,
  routesQuoted: 0,
  roundTripsQuoted: 0,
  trianglesQuoted: 0,
  quoteCalls: 0,
  rpcUnavailable: 0,
  positiveQuotes: 0,
  refinements: 0,
  sizesRefined: 0,
  simulations: 0,
  simulationPassed: 0,
  simulationReverted: 0,
  netPositiveSimulations: 0,
  staleResults: 0,
  errors: 0,
  reconnects: 0,
  reorgs: 0,
  catchupRanges: 0,
};
const latencies: number[] = [];
const firstQueuedLatencies: number[] = [];
const roundTripFirstQueued: number[] = [];
const triangleFirstQueued: number[] = [];
const quoteDurations: number[] = [];
const symbol = (address: Address) =>
  address.toLowerCase() === seed.venues.usdc.toLowerCase()
    ? "USDC"
    : address.toLowerCase() === seed.venues.weth.toLowerCase()
      ? "WETH"
      : seed.tokenMetadata.find((t) => t.address.toLowerCase() === address.toLowerCase())?.symbol ||
        address;
const routeLabel = (route: MonitorRoute) => route.tokens.map(symbol).join(" → ");
const routes = new Map<string, MonitorRoute>();
for (const row of seedRoutes) {
  const id = row.tokens.map((a) => a.toLowerCase()).join("/");
  if (
    row.tokens.length < 3 ||
    row.tokens.length > 4 ||
    row.tokens[0]!.toLowerCase() !== row.tokens.at(-1)!.toLowerCase()
  )
    continue;
  const expected = row.asset === "USDC" ? seed.venues.usdc : seed.venues.weth;
  if (row.tokens[0]!.toLowerCase() !== expected.toLowerCase())
    throw new Error("Seed route starts in the wrong borrowed asset");
  routes.set(id, {
    id,
    tokens: row.tokens,
    asset: row.asset,
    pairs: row.tokens.slice(1).map((to, i) => profitPairKey(row.tokens[i]!, to)),
  });
}
if (!routes.size || routes.size > 2000) throw new Error("Invalid seed route count");
const routeIndex = new Map<string, MonitorRoute[]>();
for (const route of routes.values())
  for (const pair of new Set(route.pairs)) {
    if (!routeIndex.has(pair)) routeIndex.set(pair, []);
    routeIndex.get(pair)!.push(route);
  }
const queue = new RouteQueue(routes.size);
let markets: Market[] = [];
let states = new Map<string, Spot>();
let options: ReadonlyMap<string, readonly ProfitPool[]> = new Map();
const marketsByPair = new Map<string, Market[]>();
const marketsByAddress = new Map<string, Market[]>();
let cursor = 0n;
let cursorHash: Hex = "0x";
let lastObservedHead = 0n;
let epoch = 0;
let running = true;
let needsResync = false;
let socket: WebSocket | undefined;
let websocketConnected = false;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let watchStarted = 0;
let admin: Address;
let premiumBps = 5;
let ethUsd = 0;
let usdcUsd = 1;
let errorStreak = 0;
let coolUntil = 0;
const seenLogs = new Set<string>();
const stopPath = resolve(ROOT, "STOP");
const pidPath = resolve(ROOT, "monitor.pid");
process.on("SIGINT", () => {
  running = false;
});
process.on("SIGTERM", () => {
  running = false;
});
const feeAbi = parseAbi([
  "function getL1Fee(bytes) view returns(uint256)",
  "function getOperatorFee(uint256) view returns(uint256)",
]);
const gasOracle: Address = "0x420000000000000000000000000000000000000F";

function distribution(values: number[]) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return {
    samples: sorted.length,
    p50Ms: sorted[Math.floor((sorted.length - 1) * 0.5)],
    p95Ms: sorted[Math.floor((sorted.length - 1) * 0.95)],
    maxMs: sorted.at(-1),
  };
}
function summary() {
  return {
    mode: "READ_ONLY",
    pid: process.pid,
    startedAt,
    updatedAt: new Date().toISOString(),
    seedScan: seedPath,
    clockAnchor,
    rpcSource: configuredHttp ? "EXISTING_PROJECT_CONFIGURATION" : "PUBLIC_FALLBACKS",
    websocketSource: configuredWs ? "EXISTING_PROJECT_CONFIGURATION" : "PUBLIC_FALLBACK",
    router: seed.router,
    watchedMarkets: markets.length,
    watchedAddresses: marketsByAddress.size,
    indexedRoutes: routes.size,
    queueSize: queue.size,
    cursor,
    cursorHash,
    websocketConnected,
    premiumBps,
    metrics,
    eventToQuoteStart: distribution(latencies),
    firstQueuedToQuoteStart: distribution(firstQueuedLatencies),
    roundTripQueueWait: distribution(roundTripFirstQueued),
    triangleQueueWait: distribution(triangleFirstQueued),
    quoteDuration: distribution(quoteDurations),
    limits: {
      probeUsdc,
      minBorrowUsdc: 25,
      maxBorrowUsdc,
      maxEventAgeMs,
      maxQuoteAgeMs,
      maxRoutes,
      minNetUsd,
    },
    broadcasts: 0,
    realizedProfit: null,
    scope:
      "Seeded route universe, optimistic marginal screen, exact pinned quotes and fresh simulations; no guarantee of exhaustive or sub-second coverage",
  };
}
function error(event: string, e: unknown) {
  metrics.errors++;
  errorStreak++;
  const rpc = e as { code?: number; details?: string };
  const details = rpc?.details ?? "";
  const category = /rate|limit reached|too many/i.test(details)
    ? "RATE_LIMIT"
    : /addresses|specify an address/i.test(details)
      ? "ADDRESS_LIMIT"
      : /block not found|header not found/i.test(details)
        ? "BLOCK_UNAVAILABLE"
        : "RPC_OR_TRANSPORT";
  record(event, { error: safeError(e), code: rpc?.code, category, streak: errorStreak }, true);
  if (errorStreak >= 10) {
    coolUntil = performance.now() + 5000;
    errorStreak = 0;
    record("quote_cooldown", { milliseconds: 5000 }, true);
  }
}
function ingest(log: MarketLog, source: "websocket" | "catchup") {
  if (log.removed) {
    needsResync = true;
    return;
  }
  const key = `${log.blockHash}:${log.logIndex}`;
  if (seenLogs.has(key)) {
    metrics.duplicateLogs++;
    return;
  }
  seenLogs.add(key);
  if (seenLogs.size > 20000) seenLogs.delete(seenLogs.values().next().value!);
  const affected = marketsByAddress.get(log.address.toLowerCase());
  if (!affected) return;
  metrics.receivedLogs++;
  const now = performance.now();
  let countedSwap = false;
  for (const market of affected) {
    try {
      const update = applyMarketLog(market, states.get(market.id), log);
      if (!update.changed) continue;
      states.set(market.id, update.state);
      metrics.stateUpdates++;
      if (update.swap && !countedSwap) {
        metrics.swapEvents++;
        countedSwap = true;
      }
      for (const route of routeIndex.get(market.pair) || []) {
        metrics.routesScreened++;
        const ratio = optimisticCycleRatio(route, marketsByPair, states);
        if (ratio !== null && ratio <= 1 + premiumBps / 10000 - 0.00001) {
          metrics.spotFiltered++;
          continue;
        }
        if (ratio === null || !Number.isFinite(ratio)) metrics.unknownScreens++;
        if (log.blockNumber + 50n < lastObservedHead) continue;
        if (
          queue.enqueue({
            id: route.id,
            latestSeen: now,
            block: log.blockNumber,
            hash: log.blockHash,
            epoch,
          })
        )
          metrics.coalesced++;
      }
    } catch (e) {
      error("event_decode_error", e);
      needsResync = true;
    }
  }
  record("market_event", {
    source,
    block: log.blockNumber,
    blockHash: log.blockHash,
    address: log.address,
    logIndex: log.logIndex,
    swap: countedSwap,
    queueSize: queue.size,
  });
}

function connect() {
  if (!running) return;
  socket = new WebSocket(configuredWs || "wss://base-rpc.publicnode.com");
  const ws = socket;
  const subscribe = () => {
    ws.send(
      stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "eth_subscribe",
        params: [
          "logs",
          {
            address: [...marketsByAddress.keys()],
            topics: [Object.values(TOPICS)],
          },
        ],
      })
    );
  };
  ws.onopen = () =>
    ws.send(stringify({ jsonrpc: "2.0", id: 0, method: "eth_chainId", params: [] }));
  ws.onmessage = (event) => {
    try {
      const value = JSON.parse(String(event.data)) as {
        id?: number;
        error?: { code: number; message: string };
        result?: string;
        params?: { result?: Record<string, unknown> };
      };
      if (value.id === 0) {
        if (value.error || value.result !== "0x2105") {
          record("websocket_wrong_chain", {}, true);
          ws.close();
          return;
        }
        subscribe();
        return;
      }
      if (value.id === 1) {
        if (value.error) {
          record("websocket_subscription_error", { code: value.error.code }, true);
          ws.close();
          return;
        }
        websocketConnected = true;
        errorStreak = 0;
        record("websocket_connected", { addresses: marketsByAddress.size }, true);
        return;
      }
      const log = value.params?.result;
      if (!log || !log.blockNumber || !log.blockHash) return;
      ingest(
        {
          address: log.address as Address,
          data: log.data as Hex,
          topics: log.topics as Hex[],
          blockNumber: BigInt(log.blockNumber as string),
          blockHash: log.blockHash as Hex,
          logIndex: Number(BigInt(log.logIndex as string)),
          transactionHash: log.transactionHash as Hex,
          removed: log.removed === true,
        },
        "websocket"
      );
    } catch (e) {
      error("websocket_message_error", e);
    }
  };
  ws.onerror = () => record("websocket_transport_error", {}, true);
  ws.onclose = () => {
    websocketConnected = false;
    if (running) {
      metrics.reconnects++;
      reconnectTimer = setTimeout(connect, 1500);
    }
  };
}

async function resetState() {
  const block = await client.getBlock();
  const pinned = quoteClientAtBlock(client, block.number);
  const coverage = { retries: 0, unavailable: 0 };
  const fresh = await readSpotStates(pinned, markets, block.number, coverage);
  if (coverage.unavailable) throw new Error("Cannot reset state with unresolved RPC failures");
  states = fresh;
  cursor = block.number;
  cursorHash = block.hash;
  lastObservedHead = block.number;
  queue.clear();
  seenLogs.clear();
  epoch++;
  metrics.reorgs++;
  needsResync = false;
  record("state_resynchronized", { block: cursor, epoch }, true);
}
async function catchupLoop() {
  let width = 50n;
  let failures = 0;
  while (running) {
    try {
      if (needsResync) await resetState();
      const head = await logClient.getBlock();
      lastObservedHead = head.number;
      const canonical =
        head.number === cursor ? head : await logClient.getBlock({ blockNumber: cursor });
      if (canonical.hash !== cursorHash) {
        needsResync = true;
        continue;
      }
      if (head.number > cursor) {
        const end = cursor + width > head.number ? head.number : cursor + width;
        const endBlock =
          end === head.number ? head : await logClient.getBlock({ blockNumber: end });
        interface RawLog {
          address: Address;
          topics: Hex[];
          data: Hex;
          blockNumber: Hex;
          blockHash: Hex;
          logIndex: Hex;
          transactionHash: Hex;
          removed: boolean;
        }
        const watched = [...marketsByAddress.keys()] as Address[];
        const fetchLogs = async (address: Address[]) =>
          (await logClient.request({
            method: "eth_getLogs",
            params: [
              {
                address,
                fromBlock: toHex(cursor + 1n),
                toBlock: toHex(end),
                topics: [Object.values(TOPICS)],
              },
            ],
          })) as RawLog[];
        let logs: RawLog[];
        try {
          logs = shardLogRequests
            ? await fetchLogShards(watched, fetchLogs)
            : await fetchLogs(watched);
        } catch (e) {
          const details = (e as { details?: string }).details ?? "";
          if (!shardLogRequests && /maximum.*addresses|specify an address/i.test(details)) {
            shardLogRequests = true;
            record("log_filter_sharding_enabled", { addressesPerRequest: 10 }, true);
            logs = await fetchLogShards(watched, fetchLogs);
          } else throw e;
        }
        const check = await logClient.getBlock({ blockNumber: end });
        if (check.hash !== endBlock.hash) {
          needsResync = true;
          continue;
        }
        logs.sort(
          (a, b) =>
            Number(BigInt(a.blockNumber) - BigInt(b.blockNumber)) ||
            Number(BigInt(a.logIndex) - BigInt(b.logIndex))
        );
        for (const log of logs)
          ingest(
            {
              ...log,
              blockNumber: BigInt(log.blockNumber),
              logIndex: Number(BigInt(log.logIndex)),
            },
            "catchup"
          );
        cursor = end;
        cursorHash = check.hash;
        metrics.catchupRanges++;
      }
      if (width < 50n) width++;
      failures = 0;
    } catch (e) {
      width = width > 1n ? width / 2n : 1n;
      failures++;
      error("catchup_error", e);
    }
    await sleep(Math.min(30000, pollMs * 2 ** Math.min(failures, 4)));
  }
}

interface Row {
  principal: bigint;
  edge: bigint;
  cycle: ProfitCycle<string>;
}
function principalFor(asset: "USDC" | "WETH", notional: number) {
  return asset === "USDC"
    ? parseUnits(String(notional), 6)
    : parseUnits(((notional * usdcUsd) / ethUsd).toFixed(18), 18);
}
async function verifyCandidate(route: MonitorRoute, row: Row, trigger: DirtyRoute) {
  // A positive event quote must survive a fresh head, full router execution and fee floor.
  const context = await fetchForensicScanContext(client, seed.pool, seed.venues);
  const pinned = context.client;
  const asset = route.tokens[0]!;
  const decimals = route.asset === "USDC" ? 6 : 18;
  const uniqueTokens = [...new Set(route.tokens.map((a) => a.toLowerCase()))] as Address[];
  const balances = await pinned.multicall({
    allowFailure: false,
    contracts: uniqueTokens.map((address) => ({
      address,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [seed.router],
    })),
  });
  if (balances.some((x) => x !== 0n)) {
    record("inventory_contamination", { route: routeLabel(route) }, true);
    return;
  }
  const premium = await readAavePremiumBps(pinned, seed.pool);
  const coverage = { retries: 0, unavailable: 0 };
  const currentOptions = await freshPsmOptions(pinned, options, coverage);
  const fresh = await quoteCachedCycles(
    pinned,
    seed.venues,
    [{ tag: route.id, tokens: route.tokens, principal: row.principal }],
    coverage,
    currentOptions
  );
  metrics.quoteCalls += fresh.quoteCalls + coverage.retries;
  metrics.rpcUnavailable += coverage.unavailable;
  const cycle = fresh.cycles[0];
  if (!cycle || cycle.amountOut <= cycle.principal + flashPremium(cycle.principal, premium)) {
    record("candidate_disappeared", { route: routeLabel(route), block: context.blockNumber }, true);
    return;
  }
  const recipientBefore = await pinned.readContract({
    address: asset,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [admin],
  });
  const deadline = context.blockTimestamp + 20n;
  const build = (minimum: bigint) => {
    const steps = profitCycleSteps(
      seed.venues,
      cycle.hops,
      cycle.principal + flashPremium(cycle.principal, premium) + minimum,
      seed.router,
      deadline
    );
    return encodeFunctionData({
      abi: artifact.abi,
      functionName: "executeGenericArbitrage",
      args: [asset, cycle.principal, minimum, admin, steps],
    });
  };
  const simulate = async (data: Hex) => {
    metrics.simulations++;
    const result = (await client.request({
      method: "eth_simulateV1" as never,
      params: [
        {
          blockStateCalls: [
            {
              calls: [
                { from: admin, to: seed.router, data, gas: toHex(8_000_000n) },
                {
                  from: admin,
                  to: asset,
                  data: encodeFunctionData({
                    abi: erc20Abi,
                    functionName: "balanceOf",
                    args: [admin],
                  }),
                },
                {
                  from: admin,
                  to: asset,
                  data: encodeFunctionData({
                    abi: erc20Abi,
                    functionName: "balanceOf",
                    args: [seed.router],
                  }),
                },
              ],
            },
          ],
          validation: false,
          traceTransfers: false,
        },
        toHex(context.blockNumber),
      ] as never,
    })) as unknown as Array<{
      calls: Array<{
        status: Hex;
        gasUsed: Hex;
        returnData: Hex;
        error?: unknown;
        logs: Array<{ address: Address; topics: [Hex, ...Hex[]]; data: Hex }>;
      }>;
    }>;
    const calls = result[0]?.calls;
    if (!calls?.[0]) throw new Error("Simulation response missing");
    if (calls[0].status !== "0x1") {
      metrics.simulationReverted++;
      return { ok: false as const, calls };
    }
    metrics.simulationPassed++;
    const after = decodeFunctionResult({
      abi: erc20Abi,
      functionName: "balanceOf",
      data: calls[1]!.returnData,
    });
    const held = decodeFunctionResult({
      abi: erc20Abi,
      functionName: "balanceOf",
      data: calls[2]!.returnData,
    });
    return {
      ok: true as const,
      calls,
      paid: after - recipientBefore,
      held,
      gas: BigInt(calls[0].gasUsed),
    };
  };
  const firstData = build(0n);
  const first = await simulate(firstData);
  if (!first.ok) {
    record(
      "simulation_reverted",
      { route: routeLabel(route), block: context.blockNumber, result: first.calls[0] },
      true
    );
    return;
  }
  const nonce = await client.getTransactionCount({
    address: admin,
    blockNumber: context.blockNumber,
  });
  const serialized = serializeTransaction(
    {
      chainId: 8453,
      type: "eip1559",
      nonce,
      to: seed.router,
      value: 0n,
      data: firstData,
      gas: (first.gas * 125n) / 100n,
      maxFeePerGas: context.gasPriceWei * 2n,
      maxPriorityFeePerGas: 1_000_000n,
    },
    {
      r: "0x313acb7a94315900fdcd042ef9a4ec781d378326b45eed9c876902d31e5f4386",
      s: "0x2819a4fe08bca3c05e2d77ef123b441c84eda5c7a4f38c197ae20316cf950e42",
      yParity: 0,
    }
  );
  const [l1Fee, operatorFee] = await Promise.all([
    pinned.readContract({
      address: gasOracle,
      abi: feeAbi,
      functionName: "getL1Fee",
      args: [serialized],
    }),
    pinned.readContract({
      address: gasOracle,
      abi: feeAbi,
      functionName: "getOperatorFee",
      args: [first.gas],
    }),
  ]);
  const estimatedFee = first.gas * context.gasPriceWei + l1Fee + operatorFee;
  const bufferedFee =
    ((first.gas * 125n) / 100n) * context.gasPriceWei * 2n + (l1Fee + operatorFee) * 3n;
  const assetUsd = route.asset === "USDC" ? context.usdcUsd : context.ethUsd;
  const minimum =
    parseUnits(
      ((Number(formatEther(bufferedFee)) * context.ethUsd + minNetUsd) / assetUsd).toFixed(
        decimals
      ),
      decimals
    ) + 1n;
  const paidUsd = Number(formatUnits(first.paid, decimals)) * assetUsd;
  const netUsd = paidUsd - Number(formatEther(estimatedFee)) * context.ethUsd;
  const bufferedNetUsd = paidUsd - Number(formatEther(bufferedFee)) * context.ethUsd;
  if (bufferedNetUsd < minNetUsd || first.held !== 0n || first.paid <= 0n) {
    record("candidate_below_fee_floor", { route: routeLabel(route), netUsd, bufferedNetUsd }, true);
    return;
  }
  const tightData = build(minimum);
  const tight = await simulate(tightData);
  const canonical = await client.getBlock({ blockNumber: context.blockNumber });
  const canonicalEvent =
    trigger.block === context.blockNumber
      ? canonical
      : await client.getBlock({ blockNumber: trigger.block });
  const head = await client.getBlock();
  const stale = !candidateIsFresh({
    eventBlock: trigger.block,
    quoteBlock: context.blockNumber,
    eventEpoch: trigger.epoch,
    currentEpoch: epoch,
    eventHash: trigger.hash,
    canonicalEventHash: canonicalEvent.hash,
    quoteHash: context.blockHash,
    canonicalQuoteHash: canonical.hash,
    nowUtcMs: Date.now(),
    quoteUtcMs: Number(context.blockTimestamp) * 1000,
    eventElapsedMs: performance.now() - trigger.latestSeen,
    maxQuoteAgeMs,
    maxEventAgeMs,
  });
  if (stale) metrics.staleResults++;
  const confirmed = tight.ok && !stale && tight.held === 0n && tight.paid >= minimum;
  if (confirmed) metrics.netPositiveSimulations++;
  const evidence = {
    route: routeLabel(route),
    routeId: route.id,
    eventBlock: trigger.block,
    quoteBlock: context.blockNumber,
    quoteHash: context.blockHash,
    head: head.number,
    principal: cycle.principal,
    minimumProfit: minimum,
    estimatedFee,
    bufferedFee,
    paid: first.paid,
    netUsd,
    bufferedNetUsd,
    stale,
    confirmedInSimulation: confirmed,
    data: tightData,
    pools: cycle.hops.map((h) => profitPoolLabel(h.pool)),
    routerEvents: first.calls[0]!.logs.filter(
      (l) => l.address.toLowerCase() === seed.router.toLowerCase()
    ).map((l) => decodeEventLog({ abi: artifact.abi, data: l.data, topics: l.topics })),
    simulation: tight.calls,
    feeMethod:
      "Estimated L2 + pinned L1 data + operator fee; buffered scenario is not a guaranteed future cost bound",
    broadcasts: 0,
  };
  save(`candidate-${Date.now()}.json`, evidence);
  record("candidate_result", evidence, true);
}

async function quoteLoop() {
  while (running) {
    if (!queue.size || performance.now() < coolUntil || needsResync) {
      await sleep(20);
      continue;
    }
    const jobs = takeRouteBatch(queue, routes, maxRoutes, metrics.quoteBatches).filter(
      (job) => job.epoch === epoch
    );
    if (!jobs.length) continue;
    const received = performance.now();
    const active = jobs.filter((job) => {
      if (received - job.latestSeen <= maxEventAgeMs) return true;
      metrics.staleResults++;
      return false;
    });
    if (!active.length) continue;
    for (const job of active) {
      latencies.push(received - job.latestSeen);
      if (latencies.length > 10000) latencies.shift();
      firstQueuedLatencies.push(received - job.firstSeen);
      if (firstQueuedLatencies.length > 10000) firstQueuedLatencies.shift();
      const familyLatencies =
        routes.get(job.id)!.tokens.length === 3 ? roundTripFirstQueued : triangleFirstQueued;
      familyLatencies.push(received - job.firstSeen);
      if (familyLatencies.length > 10000) familyLatencies.shift();
    }
    try {
      const block = await client.getBlock();
      if (active.some((job) => job.block > block.number)) {
        for (const job of active) queue.enqueue(job);
        await sleep(100);
        continue;
      }
      if (Math.abs(Date.now() - Number(block.timestamp) * 1000) > maxQuoteAgeMs)
        throw new Error("RPC head is stale");
      const pinned = quoteClientAtBlock(client, block.number);
      const coverage = { retries: 0, unavailable: 0 };
      const selected = active.map((job) => routes.get(job.id)!);
      const currentOptions = selected.some((r) =>
        r.pairs.some((pair) => options.get(pair)?.some((p) => p.kind === "PSM"))
      )
        ? await freshPsmOptions(pinned, options, coverage)
        : options;
      const seeds = selected.flatMap((route) =>
        probeUsdc.map((notional) => ({
          tag: route.id,
          tokens: route.tokens,
          principal: principalFor(route.asset, notional),
        }))
      );
      const result = await quoteCachedCycles(pinned, seed.venues, seeds, coverage, currentOptions);
      metrics.quoteBatches++;
      metrics.routesQuoted += selected.length;
      metrics.roundTripsQuoted += selected.filter((route) => route.tokens.length === 3).length;
      metrics.trianglesQuoted += selected.filter((route) => route.tokens.length === 4).length;
      metrics.quoteCalls += result.quoteCalls + coverage.retries;
      metrics.rpcUnavailable += coverage.unavailable;
      const elapsed = performance.now() - received;
      quoteDurations.push(elapsed);
      if (quoteDurations.length > 10000) quoteDurations.shift();
      const rows: Row[] = result.cycles.map((cycle) => ({
        cycle,
        principal: cycle.principal,
        edge: cycle.amountOut - cycle.principal - flashPremium(cycle.principal, premiumBps),
      }));
      const positive = rows.filter((r) => r.edge > 0n);
      metrics.positiveQuotes += positive.length;
      record("quote_batch", {
        block: block.number,
        hash: block.hash,
        routes: selected.length,
        completeQuotes: rows.length,
        quoteCalls: result.quoteCalls,
        rpcUnavailable: coverage.unavailable,
        elapsedMs: elapsed,
        minEventAgeMs: Math.min(...active.map((j) => received - j.latestSeen)),
        positive: positive.length,
        bestEdges: rows.map((r) => ({
          route: routeLabel(routes.get(r.cycle.tag)!),
          principal: r.principal,
          edge: r.edge,
        })),
      });
      for (const routeId of new Set(positive.map((r) => r.cycle.tag))) {
        const route = routes.get(routeId)!;
        const trigger = active.find((j) => j.id === routeId)!;
        if (performance.now() - trigger.latestSeen > maxEventAgeMs) {
          metrics.staleResults++;
          continue;
        }
        metrics.refinements++;
        const refined = await refineLoanSize(
          rows.filter((r) => r.cycle.tag === routeId),
          principalFor(route.asset, 25),
          principalFor(route.asset, maxBorrowUsdc),
          async (amounts) => {
            const fine = await quoteCachedCycles(
              pinned,
              seed.venues,
              amounts.map((principal) => ({ tag: routeId, tokens: route.tokens, principal })),
              coverage,
              currentOptions
            );
            metrics.quoteCalls += fine.quoteCalls;
            metrics.sizesRefined += amounts.length;
            return fine.cycles.map((cycle) => ({
              cycle,
              principal: cycle.principal,
              edge: cycle.amountOut - cycle.principal - flashPremium(cycle.principal, premiumBps),
            }));
          }
        );
        record("size_refinement", {
          route: routeLabel(route),
          block: block.number,
          evaluations: refined.evaluations.map((r) => ({ principal: r.principal, edge: r.edge })),
        });
        if (refined.best?.edge && refined.best.edge > 0n)
          await verifyCandidate(route, refined.best, trigger);
      }
      errorStreak = 0;
    } catch (e) {
      error("quote_error", e);
    }
  }
}

async function maintenanceLoop() {
  let lastRefresh = 0;
  while (running) {
    if (
      existsSync(stopPath) ||
      (durationSeconds > 0 && performance.now() - watchStarted >= durationSeconds * 1000)
    ) {
      running = false;
      break;
    }
    if (Date.now() - lastRefresh > 30000) {
      try {
        const context = await fetchForensicScanContext(client, seed.pool, seed.venues);
        premiumBps = await readAavePremiumBps(context.client, seed.pool);
        ethUsd = context.ethUsd;
        usdcUsd = context.usdcUsd;
        const coverage = { retries: 0, unavailable: 0 };
        const refreshed = await readSpotStates(
          context.client,
          markets.filter((m) => m.pool.kind === "PSM"),
          context.blockNumber,
          coverage
        );
        for (const [key, value] of refreshed)
          if ((states.get(key)?.block ?? 0n) <= value.block) states.set(key, value);
        lastRefresh = Date.now();
      } catch (e) {
        error("maintenance_error", e);
      }
    }
    save("summary.json", summary());
    writeFileSync(
      resolve(ROOT, "latest.json"),
      `${stringify({ output, pid: process.pid, updatedAt: new Date().toISOString() })}\n`
    );
    record(
      "heartbeat",
      {
        swaps: metrics.swapEvents,
        screened: metrics.routesScreened,
        batches: metrics.quoteBatches,
        positiveQuotes: metrics.positiveQuotes,
        queueSize: queue.size,
        websocketConnected,
        eventToQuoteStart: distribution(latencies),
        quoteDuration: distribution(quoteDurations),
      },
      true
    );
    await sleep(10000);
  }
}

async function main() {
  if (existsSync(stopPath)) throw new Error("The .gemini monitor STOP file is present");
  if (existsSync(pidPath)) {
    const oldPid = Number(readFileSync(pidPath, "utf8"));
    if (Number.isInteger(oldPid) && oldPid > 0) {
      let alive = false;
      try {
        process.kill(oldPid, 0);
        alive = true;
      } catch {
        /* Prior worker ended. */
      }
      if (alive) throw new Error(`Monitor already running with PID ${oldPid}`);
      unlinkSync(pidPath);
    } else throw new Error("Monitor PID file is invalid");
  }
  writeFileSync(pidPath, String(process.pid), { flag: "wx" });
  const chains = await Promise.all([client.getChainId(), logClient.getChainId()]);
  if (chains.some((chain) => chain !== 8453))
    throw new Error("Quote and log endpoints must both be Base mainnet");
  const context = await fetchForensicScanContext(client, seed.pool, seed.venues);
  ethUsd = context.ethUsd;
  usdcUsd = context.usdcUsd;
  premiumBps = await readAavePremiumBps(context.client, seed.pool);
  const [code, owner, pool] = await Promise.all([
    client.getCode({ address: seed.router, blockNumber: context.blockNumber }),
    context.client.readContract({ address: seed.router, abi: artifact.abi, functionName: "admin" }),
    context.client.readContract({
      address: seed.router,
      abi: artifact.abi,
      functionName: "aavePool",
    }),
  ]);
  if (
    code?.toLowerCase() !== artifact.deployedBytecode.object.toLowerCase() ||
    String(pool).toLowerCase() !== seed.pool.toLowerCase()
  )
    throw new Error("Router identity mismatch");
  admin = owner as Address;
  const decimals = new Map(seed.tokenMetadata.map((t) => [t.address.toLowerCase(), t.decimals]));
  decimals.set(seed.venues.usdc.toLowerCase(), 6);
  decimals.set(seed.venues.weth.toLowerCase(), 18);
  const pairs = [...routeIndex.keys()].map((pair) => pair.split("/") as [Address, Address]);
  const coverage = { retries: 0, unavailable: 0 };
  record("discovering", { pairs: pairs.length, routes: routes.size, seedPath }, true);
  const catalog = await discoverMonitorMarkets(
    context.client,
    seed.venues,
    pairs,
    decimals,
    coverage
  );
  if (!catalog.markets.length || coverage.unavailable)
    throw new Error("Pool catalog discovery is incomplete");
  markets = catalog.markets;
  options = catalog.options;
  for (const market of markets) {
    const address = market.address.toLowerCase();
    if (!marketsByAddress.has(address)) marketsByAddress.set(address, []);
    if (!marketsByPair.has(market.pair)) marketsByPair.set(market.pair, []);
    marketsByAddress.get(address)!.push(market);
    marketsByPair.get(market.pair)!.push(market);
  }
  const block = await client.getBlock();
  states = await readSpotStates(
    quoteClientAtBlock(client, block.number),
    markets,
    block.number,
    coverage
  );
  if (coverage.unavailable) throw new Error("Initial pool states have unresolved RPC failures");
  cursor = block.number;
  cursorHash = block.hash;
  lastObservedHead = block.number;
  save("catalog.json", {
    chainId: 8453,
    block: block.number,
    hash: block.hash,
    markets,
    routes: [...routes.values()],
    stateUnavailable: [...states.values()].filter((s) => s.rate01 === null).length,
  });
  watchStarted = performance.now();
  record(
    "watch_started",
    {
      markets: markets.length,
      addresses: marketsByAddress.size,
      routes: routes.size,
      block: cursor,
      unknownSpots: [...states.values()].filter((s) => s.rate01 === null).length,
      output,
      durationSeconds,
    },
    true
  );
  connect();
  await Promise.all([catchupLoop(), quoteLoop(), maintenanceLoop()]);
}
main()
  .catch((e) => {
    error("fatal", e);
    running = false;
    process.exitCode = 1;
  })
  .finally(() => {
    running = false;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    socket?.close();
    save("summary.json", { ...summary(), stoppedAt: new Date().toISOString() });
    if (existsSync(pidPath) && readFileSync(pidPath, "utf8") === String(process.pid))
      unlinkSync(pidPath);
    record("stopped", { output, metrics }, true);
  });
