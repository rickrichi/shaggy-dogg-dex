import { type Address, zeroAddress } from "viem";
import { beforeEach, describe, expect, it } from "vitest";

import { BASE_V2_VENUES, UNISWAP_V2 } from "../../src/config/contracts";
import { clearPoolCache, type CycleVenues } from "../../src/lib/amm/venue-cycles";

import { quoteProfitCycles } from "./profit-venues";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const WETH: Address = "0x4200000000000000000000000000000000000006";
const USDS: Address = "0x820C137fa70C8691f0e44Dc420a5e53c168921Dc";
const SUSDS: Address = "0x5875eEE11Cf8398102FdAd704C9E96607675467a";
const PSM: Address = "0x1601843c5E9bC251A3272907010AFa41Fa18347E";
const venues: CycleVenues = {
  uniswapV3Quoter: "0x0000000000000000000000000000000000000011",
  uniswapV3Router: "0x0000000000000000000000000000000000000012",
  uniswapV3Factory: "0x0000000000000000000000000000000000000013",
};

// Two distinct constant-product venues with intentionally different prices. Quotes
// use reserves and actual input units: USDC has 6 decimals, WETH has 18.
function market(twoVenues: boolean) {
  const markets = [
    { ...UNISWAP_V2[8453]!, usd: 1_000_000n * 10n ** 6n, eth: 1_000n * 10n ** 18n },
    ...(twoVenues
      ? [
          {
            ...BASE_V2_VENUES["SushiSwap V2"],
            usd: 1_200_000n * 10n ** 6n,
            eth: 1_000n * 10n ** 18n,
          },
        ]
      : []),
  ];
  const seenInputs: bigint[] = [];
  const client = {
    multicall: async ({
      contracts,
    }: {
      contracts: Array<{ address: Address; functionName: string; args: readonly unknown[] }>;
    }) =>
      contracts.map((call) => {
        if (call.functionName === "getPair" || call.functionName === "getPool") {
          const venue = markets.find((v) => v.factory.toLowerCase() === call.address.toLowerCase());
          return { status: "success" as const, result: venue ? venue.router : zeroAddress };
        }
        const venue = markets.find((v) => v.router.toLowerCase() === call.address.toLowerCase());
        if (!venue || call.functionName !== "getAmountsOut") throw new Error("Unexpected quote");
        const amount = call.args[0] as bigint;
        const path = call.args[1] as Address[];
        const forward = path[0]!.toLowerCase() === USDC.toLowerCase();
        const reserveIn = forward ? venue.usd : venue.eth;
        const reserveOut = forward ? venue.eth : venue.usd;
        const out = (amount * 997n * reserveOut) / (reserveIn * 1000n + amount * 997n);
        if (!forward) seenInputs.push(amount);
        return { status: "success" as const, result: [amount, out] };
      }),
  };
  return { client: client as unknown as Parameters<typeof quoteProfitCycles>[0], seenInputs };
}

function psmMarket(usdcLiquidity: bigint) {
  const client = {
    multicall: async ({
      contracts,
    }: {
      contracts: Array<{ address: Address; functionName: string; args: readonly unknown[] }>;
    }) =>
      contracts.map((call) => {
        const getters: Record<string, Address> = {
          usdc: USDC,
          usds: USDS,
          susds: SUSDS,
          pocket: PSM,
        };
        if (getters[call.functionName])
          return { status: "success", result: getters[call.functionName] };
        if (call.functionName === "balanceOf")
          return {
            status: "success",
            result: call.address.toLowerCase() === USDC.toLowerCase() ? usdcLiquidity : 10n ** 30n,
          };
        if (call.functionName === "getPair" || call.functionName === "getPool")
          return {
            status: "success",
            result:
              call.address.toLowerCase() === UNISWAP_V2[8453]!.factory.toLowerCase()
                ? UNISWAP_V2[8453]!.router
                : zeroAddress,
          };
        if (call.functionName === "previewSwapExactIn")
          return {
            status: "success",
            result:
              (call.args[0] as string).toLowerCase() === USDC.toLowerCase()
                ? (call.args[2] as bigint) * 10n ** 12n
                : (call.args[2] as bigint) / 10n ** 12n,
          };
        if (call.functionName === "getAmountsOut") {
          const amount = call.args[0] as bigint,
            path = call.args[1] as Address[];
          const out =
            path[0]!.toLowerCase() === USDC.toLowerCase()
              ? (amount * 101n * 10n ** 12n) / 100n
              : (amount * 99n) / (100n * 10n ** 12n);
          return { status: "success", result: [amount, out] };
        }
        throw new Error("Unexpected PSM fixture call");
      }),
  };
  return client as unknown as Parameters<typeof quoteProfitCycles>[0];
}

describe("expanded profit search", () => {
  beforeEach(clearPoolCache);

  it("rejects a round trip that would reuse the same pool", async () => {
    const { client } = market(false);
    const result = await quoteProfitCycles(
      client,
      venues,
      [{ tag: "single", principal: 100n * 10n ** 6n, tokens: [USDC, WETH, USDC] }],
      { retries: 0, unavailable: 0 }
    );
    expect(result.cycles).toHaveLength(0);
  });

  it("passes the actual intermediate token units between different venues", async () => {
    const { client, seenInputs } = market(true);
    const principal = 100n * 10n ** 6n;
    const result = await quoteProfitCycles(
      client,
      venues,
      [{ tag: "gap", principal, tokens: [USDC, WETH, USDC] }],
      { retries: 0, unavailable: 0 }
    );
    expect(result.cycles).toHaveLength(1);
    const cycle = result.cycles[0]!;
    expect(cycle.amountOut).toBeGreaterThan(119n * 10n ** 6n);
    expect(cycle.amountOut).toBeLessThan(120n * 10n ** 6n);
    expect(cycle.hops[0]!.amountOut).toBe(cycle.hops[1]!.amountIn);
    expect(seenInputs).toContain(cycle.hops[0]!.amountOut);
    expect(cycle.hops[0]!.pool.kind).toBe("EXTRA");
    expect(cycle.hops[1]!.pool.kind).toBe("EXTRA");
  });

  it("finds a DEX discount that can be converted through a liquid PSM", async () => {
    const result = await quoteProfitCycles(
      psmMarket(1_000_000n * 10n ** 6n),
      venues,
      [{ tag: "peg", principal: 100n * 10n ** 6n, tokens: [USDC, USDS, USDC] }],
      { retries: 0, unavailable: 0 },
      true
    );
    expect(result.cycles[0]!.amountOut).toBe(101n * 10n ** 6n);
    expect(result.cycles[0]!.hops[1]!.pool.kind).toBe("PSM");
  });

  it("rejects an attractive PSM preview when there is insufficient output inventory", async () => {
    const result = await quoteProfitCycles(
      psmMarket(100n * 10n ** 6n),
      venues,
      [{ tag: "empty", principal: 100n * 10n ** 6n, tokens: [USDC, USDS, USDC] }],
      { retries: 0, unavailable: 0 },
      true
    );
    expect(result.cycles[0]!.amountOut).toBeLessThanOrEqual(100n * 10n ** 6n);
  });
});
