import { type Address, encodeAbiParameters, type Hex } from "viem";
import { describe, expect, it } from "vitest";

import { profitPairKey } from "../../scripts/lib/profit-venues";

import { fetchLogShards, quoteCachedCycles } from "./monitor-core";
import { candidateIsFresh, parseRpcSettings } from "./monitor-core";
import { takeRouteBatch } from "./monitor-core";
import {
  applyMarketLog,
  type Market,
  type MarketLog,
  type MonitorRoute,
  optimisticCycleRatio,
  refineLoanSize,
  RouteQueue,
  TOPICS,
} from "./monitor-core";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const WETH: Address = "0x4200000000000000000000000000000000000006";
const HASH: Hex = `0x${"ab".repeat(32)}`;
const POOL: Address = "0x0000000000000000000000000000000000000011";
const market: Market = {
  id: "test",
  address: POOL,
  pair: profitPairKey(USDC, WETH),
  token0: WETH,
  token1: USDC,
  decimals0: 18,
  decimals1: 6,
  pool: { kind: "CORE", pool: { venue: "UNISWAP", fee: 500 } },
};
const route: MonitorRoute = {
  id: "roundtrip",
  asset: "USDC",
  tokens: [USDC, WETH, USDC],
  pairs: [market.pair, market.pair],
};
const baseLog: MarketLog = {
  address: POOL,
  topics: [TOPICS.swapV3],
  data: "0x",
  blockNumber: 11n,
  blockHash: HASH,
  logIndex: 2,
};

describe("coalesced event queue", () => {
  it("prioritizes two-swap routes while reserving every fifth batch for triangles", () => {
    const queue = new RouteQueue(2);
    const triangle: MonitorRoute = { ...route, id: "triangle", tokens: [USDC, WETH, POOL, USDC] };
    const indexed = new Map([
      [route.id, route],
      [triangle.id, triangle],
    ]);
    queue.enqueue({ id: triangle.id, latestSeen: 100, block: 10n, hash: HASH, epoch: 1 });
    queue.enqueue({ id: route.id, latestSeen: 200, block: 10n, hash: HASH, epoch: 1 });
    expect(takeRouteBatch(queue, indexed, 1, 0)[0]!.id).toBe(route.id);
    expect(queue.size).toBe(1);
    expect(takeRouteBatch(queue, indexed, 1, 4)[0]!.id).toBe(triangle.id);
    queue.enqueue({ id: triangle.id, latestSeen: 300, block: 11n, hash: HASH, epoch: 1 });
    expect(takeRouteBatch(queue, indexed, 1, 0)[0]!.id).toBe(triangle.id);
  });
  it("keeps the latest state and original waiting time without an unbounded backlog", () => {
    const queue = new RouteQueue(2);
    queue.enqueue({ id: "a", latestSeen: 100, block: 10n, hash: HASH, epoch: 1 });
    expect(queue.enqueue({ id: "a", latestSeen: 130, block: 12n, hash: HASH, epoch: 1 })).toBe(
      true
    );
    queue.enqueue({ id: "a", latestSeen: 140, block: 11n, hash: HASH, epoch: 1 });
    expect(queue.size).toBe(1);
    expect(queue.take(1)[0]).toMatchObject({
      firstSeen: 100,
      latestSeen: 130,
      block: 12n,
      updates: 2,
    });
    expect(queue.size).toBe(0);
  });

  it("clears pending work on a new chain epoch", () => {
    const queue = new RouteQueue(1);
    queue.enqueue({ id: "a", latestSeen: 100, block: 20n, hash: HASH, epoch: 1 });
    queue.clear();
    queue.enqueue({ id: "a", latestSeen: 200, block: 19n, hash: HASH, epoch: 2 });
    expect(queue.take(1)[0]).toMatchObject({ firstSeen: 200, block: 19n, epoch: 2, updates: 1 });
  });
});

