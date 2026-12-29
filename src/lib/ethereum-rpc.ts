import { fallback, http } from "viem";

import { goldenFleasRelayTransport } from "./base-rpc";

// Ethereum reads for the Flash Loans search: the same-origin Golden-Fleas relay first (see
// base-rpc.ts), then a public endpoint already allowed by connect-src in vercel.json.
export const ETHEREUM_PUBLIC_RPC_URLS = ["https://ethereum.publicnode.com"] as const;

export function createEthereumReadTransport() {
  return fallback(
    [
      ...goldenFleasRelayTransport("ethereum"),
      ...ETHEREUM_PUBLIC_RPC_URLS.map((url) =>
        http(url, {
          batch: { batchSize: 10, wait: 16 },
          timeout: 8_000,
          retryCount: 2,
          retryDelay: 300,
        })
      ),
    ],
    { retryCount: 1 }
  );
}
