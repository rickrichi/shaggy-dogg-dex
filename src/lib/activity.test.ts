import { encodeFunctionData, toEventSelector } from "viem";
import { describe, expect, it, vi } from "vitest";

import { UNISWAP_V2_ROUTER_ABI } from "@/config/abis";
import { UNISWAP_V2 } from "@/config/contracts";
import { NONFUNGIBLE_POSITION_MANAGER_BASE } from "@/lib/amm/uniswap-v3";

import {
  type ActivityRpc,
  classifyActivity,
  groupTransfers,
  loadUserActivity,
  receiptGasFee,
  type RpcReceipt,
  type RpcTransaction,
  summarizeActivity,
  type UserTransaction,
} from "./activity";

const OWNER = "0x88315fb3A3dC6ce4c997caeCdc74637C72857d28";
const OTHER = "0x1111111111111111111111111111111111111111";
const TOKEN = "0x2222222222222222222222222222222222222222";
const WETH = "0x4200000000000000000000000000000000000006";
const HASH = `0x${"a".repeat(64)}`;
const HASH2 = `0x${"b".repeat(64)}`;
const tx = (overrides: Partial<RpcTransaction> = {}): RpcTransaction => ({
  from: OWNER,
  to: TOKEN,
  value: "0x0",
  input: "0x",
  blockNumber: "0x1",
  ...overrides,
});
const log = (event: string, address = TOKEN) => ({
  address,
  topics: [toEventSelector(event)],
  data: "0x",
});
const receipt = (overrides: Partial<RpcReceipt> = {}): RpcReceipt => ({
  status: "0x1",
  blockNumber: "0x1",
  gasUsed: "0x64",
  effectiveGasPrice: "0x2",
  l1Fee: "0x5",
  logs: [],
  ...overrides,
});
const transfer = (overrides: Record<string, unknown> = {}) => ({
  hash: HASH,
  from: OWNER,
  to: OTHER,
  asset: "WETH",
  value: 1,
  category: "erc20",
  blockNum: "0x1",
  rawContract: { address: WETH },
  metadata: { blockTimestamp: "2026-12-21T00:00:00Z" },
  ...overrides,
});
const record = (overrides: Partial<UserTransaction> = {}): UserTransaction => ({
  hash: HASH,
  chainId: 8453,
  chainName: "Base",
  blockNumber: 1,
  timeStamp: 1,
  from: OWNER,
  to: TOKEN,
  direction: "outbound",
  action: "swap",
  status: "completed",
  transfers: [
    { from: OWNER, to: OTHER, symbol: "WETH", amount: "1", tokenAddress: WETH, category: "erc20" },
  ],
  gasFeeWei: "205",
  gasFeePartial: false,
  nativeSymbol: "ETH",
  verificationIncomplete: false,
  ...overrides,
});

