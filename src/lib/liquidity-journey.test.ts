import { encodeAbiParameters, encodeEventTopics, parseAbi, zeroAddress } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { NONFUNGIBLE_POSITION_MANAGER_BASE, WETH_BASE } from "@/lib/amm/uniswap-v3";

import {
  buildLiquidityReceiptExport,
  createJourney,
  decodeMintOutcome,
  hasUnresolvedTransactions,
  journeyFees,
  journeyStorageKey,
  listLiquidityJourneyTransactions,
  loadJourney,
  patchStep,
  receiptFee,
  type ReceiptLike,
  saveJourney,
  validateJourney,
} from "./liquidity-journey";
import { resolveMigrationPairForToken } from "./liquidity-pairs";
import { formatTokenAmount } from "./token-amount";

const OWNER = "0x88315fb3a3dc6ce4c997caecdc74637c72857d28";
const TOKEN = "0x3f6eb1ddbfc665a8760bc77d00125ba486871cfb";
const HASH = `0x${"1".repeat(64)}` as `0x${string}`;
const OTHER = `0x${"2".repeat(64)}` as `0x${string}`;
const EVENTS = parseAbi([
  "event Transfer(address indexed from,address indexed to,uint256 indexed tokenId)",
  "event IncreaseLiquidity(uint256 indexed tokenId,uint128 liquidity,uint256 amount0,uint256 amount1)",
]);
const record = () =>
  createJourney({
    owner: OWNER,
    pairId: "dsnak-weth",
    feeTier: 10000,
    tokenAddress: TOKEN,
    tokenSymbol: "DSNAK",
    tokenDecimals: 18,
    tokenDesired: "997000",
    wethDesired: "0.000000072078016647",
  });
