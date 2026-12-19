import { fallback, http } from "viem";

// Arbitrum One reads for the Flash Loans search. The Golden-Fleas relay (base-rpc.ts) serves
// Ethereum, Base and Polygon only, so this is Arbitrum's public endpoint, already allowed by
// connect-src in vercel.json. Measured 2026-12-19 with the full search (about 1,300 quotes): it
// answers with HTTP 429 under that load, so requests retry with backoff. Coverage is then complete
// but a search takes about a minute. 1rpc.io/arb was dropped: its multicalls return every quote as
// failed. publicnode and drpc also left gaps or failed batches and are not in connect-src.
export const ARBITRUM_PUBLIC_RPC_URLS = ["https://arb1.arbitrum.io/rpc"] as const;

export function createArbitrumReadTransport() {
  return fallback(
    ARBITRUM_PUBLIC_RPC_URLS.map((url) =>
      // viem retries HTTP 429 with exponential backoff from retryDelay.
      http(url, {
        batch: { batchSize: 10, wait: 16 },
        timeout: 8_000,
        retryCount: 4,
        retryDelay: 300,
      })
    ),
    { retryCount: 1 }
  );
}
