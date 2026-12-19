import { type Address, decodeFunctionData, getAddress, zeroAddress } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  AERODROME_CL_SWAP_ROUTER_ABI,
  AERODROME_ROUTER_ABI,
  UNISWAP_V3_SWAP_ROUTER_02_ABI,
} from "@/config/abis";

import {
  clearPoolCache,
  type CycleHop,
  type CyclePool,
  poolLabel,
  quoteVenueCycles,
  stepInput,
  venueCycleSteps,
} from "./venue-cycles";

import type { BotQuoteVenues } from "./bot-market-snapshot";

const addr = (n: number) => getAddress(`0x${n.toString(16).padStart(40, "0")}`);
const A = addr(0xa1); // borrowed asset, 6 decimals (USDC-like)
const B = addr(0xb2); // 18 decimals, 1 B = 2,000 A
const C = addr(0xc3); // 8 decimals, 1 C = 40,000 A
const UNI_QUOTER = addr(0x11);
const UNI_ROUTER = addr(0x12);
const UNI_FACTORY = addr(0x13);
const CL_QUOTER = addr(0x21);
const CL_ROUTER = addr(0x22);
const CL_FACTORY = addr(0x23);
const AERO_ROUTER = addr(0x31);
const AERO_FACTORY = addr(0x32);
const SELF = addr(0x99);

const venues: BotQuoteVenues = {
  weth: B,
  usdc: A,
  candidates: [{ symbol: "C", address: C, decimals: 8 }],
  uniswapV3Quoter: UNI_QUOTER,
  uniswapV3Router: UNI_ROUTER,
  uniswapV3Factory: UNI_FACTORY,
  aerodromeRouter: AERO_ROUTER,
  aerodromeFactory: AERO_FACTORY,
  aerodromeCl: {
    quoter: CL_QUOTER,
    router: CL_ROUTER,
    tickSpacings: [1, 100],
    factory: CL_FACTORY,
  },
};

/** Value of one base unit of each token in A base units ×1e12, so every token prices exactly. */
const VALUE: Record<string, bigint> = {
  [A]: 1_000_000_000_000n,
  [B]: 2_000n * 1_000_000n, // 2,000 A per 1e18 wei, ×1e12 / 1e18 × 1e6
  [C]: 40_000n * 1_000_000n * 10_000n, // 40,000 A per 1e8 units
};
const key = (p: CyclePool) =>
  p.venue === "UNISWAP"
    ? `u${p.fee}`
    : p.venue === "AERODROME_CL"
      ? `c${p.tickSpacing}`
      : p.stable
        ? "s"
        : "v";
const pairOf = (a: Address, b: Address) => [a, b].sort().join("/");

/**
 * Pools that exist, with fee (ppm), depth (in A base units) and a price bias (ppm) applied when
 * swapping `from` → `to` in the listed direction (the reverse direction gets the inverse bias).
 */
interface Pool {
  readonly fee: bigint;
  readonly depth: bigint;
  readonly bias: { readonly from: Address; readonly ppm: bigint };
}
const POOLS: Record<string, Record<string, Pool>> = {
  [pairOf(A, B)]: {
    u500: { fee: 500n, depth: 5_000_000_000_000n, bias: { from: A, ppm: 0n } },
    u3000: { fee: 3000n, depth: 9_000_000_000_000n, bias: { from: A, ppm: 0n } },
    c100: { fee: 200n, depth: 3_000_000_000_000n, bias: { from: A, ppm: 1_500n } },
    v: { fee: 3000n, depth: 800_000_000_000n, bias: { from: B, ppm: 4_000n } },
  },
  [pairOf(B, C)]: {
    u500: { fee: 500n, depth: 2_000_000_000_000n, bias: { from: B, ppm: 0n } },
    c100: { fee: 400n, depth: 400_000_000_000n, bias: { from: B, ppm: 9_000n } },
  },
  [pairOf(A, C)]: {
    u3000: { fee: 3000n, depth: 1_000_000_000_000n, bias: { from: C, ppm: 2_000n } },
    v: { fee: 3000n, depth: 300_000_000_000n, bias: { from: C, ppm: 6_000n } },
    s: { fee: 500n, depth: 50_000_000_000n, bias: { from: A, ppm: 0n } },
  },
};

