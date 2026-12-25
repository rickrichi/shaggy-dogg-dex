import { type Address, type Hex, numberToHex, pad, toEventSelector } from "viem";
import { describe, expect, it, vi } from "vitest";

import {
  BACKFILL_BLOCKS,
  cleanSymbol,
  DEPOSIT_TOPIC,
  mergeWinners,
  netUsd,
  nextRanges,
  readTrade,
  scanWinners,
  SWAP_TOPICS,
  TRANSFER_TOPIC,
  V4_SWAP_TOPIC,
  type Winner,
  type WinnerReceipt,
  WITHDRAWAL_TOPIC,
} from "./recent-winners";

const at = (n: number): Address => pad(numberToHex(n), { size: 20 });
const word = (address: string) => pad(address as Hex, { size: 32 });
const WETH = "0x4200000000000000000000000000000000000006";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const COIN = at(0xc0);
const [SENDER, BOT, POOL_A, POOL_B, OTHER, ZERO] = [at(1), at(2), at(3), at(4), at(5), at(0)];
const V3_SWAP = [...SWAP_TOPICS][1]!;
const HASH: Hex = `0x${"ab".repeat(32)}`;

const move = (token: string, from: string, to: string, amount: bigint) => ({
  address: token,
  topics: [TRANSFER_TOPIC, word(from), word(to)],
  data: numberToHex(amount, { size: 32 }),
});
const swap = (pool: string) => ({ address: pool, topics: [V3_SWAP], data: "0x" });
const receipt = (
  logs: WinnerReceipt["logs"],
  more: Partial<WinnerReceipt> = {}
): WinnerReceipt => ({
  status: "success",
  from: SENDER,
  to: BOT,
  transactionHash: HASH,
  blockNumber: 100n,
  gasUsed: 200_000n,
  effectiveGasPrice: 5_000_000n,
  l1Fee: 0n,
  logs,
  ...more,
});
/** Buys COIN with 100 USDC on one pool and sells it for 102 USDC on another. */
const cycle = [
  move(COIN, POOL_A, BOT, 50n),
  move(USDC, BOT, POOL_A, 100_000_000n),
  swap(POOL_A),
  move(COIN, BOT, POOL_B, 50n),
  move(USDC, POOL_B, BOT, 102_000_000n),
  swap(POOL_B),
];

describe("readTrade", () => {
  it("reads a two-pool cycle's profit and charges its gas", () => {
    const trade = readTrade(receipt(cycle))!;
    expect(trade).toMatchObject({ swaps: 2, dollarUnits: 2_000_000n, wethWei: 0n });
    expect(trade.tokens).toEqual([USDC, COIN]);
    expect(trade.feeWei).toBe(1_000_000_000_000n);
    expect(netUsd(trade, 0n, 2_000)).toBeCloseTo(1.998);
    expect(netUsd(trade, 10n ** 15n, 2_000)).toBeCloseTo(-0.002);
  });

  it("does not count WETH that was turned back into ETH to pay a pool", () => {
    const unwrap = {
      address: WETH,
      topics: [WITHDRAWAL_TOPIC, word(BOT)],
      data: numberToHex(10n ** 17n, { size: 32 }),
    };
    const logs = [
      unwrap,
      move(COIN, POOL_A, POOL_B, 50n),
      swap(POOL_A),
      move(WETH, POOL_B, BOT, 10n ** 17n),
      swap(POOL_B),
    ];
    expect(readTrade(receipt(logs))).toBeNull();
  });

  it("rejects trades someone else paid for, mints, liquidity positions and failures", () => {
    expect(readTrade(receipt([move(USDC, OTHER, BOT, 5_000_000n), ...cycle]))).toBeNull();
    expect(readTrade(receipt([move(COIN, ZERO, POOL_A, 9n), ...cycle]))).toBeNull();
    const position = { address: at(9), topics: [TRANSFER_TOPIC, "0x", "0x", "0x1"], data: "0x" };
    expect(readTrade(receipt([position, ...cycle]))).toBeNull();
    expect(readTrade(receipt(cycle, { status: "reverted" }))).toBeNull();
    expect(readTrade(receipt(cycle, { to: null }))).toBeNull();
  });

  it("ignores profit that lands with someone other than the sender or its contract", () => {
    const paidOut = [...cycle, move(USDC, BOT, OTHER, 2_000_000n)];
    expect(readTrade(receipt(paidOut))).toBeNull();
  });

  it("needs two different pools and tells Uniswap V4 pools apart by id", () => {
    const v4 = (id: string) => ({ address: POOL_A, topics: [V4_SWAP_TOPIC, id], data: "0x" });
    const flows = [
      move(COIN, POOL_A, BOT, 5n),
      move(COIN, BOT, POOL_A, 5n),
      move(USDC, POOL_A, BOT, 7n),
    ];
    expect(readTrade(receipt([...flows, v4("0x1"), v4("0x1")]))).toBeNull();
    expect(readTrade(receipt([...flows, v4("0x1"), v4("0x2")]))?.swaps).toBe(2);
  });
});

