import { type Address, type Hex } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { LAUNCHPAD_ARTIFACTS } from "@/lib/launchpad/artifacts";

import {
  CHAINLINK_FEEDS,
  checkTrade,
  gasProblem,
  type GuardClient,
  marketProblem,
  runsBuild,
} from "./trade-guards";

const NOW = Math.floor(Date.now() / 1000);
const round = (answer: bigint, updatedAgo = 60, startedAgo = 90_000) =>
  [10n, answer, BigInt(NOW - startedAgo), BigInt(NOW - updatedAgo), 10n] as const;
const ETH = round(156_000_000_000n);
const USDC = round(99_980_000n);
const UP = round(0n);

const WALLET = "0x9dC0a2E92cC1f08050D2c5F560A45229CcF47C98" as Address;
const OTHER = "0x00000000000000000000000000000000000000aa" as Address;
const POOL = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5" as Address;
const creationCode = LAUNCHPAD_ARTIFACTS.AtomicFlashArbitrageRouter.bytecode as Hex;
// Runtime code: from the second free-memory prologue on, as the constructor returns it.
const runtime = `0x${creationCode.slice(creationCode.indexOf("60806040", 20))}` as Hex;
const router = { address: OTHER, aavePool: POOL, creationCode };

describe("marketProblem", () => {
  const check = (over: Partial<Parameters<typeof marketProblem>[0]>) =>
    marketProblem({ eth: ETH, usdc: USDC, sequencer: UP, ...over }, 5_400, NOW);
  it("passes fresh prices with the sequencer up, and chains without a sequencer", () => {
    expect(check({})).toBeNull();
    expect(check({ sequencer: undefined })).toBeNull();
  });
  it.each([
    [{ eth: round(156_000_000_000n, 5_401) }, /ETH price is stale/],
    [{ eth: round(0n) }, /ETH price is stale/],
    [{ usdc: round(99_980_000n, 90_001) }, /USDC price is stale/],
    [{ usdc: round(94_900_000n) }, /USDC is at \$0\.949/],
    [{ sequencer: round(1n) }, /sequencer is down/],
    [{ sequencer: round(0n, 60, 3_000) }, /restarted less than an hour ago/],
  ])("holds on %#", (over, reason) => {
    expect(check(over)).toMatch(reason);
  });
});

describe("runsBuild", () => {
  it("accepts the build even when only the compiler metadata differs", () => {
    expect(runsBuild(runtime, creationCode)).toBe(true);
    // The metadata's hash sits just before its 11-byte version and length suffix.
    const at = runtime.length - 40;
    const flipped = runtime[at] === "0" ? "1" : "0";
    const comments = `${runtime.slice(0, at)}${flipped}${runtime.slice(at + 1)}` as Hex;
    expect(runsBuild(comments, creationCode)).toBe(true);
  });
  it("rejects changed instructions, a fragment, and an empty address", () => {
    const changed = `${runtime.slice(0, 600)}${runtime[600] === "0" ? "1" : "0"}${runtime.slice(601)}`;
    expect(runsBuild(changed as Hex, creationCode)).toBe(false);
    expect(runsBuild(`0x${runtime.slice(-400)}`, creationCode)).toBe(false);
    expect(runsBuild(undefined, creationCode)).toBe(false);
  });
});

describe("checkTrade", () => {
  const chain = {
    code: runtime as Hex | undefined,
    pool: POOL,
    admin: WALLET,
    operator: false,
    prices: [ETH, USDC, UP] as unknown[],
  };
  const client = {
    multicall: vi.fn(async (o: { allowFailure: boolean }) =>
      o.allowFailure
        ? [{ result: chain.pool }, { result: chain.admin }, { result: chain.operator }]
        : chain.prices
    ),
    getCode: vi.fn(async () => chain.code),
    getBalance: vi.fn(async () => 5n),
  };
  const check = (withRouter = true) =>
    checkTrade(
      client as unknown as GuardClient,
      CHAINLINK_FEEDS[8453],
      WALLET,
      withRouter ? router : undefined
    );
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(chain, {
      code: runtime,
      pool: POOL,
      admin: WALLET,
      operator: false,
      prices: [ETH, USDC, UP],
    });
  });

  it("passes this project's router for its admin or an operator", async () => {
    expect(await check()).toEqual({ hold: null, usdcUsd: 0.9998, balanceWei: 5n });
    Object.assign(chain, { admin: OTHER, operator: true });
    expect((await check()).hold).toBeNull();
  });
  it("holds a foreign contract, a foreign pool, and a router that rejects this wallet", async () => {
    chain.code = "0x6080";
    expect((await check()).hold).toMatch(/does not run this project's router/);
    Object.assign(chain, { code: runtime, pool: OTHER });
    expect((await check()).hold).toMatch(/Aave pool/);
    Object.assign(chain, { pool: POOL, admin: OTHER });
    expect((await check()).hold).toMatch(/does not accept this wallet/);
  });
  it("checks only the market for a wallet-funded swap", async () => {
    chain.code = undefined;
    expect((await check(false)).hold).toBeNull();
    expect(client.getCode).not.toHaveBeenCalled();
  });
  it("holds when the network cannot be read", async () => {
    client.getBalance.mockRejectedValueOnce(new Error("offline"));
    expect((await check()).hold).toMatch(/could not read the network/);
  });
  it("never values USDC above $1", async () => {
    chain.prices = [ETH, round(100_300_000n), UP];
    expect((await check()).usdcUsd).toBe(1);
  });
});

describe("gasProblem", () => {
  it("requires the principal plus the fee with its 25% buffer", () => {
    expect(gasProblem(125n, 100n)).toBeNull();
    expect(gasProblem(124n, 100n)).toMatch(/this trade needs/);
    expect(gasProblem(130n, 100n, 10n)).toMatch(/this trade needs/);
  });
});