describe("ordered market state", () => {
  it("decodes the post-swap CL price from the emitted event", () => {
    const data = encodeAbiParameters(
      [
        { type: "int256" },
        { type: "int256" },
        { type: "uint160" },
        { type: "uint128" },
        { type: "int24" },
      ],
      [1n, -1n, 2n * 2n ** 96n, 100n, 0]
    );
    const update = applyMarketLog(
      market,
      { rate01: 1, block: 10n, logIndex: 9 },
      { ...baseLog, data }
    );
    expect(update.state.rate01).toBe(4);
    expect(update.swap).toBe(true);
  });

  it("does not overwrite newer state with catch-up duplicates or removed logs", () => {
    const previous = { rate01: 4, block: 12n, logIndex: 4 };
    expect(applyMarketLog(market, previous, baseLog).changed).toBe(false);
    expect(
      applyMarketLog(market, previous, { ...baseLog, blockNumber: 12n, logIndex: 4 }).changed
    ).toBe(false);
    expect(
      applyMarketLog(market, previous, { ...baseLog, blockNumber: 13n, removed: true }).state
    ).toBe(previous);
  });

  it("normalizes the stable-pool derivative across 6- and 18-decimal tokens", () => {
    const stable: Market = {
      ...market,
      token0: USDC,
      token1: WETH,
      decimals0: 6,
      decimals1: 18,
      pool: { kind: "CORE", pool: { venue: "AERODROME", stable: true } },
    };
    const log: MarketLog = {
      ...baseLog,
      topics: [TOPICS.syncAero],
      data: encodeAbiParameters(
        [{ type: "uint256" }, { type: "uint256" }],
        [1_000_000n * 10n ** 6n, 1_000_000n * 10n ** 18n]
      ),
    };
    expect(applyMarketLog(stable, undefined, log).state.rate01).toBe(1e12);
  });

  it("allows an inactive CL pool to become tradable on Initialize", () => {
    const log: MarketLog = {
      ...baseLog,
      topics: [TOPICS.initializeV3],
      data: encodeAbiParameters([{ type: "uint160" }, { type: "int24" }], [2n ** 96n, 0]),
    };
    expect(applyMarketLog(market, { rate01: 0, block: 10n, logIndex: 0 }, log).state.rate01).toBe(
      1
    );
  });
});

describe("optimistic screen", () => {
  it("retains an apparent cross-pool edge and never treats unknown state as a negative result", () => {
    const second = {
      ...market,
      id: "other",
      address: "0x0000000000000000000000000000000000000012" as Address,
    };
    const byPair = new Map([[market.pair, [market, second]]]);
    const states = new Map([
      [market.id, { rate01: 1, block: 10n, logIndex: 0 }],
      [second.id, { rate01: 1.01, block: 10n, logIndex: 0 }],
    ]);
    expect(optimisticCycleRatio(route, byPair, states)).toBeCloseTo(1.01);
    expect(optimisticCycleRatio(route, byPair, new Map())).toBe(Infinity);
    expect(
      optimisticCycleRatio(
        route,
        new Map([[market.pair, [market]]]),
        new Map([[market.id, { rate01: 0, block: 10n, logIndex: 0 }]])
      )
    ).toBe(0);
  });
});

describe("adaptive loan sizing", () => {
  it("finds a price-impact optimum beyond the initial probe while respecting the capital bound", async () => {
    const objective = (principal: bigint) => ({
      principal,
      edge: principal * (12500n - principal),
    });
    const evaluated: bigint[] = [];
    const result = await refineLoanSize([objective(1000n)], 25n, 50000n, async (amounts) => {
      evaluated.push(...amounts);
      return amounts.map(objective);
    });
    expect(result.refined).toBe(true);
    expect(Number(result.best!.principal)).toBeGreaterThanOrEqual(6100);
    expect(Number(result.best!.principal)).toBeLessThanOrEqual(6400);
    expect(evaluated.every((x) => x >= 25n && x <= 50000n)).toBe(true);
    expect(new Set(evaluated).size).toBe(evaluated.length);
  });

  it("does no refinement work for a losing probe", async () => {
    let called = false;
    const result = await refineLoanSize([{ principal: 100n, edge: -1n }], 25n, 1000n, async () => {
      called = true;
      return [];
    });
    expect(result.refined).toBe(false);
    expect(called).toBe(false);
  });
});