/** Monotone constant-product-like output with fee, bias and price impact. */
function out(from: Address, to: Address, pk: string, amountIn: bigint): bigint | null {
  const pool = POOLS[pairOf(from, to)]?.[pk];
  if (!pool) return null;
  const valueIn = (amountIn * VALUE[from]!) / 1_000_000_000_000n; // in A base units
  const biased =
    pool.bias.from === from
      ? (valueIn * (1_000_000n + pool.bias.ppm)) / 1_000_000n
      : (valueIn * 1_000_000n) / (1_000_000n + pool.bias.ppm);
  const afterFee = (biased * (1_000_000n - pool.fee)) / 1_000_000n;
  const afterImpact = (afterFee * pool.depth) / (pool.depth + afterFee);
  return (afterImpact * 1_000_000_000_000n) / VALUE[to]!;
}

interface Call {
  address: Address;
  functionName: string;
  args: readonly unknown[];
}
function modelClient(opts: { failDiscovery?: boolean } = {}) {
  const multicall = vi.fn(async ({ contracts }: { contracts: Call[] }) =>
    contracts.map((call) => {
      const fail = { status: "failure" as const, error: new Error("execution reverted") };
      if (call.functionName === "factory")
        return { status: "success" as const, result: CL_FACTORY };
      if (call.functionName === "getPool") {
        if (opts.failDiscovery) return fail;
        const [a, b, x] = call.args as [Address, Address, number | boolean];
        const pk =
          call.address === UNI_FACTORY
            ? `u${x as number}`
            : call.address === CL_FACTORY
              ? `c${x as number}`
              : x
                ? "s"
                : "v";
        const exists = !!POOLS[pairOf(a, b)]?.[pk];
        return { status: "success" as const, result: exists ? addr(0x5000) : zeroAddress };
      }
      if (call.functionName === "getAmountsOut") {
        const [amountIn, routes] = call.args as [
          bigint,
          Array<{ from: Address; to: Address; stable: boolean }>,
        ];
        const r = routes[0]!;
        const o = out(r.from, r.to, r.stable ? "s" : "v", amountIn);
        return o === null ? fail : { status: "success" as const, result: [amountIn, o] };
      }
      const p = call.args[0] as {
        tokenIn: Address;
        tokenOut: Address;
        amountIn: bigint;
        fee?: number;
        tickSpacing?: number;
      };
      const pk = call.address === UNI_QUOTER ? `u${p.fee}` : `c${p.tickSpacing}`;
      const o = out(p.tokenIn, p.tokenOut, pk, p.amountIn);
      return o === null ? fail : { status: "success" as const, result: [o, 0n, 0, 0n] };
    })
  );
  return { multicall };
}

const ALL_POOLS: CyclePool[] = [
  ...[100, 500, 3000, 10000].map((fee) => ({ venue: "UNISWAP" as const, fee })),
  ...[1, 100].map((tickSpacing) => ({ venue: "AERODROME_CL" as const, tickSpacing })),
  { venue: "AERODROME", stable: false },
  { venue: "AERODROME", stable: true },
];

/** Independent brute force over every pool sequence, with the executor's buffer rules. */
function bruteForce(tokens: Address[], principal: bigint): bigint | null {
  let best: bigint | null = null;
  const walk = (leg: number, amount: bigint, prev: CyclePool | null, used: string[]) => {
    if (leg === tokens.length - 1) {
      if (best === null || amount > best) best = amount;
      return;
    }
    const from = tokens[leg]!,
      to = tokens[leg + 1]!;
    for (const pool of ALL_POOLS) {
      const id = `${pairOf(from, to)}:${key(pool)}`;
      if (used.includes(id)) continue;
      const input =
        prev === null
          ? amount
          : prev.venue === "UNISWAP" && pool.venue === "UNISWAP"
            ? amount
            : stepInput(amount);
      const o = out(from, to, key(pool), input);
      if (o !== null && o > 0n) walk(leg + 1, o, pool, [...used, id]);
    }
  };
  walk(0, principal, null, []);
  return best;
}

beforeEach(() => clearPoolCache());

