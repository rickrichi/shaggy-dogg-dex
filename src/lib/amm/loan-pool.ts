// src/lib/amm/loan-pool.ts
// Where a flash router borrows. Its admin chooses the pool: Aave v3, or this project's
// MorphoFlashPool, which lends Morpho's tokens through the same interface without a fee. Only those
// two are accepted; a router pointed anywhere else is treated as an Aave router, and the trade guard
// then refuses it.
import { type Address, isAddress, parseAbi, type PublicClient } from "viem";

export interface LoanPool {
  readonly address: Address;
  readonly lender: "Aave" | "Morpho";
}

const ROUTER_POOL_ABI = parseAbi(["function aavePool() view returns (address)"]);

export async function routerLoanPool(
  client: Pick<PublicClient, "readContract">,
  router: string,
  pools: { readonly aavePool: Address; readonly morphoPool?: Address | undefined }
): Promise<LoanPool> {
  const aave: LoanPool = { address: pools.aavePool, lender: "Aave" };
  if (!pools.morphoPool || !isAddress(router)) return aave;
  // An unreadable router is quoted with Aave's fee: never a cost lower than the real one.
  const pool = await client
    .readContract({ address: router, abi: ROUTER_POOL_ABI, functionName: "aavePool" })
    .catch(() => null);
  return typeof pool === "string" && pool.toLowerCase() === pools.morphoPool.toLowerCase()
    ? { address: pools.morphoPool, lender: "Morpho" }
    : aave;
}
