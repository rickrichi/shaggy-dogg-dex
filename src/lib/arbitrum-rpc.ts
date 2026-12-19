import { fallback, http } from "viem";

import { goldenFleasRelayTransport } from "./base-rpc";

// Arbitrum One reads for the Flash Loans search. First the same-origin Golden-Fleas relay
// (/api/rpc/arbitrum, see base-rpc.ts): fast once the gateway has an Arbitrum provider; until then
// it answers 503 at once and reads fall through to Arbitrum's public endpoint, already allowed by
// connect-src in vercel.json. That endpoint, measured 2026-12-19 with the full search (about 1,300
// quotes), answers HTTP 429 under the load, so requests retry with backoff: coverage is complete
// but a search takes about a minute. 1rpc.io/arb was dropped: its multicalls return every quote as
// failed. publicnode and drpc also left gaps or failed batches and are not in connect-src.
export const ARBITRUM_PUBLIC_RPC_URLS = ["https://arb1.arbitrum.io/rpc"] as const;

export function createArbitrumReadTransport() {
  return fallback(
    [
      ...goldenFleasRelayTransport("arbitrum"),
      ...ARBITRUM_PUBLIC_RPC_URLS.map((url) =>
        // viem retries HTTP 429 with exponential backoff from retryDelay.
        http(url, {
          batch: { batchSize: 10, wait: 16 },
          timeout: 8_000,
          retryCount: 4,
          retryDelay: 300,
        })
      ),
    ],
    { retryCount: 1 }
  );
}