function receipt(): ReceiptLike {
  return {
    status: "success",
    transactionHash: HASH,
    blockNumber: 73651701n,
    gasUsed: 387486n,
    effectiveGasPrice: 10589049n,
    from: OWNER,
    to: NONFUNGIBLE_POSITION_MANAGER_BASE,
    l1Fee: 2546620004n,
    logs: [
      {
        address: NONFUNGIBLE_POSITION_MANAGER_BASE,
        topics: encodeEventTopics({
          abi: EVENTS,
          eventName: "Transfer",
          args: { from: zeroAddress, to: OWNER, tokenId: 7013659n },
        }),
        data: "0x",
      },
      {
        address: NONFUNGIBLE_POSITION_MANAGER_BASE,
        topics: encodeEventTopics({
          abi: EVENTS,
          eventName: "IncreaseLiquidity",
          args: { tokenId: 7013659n },
        }),
        data: encodeAbiParameters(
          [{ type: "uint128" }, { type: "uint256" }, { type: "uint256" }],
          [123n, 996999999997487167841314n, 72078016647n]
        ),
      },
    ],
  };
}
beforeEach(() => {
  const entries = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => entries.get(k) ?? null,
    setItem: (k: string, v: string) => entries.set(k, v),
    removeItem: (k: string) => entries.delete(k),
    key: (i: number) => [...entries.keys()][i] ?? null,
    get length() {
      return entries.size;
    },
  });
});
describe("liquidity receipt and safe persistence", () => {
  it("extracts actual deposits and minted NFT from canonical matching logs", () => {
    expect(decodeMintOutcome(receipt(), record())).toMatchObject({
      tokenId: "7013659",
      token0: TOKEN,
      token1: WETH_BASE,
      amount0: "996999999997487167841314",
      amount1: "72078016647",
    });
  });
  it("ignores spoofed event contracts and requires the mint recipient", () => {
    const spoof = receipt();
    spoof.logs = spoof.logs.map((l) => ({ ...l, address: TOKEN }));
    expect(decodeMintOutcome(spoof, record())).toBeUndefined();
    expect(
      decodeMintOutcome(receipt(), {
        ...record(),
        owner: "0x0000000000000000000000000000000000000001",
      })
    ).toBeUndefined();
  });
  it("never decodes a reverted transaction as a successful deposit", () => {
    expect(decodeMintOutcome({ ...receipt(), status: "reverted" }, record())).toBeUndefined();
  });
  it("requires an NFT mint as well as IncreaseLiquidity", () => {
    const r = receipt();
    r.logs = r.logs.slice(1);
    expect(decodeMintOutcome(r, record())).toBeUndefined();
  });
  it("validates wallet-scoped records and rejects malformed state", () => {
    const r = record();
    expect(validateJourney(r)).toBe(true);
    expect(validateJourney({ ...r, chainId: 1 })).toBe(false);
    expect(validateJourney({ ...r, tokenDesired: "NaN" })).toBe(false);
    expect(validateJourney({ ...r, steps: [] })).toBe(false);
    expect(validateJourney({ ...r, attempts: [{ hash: "fake" }] })).toBe(false);
    expect(saveJourney(r)).toBe(true);
    expect(loadJourney(OWNER, "dsnak-weth", 10000)?.tokenSymbol).toBe("DSNAK");
    expect(loadJourney(OWNER, "dsnak-weth", 3000)).toBeNull();
    expect(
      loadJourney("0x0000000000000000000000000000000000000001", "dsnak-weth", 10000)
    ).toBeNull();
  });
  it("preserves earlier supply transactions when another deposit starts", () => {
    const r = record();
    r.attempts = [{ step: "mint", hash: HASH, submittedAt: 123, status: "confirmed" }];
    saveJourney(r);
    const next = { ...record(), createdAt: r.createdAt + 1 };
    next.attempts = [{ step: "mint", hash: OTHER, submittedAt: 124, status: "submitted" }];
    saveJourney(next);
    expect(
      listLiquidityJourneyTransactions(OWNER)
        .map((t) => t.hash)
        .sort()
    ).toEqual([HASH, OTHER].sort());
  });
  it("replaces malformed storage and handles disabled storage without throwing", () => {
    localStorage.setItem(journeyStorageKey(OWNER, "dsnak-weth", 10000), "{bad");
    expect(loadJourney(OWNER, "dsnak-weth", 10000)).toBeNull();
    expect(saveJourney(record())).toBe(true);
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("disabled");
      },
      setItem: () => {
        throw new Error("disabled");
      },
    });
    expect(loadJourney(OWNER, "dsnak-weth", 10000)).toBeNull();
    expect(saveJourney(record())).toBe(false);
  });
  it("blocks pending hashes and ambiguous wallet requests", () => {
    const r = record();
    r.attempts.push({ step: "mint", hash: HASH, status: "submitted", submittedAt: 123 });
    expect(hasUnresolvedTransactions(r)).toBe(true);
    expect(hasUnresolvedTransactions(patchStep(record(), "mint", { status: "ambiguous" }))).toBe(
      true
    );
    expect(hasUnresolvedTransactions(record())).toBe(false);
  });
});
describe("fee accounting", () => {
  it("adds L2 and L1 once and exposes partial data", () => {
    expect(receiptFee({ gasUsed: 100n, effectiveGasPrice: 2n, l1Fee: 7n })).toEqual({
      feeWei: "207",
      feeComplete: true,
    });
    expect(receiptFee({ gasUsed: 100n, effectiveGasPrice: 2n })).toEqual({
      feeWei: "200",
      feeComplete: false,
    });
  });
  it("handles direct operator fee and Jovian zero marker without double counting", () => {
    expect(
      receiptFee({
        gasUsed: 100n,
        effectiveGasPrice: 2n,
        l1Fee: 7n,
        operatorFee: 9n,
        operatorFeeScalar: 3n,
        operatorFeeConstant: 4n,
      })
    ).toEqual({ feeWei: "216", feeComplete: true });
    expect(
      receiptFee({
        gasUsed: 100n,
        effectiveGasPrice: 2n,
        l1Fee: 7n,
        operatorFeeScalar: 3n,
        operatorFeeConstant: 4n,
        daFootprintGasScalar: "0x0",
      })
    ).toEqual({ feeWei: "30211", feeComplete: true });
    expect(
      receiptFee({
        gasUsed: 100n,
        effectiveGasPrice: 2n,
        l1Fee: 7n,
        operatorFeeScalar: 3n,
        operatorFeeConstant: 4n,
      })
    ).toEqual({ feeWei: "211", feeComplete: false });
  });
  it("sums charged failed and cancelled receipts but not replaced or pending attempts", () => {
    const r = record();
    r.attempts = [
      {
        step: "wrap",
        hash: HASH,
        status: "reverted",
        submittedAt: 1,
        feeWei: "10",
        feeComplete: true,
      },
      {
        step: "mint",
        hash: OTHER,
        status: "cancelled",
        submittedAt: 2,
        feeWei: "20",
        feeComplete: true,
      },
      {
        step: "mint",
        hash: HASH,
        status: "replaced",
        submittedAt: 3,
        feeWei: "99",
        feeComplete: true,
      },
    ];
    expect(journeyFees(r)).toEqual({ total: 30n, complete: true });
  });
});
describe("portfolio precision and eligibility", () => {
  it("retains meaningful dust amounts and uses configured six-decimal USDC", () => {
    expect(formatTokenAmount(72078016647n, 18)).toBe("0.000000072078");
    expect(formatTokenAmount(1n, 18)).toBe("0.000000000000000001");
    expect(formatTokenAmount(1234567n, 6)).toBe("1.2345");
    expect(
      resolveMigrationPairForToken("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913")?.decimals
    ).toBe(6);
  });
  it("excludes unsuitable WETH, restricted token, LP receipt and unknown tokens", () => {
    expect(resolveMigrationPairForToken(WETH_BASE)).toBeUndefined();
    expect(
      resolveMigrationPairForToken("0x1aeb45fd7b6c59b52da3e41558410f306cbaa56c")
    ).toBeUndefined();
    expect(
      resolveMigrationPairForToken("0xc3d1e0b1cd05081bd7af4cf87f681512e3e90917")
    ).toBeUndefined();
    expect(resolveMigrationPairForToken(zeroAddress)).toBeUndefined();
  });
});