describe("hot quote cache", () => {
  it("quotes from verified cached pools without repeating factory discovery", async () => {
    const routerA: Address = "0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24";
    const routerB: Address = "0x6BDED42c6DA8FBf0d2bA55B2fa120C5e0c8D7891";
    const options = new Map([
      [
        market.pair,
        [
          {
            kind: "EXTRA" as const,
            route: {
              venue: "Uniswap V2" as const,
              router: routerA,
              path: [USDC, WETH],
              stable: [],
            },
          },
          {
            kind: "EXTRA" as const,
            route: {
              venue: "SushiSwap V2" as const,
              router: routerB,
              path: [USDC, WETH],
              stable: [],
            },
          },
        ],
      ],
    ]);
    let factoryReads = 0;
    const client = {
      multicall: async ({
        contracts,
      }: {
        contracts: Array<{ functionName: string; args: readonly unknown[]; address: Address }>;
      }) =>
        contracts.map((call) => {
          if (call.functionName !== "getAmountsOut") {
            factoryReads++;
            throw new Error("Factory read in hot loop");
          }
          const amount = call.args[0] as bigint,
            path = call.args[1] as Address[];
          const out =
            path[0]!.toLowerCase() === USDC.toLowerCase()
              ? amount * 10n ** 12n
              : (amount * (call.address === routerB ? 101n : 99n)) / (100n * 10n ** 12n);
          return { status: "success" as const, result: [amount, out] };
        }),
    } as unknown as Parameters<typeof quoteCachedCycles>[0];
    const result = await quoteCachedCycles(
      client,
      { uniswapV3Quoter: POOL, uniswapV3Router: POOL },
      [{ tag: "cached", tokens: [USDC, WETH, USDC], principal: 100n * 10n ** 6n }],
      { retries: 0, unavailable: 0 },
      options
    );
    expect(factoryReads).toBe(0);
    expect(result.cycles[0]!.amountOut).toBe(101n * 10n ** 6n);
  });
});

describe("HTTP catch-up shards", () => {
  it("covers every watched address while respecting the provider's ten-address cap", async () => {
    const addresses = Array.from(
      { length: 27 },
      (_, i) => `0x${(i + 1).toString(16).padStart(40, "0")}` as Address
    );
    const requests: Address[][] = [];
    const logs = await fetchLogShards(addresses, async (group) => {
      requests.push(group);
      return group;
    });
    expect(requests.map((group) => group.length)).toEqual([10, 10, 7]);
    expect(logs).toEqual(addresses);
  });

  it("fails the range if any shard is unavailable, so the block cursor cannot skip it", async () => {
    const addresses = Array.from(
      { length: 11 },
      (_, i) => `0x${(i + 1).toString(16).padStart(40, "0")}` as Address
    );
    await expect(
      fetchLogShards(addresses, async (group) => {
        if (group.length === 1) throw new Error("RPC unavailable");
        return group;
      })
    ).rejects.toThrow("RPC unavailable");
  });
});

describe("RPC-only configuration", () => {
  it("loads the allowed RPC settings and ignores signer keys and unrelated environment variables", () => {
    const parsed = parseRpcSettings(
      'PRIVATE_BASE_RPC_HTTP="https://rpc.example.test/base"\nBASE_RPC_WS=wss://stream.example.test/base # endpoint\nPRIVATE_KEY=unrelated\nOTHER=ignored'
    );
    expect(parsed).toEqual({
      PRIVATE_BASE_RPC_HTTP: "https://rpc.example.test/base",
      BASE_RPC_WS: "wss://stream.example.test/base",
    });
    expect(Object.keys(parsed)).not.toContain("PRIVATE_KEY");
  });

  it("ignores malformed values and wrong protocols without evaluating placeholders", () => {
    expect(
      parseRpcSettings(
        "BASE_RPC_HTTP=file:///local\nBASE_RPC_WS=https://wrong.example.test\nPRIVATE_BASE_RPC_HTTP=${MISSING}"
      )
    ).toEqual({});
  });
});

describe("fresh canonical candidate gate", () => {
  const fresh = {
    eventBlock: 10n,
    quoteBlock: 11n,
    eventEpoch: 1,
    currentEpoch: 1,
    eventHash: HASH,
    canonicalEventHash: HASH,
    quoteHash: HASH,
    canonicalQuoteHash: HASH,
    nowUtcMs: 10000,
    quoteUtcMs: 9000,
    eventElapsedMs: 500,
    maxQuoteAgeMs: 3000,
    maxEventAgeMs: 4000,
  };
  it("accepts a fresh quote from the same canonical chain", () => {
    expect(candidateIsFresh(fresh)).toBe(true);
  });
  it("rejects pre-event quotes and either event or quote chain changes", () => {
    expect(candidateIsFresh({ ...fresh, quoteBlock: 9n })).toBe(false);
    expect(candidateIsFresh({ ...fresh, currentEpoch: 2 })).toBe(false);
    expect(candidateIsFresh({ ...fresh, canonicalEventHash: "0x12" })).toBe(false);
    expect(candidateIsFresh({ ...fresh, canonicalQuoteHash: "0x12" })).toBe(false);
  });
  it("rejects stale block data and late event processing independently", () => {
    expect(candidateIsFresh({ ...fresh, nowUtcMs: 13000 })).toBe(false);
    expect(candidateIsFresh({ ...fresh, eventElapsedMs: 5000 })).toBe(false);
  });
});