describe("activity classification and accounting", () => {
  it("does not classify arbitrary token transfers or spoofed logs as a swap", () => {
    expect(
      classifyActivity(
        tx(),
        receipt({ logs: [log("Swap(address,uint256,uint256,uint256,uint256,address)")] }),
        8453
      )
    ).toBe("transfer");
    expect(
      summarizeActivity([
        record({ action: "transfer" }),
        record({ hash: HASH2, action: "approval" }),
      ]).totalSwaps
    ).toBe(0);
  });
  it("requires the known router's decoded swap call and a successful swap receipt", () => {
    const input = encodeFunctionData({
      abi: UNISWAP_V2_ROUTER_ABI,
      functionName: "swapExactTokensForTokens",
      args: [1n, 1n, [WETH, TOKEN], OWNER, 9999999999n],
    });
    const swap = tx({ to: UNISWAP_V2[8453]!.router, input });
    expect(
      classifyActivity(
        swap,
        receipt({ logs: [log("Swap(address,uint256,uint256,uint256,uint256,address)")] }),
        8453
      )
    ).toBe("swap");
    expect(classifyActivity(swap, receipt(), 8453)).toBe("contract");
    expect(
      classifyActivity(
        tx({ input }),
        receipt({ logs: [log("Swap(address,uint256,uint256,uint256,uint256,address)")] }),
        8453
      )
    ).toBe("contract");
  });
  it("classifies approval and wrap separately", () => {
    const approve = `0x095ea7b3${"0".repeat(128)}`;
    expect(
      classifyActivity(
        tx({ input: approve }),
        receipt({ logs: [log("Approval(address,address,uint256)")] }),
        8453
      )
    ).toBe("approval");
    expect(classifyActivity(tx({ input: approve }), receipt(), 8453)).toBe("contract");
    expect(
      classifyActivity(tx({ to: WETH, input: "0xd0e30db0", value: "0x1" }), receipt(), 8453)
    ).toBe("wrap");
  });
  it("groups all legs by hash while deduplicating the inbound/outbound API overlap", () => {
    const outgoing = transfer({ uniqueId: "a" });
    const incoming = transfer({
      uniqueId: "b",
      from: OTHER,
      to: OWNER,
      asset: "DSNAK",
      value: 997000,
      rawContract: { address: TOKEN },
    });
    const grouped = groupTransfers([outgoing, incoming, outgoing], OWNER);
    expect(grouped).toHaveLength(1);
    expect(grouped[0]!.transfers).toHaveLength(2);
    expect(summarizeActivity([record(), record()]).totalSwaps).toBe(1);
    expect(summarizeActivity([record(), record()]).gasByCurrency[0]!.wei).toBe("205");
  });
  it("adds Base L1 fees once and preserves incomplete receipt coverage", () => {
    expect(receiptGasFee(receipt(), 8453)).toEqual({ wei: "205", partial: false });
    expect(receiptGasFee({ gasUsed: "100", effectiveGasPrice: "2" }, 8453)).toEqual({
      wei: "200",
      partial: true,
    });
    expect(receiptGasFee({ gasUsed: "100" }, 8453)).toEqual({ wei: null, partial: true });
    expect(receiptGasFee(receipt(), 42161)).toEqual({ wei: "200", partial: false });
    expect(
      receiptGasFee(
        receipt({ operatorFee: "7", operatorFeeScalar: "1000000", operatorFeeConstant: "1" }),
        10
      )
    ).toEqual({ wei: "212", partial: false });
  });
  it("includes failed-transaction fees, excludes incoming sender gas, and separates currencies", () => {
    const stats = summarizeActivity([
      record({ status: "failed" }),
      record({ hash: HASH2, direction: "inbound", gasFeeWei: null }),
      record({ chainId: 137, nativeSymbol: "POL", gasFeeWei: "500", action: "wrap" }),
      record({ chainId: 11155111, nativeSymbol: "test ETH", gasFeeWei: "800", action: "approval" }),
    ]);
    expect(stats.totalSwaps).toBe(0);
    expect(stats.gasByCurrency).toEqual([
      { symbol: "ETH", wei: "205", partial: false },
      { symbol: "POL", wei: "500", partial: false },
      { symbol: "test ETH", wei: "800", partial: false },
    ]);
  });
  it("never converts POL or a token's claimed WETH symbol to ETH volume", () => {
    const stats = summarizeActivity([
      record({
        chainId: 137,
        transfers: [
          {
            from: OWNER,
            to: OTHER,
            symbol: "POL",
            amount: "1000",
            tokenAddress: null,
            category: "external",
          },
        ],
      }),
      record({
        hash: HASH2,
        transfers: [
          {
            from: OWNER,
            to: OTHER,
            symbol: "WETH",
            amount: "9000",
            tokenAddress: TOKEN,
            category: "erc20",
          },
        ],
      }),
      record({ hash: `0x${"c".repeat(64)}` }),
    ]);
    expect(stats.totalVolumeEth).toBe(1);
  });
  it("does not double count ETH and WETH legs of the same swap", () => {
    const stats = summarizeActivity([
      record({
        transfers: [
          {
            from: OWNER,
            to: OTHER,
            symbol: "ETH",
            amount: "1",
            tokenAddress: null,
            category: "external",
          },
          {
            from: OWNER,
            to: OTHER,
            symbol: "WETH",
            amount: "1",
            tokenAddress: WETH,
            category: "erc20",
          },
        ],
      }),
    ]);
    expect(stats.totalVolumeEth).toBe(1);
  });
});