describe("scanWinners", () => {
  const client = (ethSpent = 0n) => ({
    getLogs: vi.fn(async () =>
      [POOL_A, POOL_B].map((address) => ({ address, topics: [V3_SWAP], transactionHash: HASH }))
    ),
    getTransactionReceipt: vi.fn(async () => receipt(cycle)),
    getBalance: vi.fn(
      async ({ address, blockNumber }: { address: Address; blockNumber: bigint }) => {
        if (blockNumber < 100n) return 10n ** 18n;
        return address === SENDER ? 10n ** 18n - 10n ** 12n : 10n ** 18n - ethSpent;
      }
    ),
    getBlock: vi.fn(async () => ({ timestamp: 1_800_000_000n })),
    readContract: vi.fn(async () => "CO<b>IN"),
  });
  const scan = (c: ReturnType<typeof client>) =>
    scanWinners(c as never, [51n, 100n], 2_000, new Map([[USDC, "USDC"]]));

  it("returns a verified winner with its coins", async () => {
    const result = await scan(client());
    expect(result).toMatchObject({ scannedTo: 100n, unread: 0 });
    expect(result.winners).toHaveLength(1);
    expect(result.winners[0]).toMatchObject({
      hash: HASH,
      symbols: ["USDC", "CObIN"],
      atMs: 1_800_000_000_000,
    });
    expect(result.winners[0]!.netUsd).toBeCloseTo(1.998);
  });

  it("drops a trade whose contract paid plain ETH for the gain", async () => {
    expect((await scan(client(10n ** 15n))).winners).toEqual([]);
  });

  it("leaves out trades it cannot read and fails when the range cannot be read", async () => {
    const unreadable = client();
    unreadable.getTransactionReceipt.mockRejectedValue(new Error("rpc"));
    expect(await scan(unreadable)).toMatchObject({ winners: [], unread: 1 });
    const down = client();
    down.getLogs.mockRejectedValue(new Error("rpc"));
    await expect(scan(down)).rejects.toThrow("rpc");
  });
});

it("scans 50 blocks at a time, continues where it stopped and skips a long gap", () => {
  const first = nextRanges(10_000n, null);
  expect(first).toHaveLength(6);
  expect(first[0]).toEqual([10_000n - BACKFILL_BLOCKS, 10_049n - BACKFILL_BLOCKS]);
  expect(nextRanges(10_000n, 9_970n)).toEqual([[9_971n, 10_000n]]);
  expect(nextRanges(10_000n, 10_000n)).toEqual([]);
  expect(nextRanges(10_000n, 5n)[0]![0]).toBe(10_000n - BACKFILL_BLOCKS);
});

it("keeps one copy of each winner from the last day, best first", () => {
  const day = 24 * 60 * 60_000;
  const winner = (id: string, usd: number, atMs = day): Winner => ({
    hash: `0x${id}`,
    block: 1,
    atMs,
    swaps: 3,
    tokens: [],
    symbols: [],
    netUsd: usd,
  });
  const merged = mergeWinners(
    [winner("a", 1), winner("b", 9, 0)],
    [winner("a", 1), winner("c", 5)],
    day + 1
  );
  expect(merged.map((w) => w.hash)).toEqual(["0xc", "0xa"]);
});

it("cleans untrusted coin symbols", () => {
  expect(cleanSymbol("VERYLONGSYMBOLNAME", COIN)).toBe("VERYLONGSYMB");
  expect(cleanSymbol("\u202e", COIN)).toBe(COIN.slice(0, 8));
});

it("uses the real event signatures", () => {
  expect([...SWAP_TOPICS].sort()).toEqual(
    [
      "Swap(address,uint256,uint256,uint256,uint256,address)",
      "Swap(address,address,int256,int256,uint160,uint128,int24)",
      "Swap(address,address,int256,int256,uint160,uint128,int24,uint128,uint128)",
      "Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)",
      "Swap(address,address,uint256,uint256,uint256,uint256)",
    ]
      .map((signature) => toEventSelector(signature))
      .sort()
  );
  expect(V4_SWAP_TOPIC).toBe(
    toEventSelector("Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)")
  );
  expect(TRANSFER_TOPIC).toBe(toEventSelector("Transfer(address,address,uint256)"));
  expect(WITHDRAWAL_TOPIC).toBe(toEventSelector("Withdrawal(address,uint256)"));
  expect(DEPOSIT_TOPIC).toBe(toEventSelector("Deposit(address,uint256)"));
});

it("counts ETH wrapped into WETH to pay for a trade", () => {
  const wrap = {
    address: WETH,
    topics: [DEPOSIT_TOPIC, word(BOT)],
    data: numberToHex(10n ** 17n, { size: 32 }),
  };
  const logs = [
    wrap,
    move(WETH, BOT, POOL_A, 10n ** 17n),
    move(COIN, POOL_A, POOL_B, 50n),
    swap(POOL_A),
    move(USDC, POOL_B, BOT, 210_000_000n),
    swap(POOL_B),
  ];
  const trade = readTrade(receipt(logs))!;
  expect(trade).toMatchObject({ wethWei: 0n, dollarUnits: 210_000_000n });
  // The 0.1 ETH that was wrapped comes back out through the balance check.
  expect(netUsd(trade, 10n ** 17n, 2_000)).toBeCloseTo(9.998);
});
