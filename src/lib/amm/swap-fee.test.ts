import { decodeFunctionData, encodeFunctionData, parseAbi, zeroAddress } from "viem";
import { describe, expect, it } from "vitest";

import { BASE_MAINNET_TOKENS } from "@/config/tokens";

import {
  splitSwapFee,
  SWAP_FEE_BIPS,
  SWAP_FEE_ROUTER,
  SWAP_FEE_ROUTER_ABI,
  swapFeeRouterFor,
  withSwapFee,
} from "./swap-fee";

const routerAbi = parseAbi(["function ping(uint256 x, address to)"]);
const ROUTER = "0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24" as const;
const FEE = "0x00000000000000000000000000000000000FEe01" as const;
const eth = BASE_MAINNET_TOKENS.find((t) => t.address === "native")!;
const usdc = BASE_MAINNET_TOKENS.find((t) => t.symbol === "USDC")!;

describe("swap fee", () => {
  it("matches SwapFeeRouter.split: 0.25%, rounded down", () => {
    expect(SWAP_FEE_BIPS).toBe(25n);
    expect(splitSwapFee(1_000_000n)).toEqual({ fee: 2_500n, net: 997_500n });
    expect(splitSwapFee(399n)).toEqual({ fee: 0n, net: 399n });
  });

  it("is live on Base only", () => {
    expect(SWAP_FEE_ROUTER[8453]).toBe("0x61b5250d80c5338faDFEf386a617597e27c231b0");
    expect(swapFeeRouterFor(8453)).toBe("0x61b5250d80c5338faDFEf386a617597e27c231b0");
    expect(swapFeeRouterFor(1)).toBeUndefined();
    expect(swapFeeRouterFor(undefined)).toBeUndefined();
  });

  it("wraps a venue call: full input in, router + calldata passed through", () => {
    const call = { address: ROUTER, abi: routerAbi, functionName: "ping", args: [5n, ROUTER] };
    const native = withSwapFee(FEE, { ...call, value: 997_500n }, eth, 1_000_000n);
    expect(native).toMatchObject({ address: FEE, functionName: "swap", value: 1_000_000n });
    expect(native.args.slice(0, 3)).toEqual([zeroAddress, 1_000_000n, ROUTER]);
    expect(native.args[3]).toBe(
      encodeFunctionData({ abi: routerAbi, functionName: "ping", args: [5n, ROUTER] })
    );
    const erc20 = withSwapFee(FEE, call, usdc, 1_000_000n);
    expect("value" in erc20).toBe(false);
    expect(erc20.args[0]).toBe(usdc.address);
    const encoded = encodeFunctionData({
      abi: SWAP_FEE_ROUTER_ABI,
      functionName: "swap",
      args: erc20.args,
    });
    expect(decodeFunctionData({ abi: SWAP_FEE_ROUTER_ABI, data: encoded }).functionName).toBe(
      "swap"
    );
  });
});