describe("receipt export generation", () => {
  it("formats verified 4-step receipt markdown and filename with exact deposits and gas", () => {
    const r = record();
    r.updatedAt = Date.parse("2026-12-22T07:10:31.573Z");
    r.attempts = [
      {
        step: "wrap",
        hash: `0x${"a".repeat(64)}`,
        submittedAt: 1,
        status: "confirmed",
        feeWei: "1208785941061",
        feeComplete: true,
      },
      {
        step: "approve-token",
        hash: `0x${"b".repeat(64)}`,
        submittedAt: 2,
        status: "confirmed",
        feeWei: "1268551696765",
        feeComplete: true,
      },
      {
        step: "approve-weth",
        hash: `0x${"c".repeat(64)}`,
        submittedAt: 3,
        status: "confirmed",
        feeWei: "307419795525",
        feeComplete: true,
      },
      {
        step: "mint",
        hash: HASH,
        submittedAt: 4,
        status: "confirmed",
        feeWei: "4105654860818",
        feeComplete: true,
      },
    ];
    r.mint = decodeMintOutcome(receipt(), r);

    const exported = buildLiquidityReceiptExport(r, true);
    expect(exported.filename).toBe("liquidity-7013659-2026-12-22T07-10-31-573Z.md");
    expect(exported.markdown).toContain("Position NFT: 7013659");
    expect(exported.markdown).toContain("Receipt verification this session: Confirmed");
    expect(exported.markdown).toContain("Actual DSNAK deposited: 996999.999997487167841314");
    expect(exported.markdown).toContain("Actual WETH deposited: 0.000000072078016647");
    expect(exported.markdown).toContain("Total recorded gas cost: 0.000006890412294169 ETH");
    expect(exported.markdown).toContain(
      `| Wrap ETH | confirmed | https://basescan.org/tx/0x${"a".repeat(64)} | 0.000001208785941061 |`
    );
    expect(exported.markdown).toContain(
      `| Approve DSNAK | confirmed | https://basescan.org/tx/0x${"b".repeat(64)} | 0.000001268551696765 |`
    );
    expect(exported.markdown).toContain(
      `| Approve WETH | confirmed | https://basescan.org/tx/0x${"c".repeat(64)} | 0.000000307419795525 |`
    );
    expect(exported.markdown).toContain(
      `| Create position | confirmed | https://basescan.org/tx/${HASH} | 0.000004105654860818 |`
    );
  });

  it("maps token0=WETH correctly for 6-decimal USDC and labels partial unverified fees", () => {
    const usdc = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
    const r = createJourney({
      owner: OWNER,
      pairId: "usdc-weth",
      feeTier: 500,
      tokenAddress: usdc,
      tokenSymbol: "USDC",
      tokenDecimals: 6,
      tokenDesired: "25.5",
      wethDesired: "0.01",
    });
    r.updatedAt = Date.parse("2026-12-22T08:00:00.000Z");
    r.attempts = [
      {
        step: "mint",
        hash: HASH,
        submittedAt: 1,
        status: "confirmed",
        feeWei: "500000000000",
        feeComplete: false,
      },
    ];
    r.mint = {
      tokenId: "8888",
      token0: WETH_BASE,
      token1: usdc,
      amount0: "10000000000000000",
      amount1: "25500000",
      blockNumber: "73651800",
      transactionHash: HASH,
    };

    const exported = buildLiquidityReceiptExport(r, false);
    expect(exported.filename).toBe("liquidity-8888-2026-12-22T08-00-00-000Z.md");
    expect(exported.markdown).toContain("Receipt verification this session: Not fully verified");
    expect(exported.markdown).toContain("Actual USDC deposited: 25.5");
    expect(exported.markdown).toContain("Actual WETH deposited: 0.01");
    expect(exported.markdown).toContain("Known gas cost (partial): 0.0000005 ETH");
    expect(exported.markdown).toContain("0.0000005 (partial)");
  });
});