describe("venue cycle search", () => {
  it("matches an exhaustive search over every pool sequence, at several sizes", async () => {
    const shapes = [
      [A, B, A],
      [A, C, A],
      [A, B, C, A],
      [A, C, B, A],
    ];
    const sizes = [1_000_000_000n, 25_000_000_000n, 250_000_000_000n, 2_000_000_000_000n];
    const seeds = shapes.flatMap((tokens, s) =>
      sizes.map((principal) => ({ tag: `${s}:${principal}`, principal, tokens }))
    );
    const { cycles } = await quoteVenueCycles(modelClient() as never, venues, seeds, {
      retries: 0,
      unavailable: 0,
    });
    expect(cycles).toHaveLength(seeds.length);
    for (const c of cycles) {
      expect(c.amountOut).toBe(bruteForce([...c.tokens], c.principal));
      // The chain is self-consistent: each hop's input follows from the previous output.
      c.hops.forEach((h, i) => {
        const prev = c.hops[i - 1];
        const expected = !prev
          ? c.principal
          : prev.pool.venue === "UNISWAP" && h.pool.venue === "UNISWAP"
            ? prev.amountOut
            : stepInput(prev.amountOut);
        expect(h.amountIn).toBe(expected);
        expect(h.amountOut).toBe(out(h.from, h.to, key(h.pool), h.amountIn));
      });
    }
    // The model's best routes really do mix venues.
    const venuesUsed = new Set(cycles.flatMap((c) => c.hops.map((h) => h.pool.venue)));
    expect(venuesUsed).toEqual(new Set(["UNISWAP", "AERODROME_CL", "AERODROME"]));
  });

  it("never trades one pool twice on a round trip", async () => {
    const { cycles } = await quoteVenueCycles(
      modelClient() as never,
      venues,
      [{ tag: 0, principal: 25_000_000_000n, tokens: [A, B, A] }],
      { retries: 0, unavailable: 0 }
    );
    const [first, second] = cycles[0]!.hops;
    expect(key(first!.pool)).not.toBe(key(second!.pool));
  });

  it("quotes only pools the factories report, and caches discovery", async () => {
    const client = modelClient();
    const seed = [{ tag: 0, principal: 25_000_000_000n, tokens: [A, C, A] }];
    await quoteVenueCycles(client as never, venues, seed, { retries: 0, unavailable: 0 });
    const calls = client.multicall.mock.calls.flatMap(([a]) => a.contracts);
    const quotes = calls.filter(
      (c) => c.functionName !== "getPool" && c.functionName !== "factory"
    );
    // A/C has u3000, volatile and stable pools only: nothing else is quoted.
    expect(quotes.every((c) => c.address !== CL_QUOTER)).toBe(true);
    expect(
      quotes
        .filter((c) => c.address === UNI_QUOTER)
        .every((c) => (c.args[0] as { fee: number }).fee === 3000)
    ).toBe(true);
    const discovery = calls.filter((c) => c.functionName === "getPool").length;
    expect(discovery).toBe(ALL_POOLS.length);
    client.multicall.mockClear();
    await quoteVenueCycles(client as never, venues, seed, { retries: 0, unavailable: 0 });
    const again = client.multicall.mock.calls.flatMap(([a]) => a.contracts);
    expect(again.some((c) => c.functionName === "getPool")).toBe(false);
  });

  it("quotes every pool blind when discovery fails, and does not cache the failure", async () => {
    const client = modelClient({ failDiscovery: true });
    const seed = [{ tag: 0, principal: 25_000_000_000n, tokens: [A, B, A] }];
    const { cycles } = await quoteVenueCycles(client as never, venues, seed, {
      retries: 0,
      unavailable: 0,
    });
    expect(cycles[0]!.amountOut).toBe(bruteForce([A, B, A], 25_000_000_000n));
    client.multicall.mockClear();
    await quoteVenueCycles(client as never, venues, seed, { retries: 0, unavailable: 0 });
    const again = client.multicall.mock.calls.flatMap(([a]) => a.contracts);
    expect(again.some((c) => c.functionName === "getPool")).toBe(true);
  });

  it("skips seeds that do not return to the borrowed asset", async () => {
    const { cycles } = await quoteVenueCycles(
      modelClient() as never,
      venues,
      [{ tag: 0, principal: 1_000_000n, tokens: [A, B, C] }],
      { retries: 0, unavailable: 0 }
    );
    expect(cycles).toEqual([]);
  });
});