describe("bounded history loader", () => {
  it("discovers an approval with no transfers from the local journey index", async () => {
    const approve = `0x095ea7b3${"0".repeat(128)}`;
    const rpc: ActivityRpc = vi.fn(async (_chain, method) => {
      if (method === "alchemy_getAssetTransfers") return { transfers: [] };
      if (method === "eth_getTransactionByHash") return tx({ input: approve });
      return receipt({ logs: [log("Approval(address,address,uint256)")] });
    });
    const result = await loadUserActivity(OWNER, {
      rpc,
      chains: [8453],
      knownTransactions: [{ hash: HASH, chainId: 8453, submittedAt: Date.now() }],
    });
    expect(result.transactions).toHaveLength(1);
    expect(result.transactions[0]).toMatchObject({
      action: "approval",
      gasFeeWei: "205",
      status: "completed",
    });
    expect(result.warnings).toEqual([]);
  });
  it("keeps partial chain data and unknown receipts honest", async () => {
    const rpc: ActivityRpc = vi.fn(async (chain, method) => {
      if (chain === 137) throw new Error("offline");
      if (method === "alchemy_getAssetTransfers")
        return { transfers: [transfer()], pageKey: "next" };
      if (method === "eth_getTransactionByHash") return tx();
      throw new Error("receipt unavailable");
    });
    const result = await loadUserActivity(OWNER, {
      rpc,
      chains: [8453, 137],
      knownTransactions: [],
    });
    expect(result.transactions).toHaveLength(1);
    expect(result.transactions[0]).toMatchObject({
      status: "unknown",
      gasFeeWei: null,
      verificationIncomplete: true,
    });
    expect(result.scannedChains).toBe(1);
    expect(result.warnings.join(" ")).toContain("latest transfer page");
    expect(result.warnings.join(" ")).toContain("Polygon");
    expect(summarizeActivity(result.transactions).gasByCurrency).toEqual([
      { symbol: "ETH", wei: "0", partial: true },
    ]);
  });
  it("does not charge the wallet for an incoming transaction", async () => {
    const rpc: ActivityRpc = vi.fn(async (_chain, method) => {
      if (method === "alchemy_getAssetTransfers")
        return { transfers: [transfer({ from: OTHER, to: OWNER })] };
      if (method === "eth_getTransactionByHash") return tx({ from: OTHER, to: OWNER });
      return receipt();
    });
    const result = await loadUserActivity(OWNER, { rpc, chains: [8453], knownTransactions: [] });
    expect(result.transactions[0]).toMatchObject({ direction: "inbound", gasFeeWei: null });
    expect(summarizeActivity(result.transactions).gasByCurrency).toEqual([]);
  });
  it("does not claim transaction completion when RPC returns no receipt", async () => {
    const rpc: ActivityRpc = vi.fn(async (_chain, method) => {
      if (method === "alchemy_getAssetTransfers") return { transfers: [] };
      if (method === "eth_getTransactionByHash")
        return tx({ blockNumber: null, to: NONFUNGIBLE_POSITION_MANAGER_BASE });
      return null;
    });
    const result = await loadUserActivity(OWNER, {
      rpc,
      chains: [8453],
      knownTransactions: [{ hash: HASH, chainId: 8453, submittedAt: Date.now() }],
    });
    expect(result.transactions[0]!.status).toBe("pending");
  });
});

describe("canonical receipt identity", () => {
  it("does not use a receipt for another hash or a mismatched initiating wallet", async () => {
    for (const receiptOverride of [{ transactionHash: HASH2 }, { from: OTHER }]) {
      const rpc: ActivityRpc = vi.fn(async (_chain, method) => {
        if (method === "alchemy_getAssetTransfers") return { transfers: [] };
        if (method === "eth_getTransactionByHash") return { ...tx(), hash: HASH };
        return { ...receipt(), ...receiptOverride };
      });
      const result = await loadUserActivity(OWNER, {
        rpc,
        chains: [8453],
        knownTransactions: [{ hash: HASH, chainId: 8453, submittedAt: Date.now() }],
      });
      expect(result.transactions[0]).toMatchObject({
        status: "unknown",
        gasFeeWei: null,
        verificationIncomplete: true,
      });
    }
  });
  it("does not trust transaction details for another hash or an unrelated local-history owner", async () => {
    for (const override of [{ hash: HASH2 }, { from: OTHER }]) {
      const rpc: ActivityRpc = vi.fn(async (_chain, method) => {
        if (method === "alchemy_getAssetTransfers") return { transfers: [] };
        if (method === "eth_getTransactionByHash") return { ...tx(), hash: HASH, ...override };
        return { ...receipt(), transactionHash: HASH };
      });
      const result = await loadUserActivity(OWNER, {
        rpc,
        chains: [8453],
        knownTransactions: [{ hash: HASH, chainId: 8453, submittedAt: Date.now() }],
      });
      expect(result.transactions[0]).toMatchObject({
        status: "unknown",
        gasFeeWei: null,
        verificationIncomplete: true,
      });
    }
  });
});

describe("OP Stack fork-aware operator fees", () => {
  it("uses Jovian's factor of 100 even when the receipt's fork marker is zero", () => {
    const value = receipt({
      operatorFeeScalar: "3",
      operatorFeeConstant: "7",
      daFootprintGasScalar: "0x0",
    });
    expect(receiptGasFee(value, 8453)).toEqual({ wei: "30212", partial: false });
    expect(receiptGasFee({ ...value, daFootprintGasScalar: 0 }, 10)).toEqual({
      wei: "30212",
      partial: false,
    });
  });
  it("supports a separately verified historical Isthmus fork and does not guess from absent markers", () => {
    const value = receipt({ operatorFeeScalar: "1000000", operatorFeeConstant: "7" });
    expect(receiptGasFee(value, 10, "isthmus")).toEqual({ wei: "312", partial: false });
    expect(receiptGasFee(value, 10)).toEqual({ wei: "212", partial: true });
  });
  it("uses an explicit operator charge once and handles zero-scalar fees on either fork", () => {
    expect(
      receiptGasFee(
        receipt({
          operatorFee: "9",
          operatorFeeScalar: "3",
          operatorFeeConstant: "7",
          daFootprintGasScalar: "0x0",
        }),
        8453
      )
    ).toEqual({ wei: "214", partial: false });
    expect(
      receiptGasFee(receipt({ operatorFeeScalar: "0", operatorFeeConstant: "7" }), 8453)
    ).toEqual({ wei: "212", partial: false });
  });
});
