// src/lib/amm/swap-fee.ts — 0.25% interface fee on /swap, taken on the input by SwapFeeRouter
// (contracts/src/SwapFeeRouter.sol). The contract keeps the fee, approves the venue router for the
// rest and calls it with the calldata the page already builds (routeSwapCall), so each venue's own
// router still enforces the user's minimum output.
//
// Off until a deployed address is set below: with no address /swap quotes and swaps exactly as it
// did before (no fee, approvals to the venue router).
import { type Abi, type Address, encodeFunctionData, parseAbi, zeroAddress } from "viem";

import type { Token } from "@/config/tokens";

/** Matches SwapFeeRouter.FEE_BIPS. */
export const SWAP_FEE_BIPS = 25n;

/**
 * Deployed SwapFeeRouter per chain. Its constructor fixes the fee recipient and the venue router
 * allow-list (the Base routers in src/config/contracts.ts and AERODROME_ROUTER); set an address
 * here only after checking both on chain.
 */
export const SWAP_FEE_ROUTER: Readonly<Record<number, Address | undefined>> = {
  8453: undefined,
};

export function swapFeeRouterFor(chainId: number | undefined): Address | undefined {
  return chainId === undefined ? undefined : SWAP_FEE_ROUTER[chainId];
}

/** Same rounding as SwapFeeRouter.split: fee = floor(amountIn × 25 / 10000). */
export function splitSwapFee(amountIn: bigint): { fee: bigint; net: bigint } {
  const fee = (amountIn * SWAP_FEE_BIPS) / 10_000n;
  return { fee, net: amountIn - fee };
}

export const SWAP_FEE_ROUTER_ABI = parseAbi([
  "function swap(address tokenIn, uint256 amountIn, address router, bytes data) payable returns (bytes)",
  "function split(uint256 amountIn) pure returns (uint256 fee, uint256 net)",
  "function feeRecipient() view returns (address)",
  "function isRouter(address) view returns (bool)",
  "function routers() view returns (address[])",
]);

interface RouterCall {
  address: Address;
  abi: Abi;
  functionName: string;
  args: readonly unknown[];
  value?: bigint;
}

/**
 * Wraps a venue router call (built for the post-fee amount) in SwapFeeRouter.swap for the full
 * input. Native ETH input sends the full amount as value; the fee router forwards the rest.
 */
export function withSwapFee(feeRouter: Address, call: RouterCall, sell: Token, amountIn: bigint) {
  const data = encodeFunctionData({
    abi: call.abi,
    functionName: call.functionName,
    args: call.args,
  } as Parameters<typeof encodeFunctionData>[0]);
  const native = sell.address === "native";
  return {
    address: feeRouter,
    abi: SWAP_FEE_ROUTER_ABI,
    functionName: "swap" as const,
    args: [native ? zeroAddress : sell.address, amountIn, call.address, data] as const,
    ...(native ? { value: amountIn } : {}),
  };
}