describe("venue cycle steps", () => {
  const hop = (
    from: Address,
    to: Address,
    pool: CyclePool,
    amountIn: bigint,
    amountOut: bigint
  ): CycleHop => ({ from, to, pool, amountIn, amountOut });

  it("runs consecutive Uniswap hops as one path and chains each step's minimum to the next input", () => {
    const hops = [
      hop(A, B, { venue: "UNISWAP", fee: 500 }, 1000n, 5n * 10n ** 17n),
      hop(B, C, { venue: "UNISWAP", fee: 3000 }, 5n * 10n ** 17n, 2_500_000n),
      hop(C, A, { venue: "AERODROME_CL", tickSpacing: 100 }, stepInput(2_500_000n), 1010n),
    ];
    const steps = venueCycleSteps(venues, hops, 1001n, SELF, 777n);
    expect(steps).toHaveLength(2);
    expect(steps[0]!.target).toBe(UNI_ROUTER);
    expect(steps[0]!.tokenIn).toBe(A);
    expect(steps[0]!.amountIn).toBe(1000n);
    const uni = decodeFunctionData({
      abi: UNISWAP_V3_SWAP_ROUTER_02_ABI,
      data: steps[0]!.callData,
    });
    const p = (
      uni.args as unknown as [{ path: string; recipient: Address; amountOutMinimum: bigint }]
    )[0];
    expect(p.recipient).toBe(SELF);
    expect(p.amountOutMinimum).toBe(stepInput(2_500_000n));
    expect(p.path.toLowerCase()).toBe(`${A}0001f4${B.slice(2)}000bb8${C.slice(2)}`.toLowerCase());
    expect(steps[1]!.target).toBe(CL_ROUTER);
    expect(steps[1]!.amountIn).toBe(stepInput(2_500_000n));
    const cl = decodeFunctionData({ abi: AERODROME_CL_SWAP_ROUTER_ABI, data: steps[1]!.callData });
    const q = (
      cl.args as unknown as [
        { tickSpacing: number; recipient: Address; amountOutMinimum: bigint; deadline: bigint },
      ]
    )[0];
    expect(q.tickSpacing).toBe(100);
    expect(q.recipient).toBe(SELF);
    expect(q.amountOutMinimum).toBe(1001n);
    expect(q.deadline).toBe(777n);
  });

  it("encodes Aerodrome stable and volatile pools as quoted", () => {
    const hops = [
      hop(A, C, { venue: "AERODROME", stable: true }, 1000n, 2000n),
      hop(C, A, { venue: "AERODROME", stable: false }, stepInput(2000n), 1005n),
    ];
    const steps = venueCycleSteps(venues, hops, 1001n, SELF, 9n);
    expect(steps).toHaveLength(2);
    const decoded = steps.map(
      (s) =>
        decodeFunctionData({ abi: AERODROME_ROUTER_ABI, data: s.callData }).args as unknown as [
          bigint,
          bigint,
          Array<{ stable: boolean; factory: Address }>,
          Address,
          bigint,
        ]
    );
    expect(decoded.map((d) => d[2][0]!.stable)).toEqual([true, false]);
    expect(decoded.map((d) => d[1])).toEqual([stepInput(2000n), 1001n]);
    expect(decoded.every((d) => d[2][0]!.factory === AERO_FACTORY && d[3] === SELF)).toBe(true);
  });

  it("labels each pool by venue", () => {
    expect(poolLabel({ venue: "UNISWAP", fee: 500 })).toBe("Uniswap V3 0.05%");
    expect(poolLabel({ venue: "AERODROME_CL", tickSpacing: 100 })).toBe("Aerodrome CL ts100");
    expect(poolLabel({ venue: "AERODROME", stable: true })).toBe("Aerodrome stable");
    expect(poolLabel({ venue: "AERODROME", stable: false })).toBe("Aerodrome volatile");
  });
});
