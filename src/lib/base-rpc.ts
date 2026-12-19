import { fallback, http } from "viem";

// Keep the matrix and wallet reads on the same browser-accessible endpoints.
// An Alchemy URL intended for server use may reject browser origins.
export const BASE_PUBLIC_RPC_URLS = [
  "https://mainnet.base.org",
  "https://1rpc.io/base",
  "https://base.meowrpc.com",
] as const;

// Optional Shaggy-Dogg gateway (docs/shaggy-rpc.md). Its key is visible to browser users,
// so use a dedicated low-quota key. Public endpoints remain as fallback if it fails or is throttled.
const GATEWAY_URL = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env
  ?.VITE_SHAGGY_RPC_URL;

// Same-origin relay (api/rpc/[network].ts) to the Golden-Fleas gateway. Its API key stays on the
// server; the relay accepts read methods only. Absent outside the browser (tests, scripts).
export function goldenFleasRelayTransport(network: "ethereum" | "base" | "polygon" | "arbitrum") {
  const origin = (globalThis as { location?: { origin?: string } }).location?.origin;
  if (!origin?.startsWith("http")) return [];
  const url = new URL(`/api/rpc/${network}`, origin).href;
  // The relay rejects bodies over 64 KB (MAX_BODY_BYTES in api/_rpc-guard.ts) with HTTP 413. A
  // default-sized multicall chunk is roughly 3.3 KB of JSON, so 20 per batch overflowed the cap on
  // the triangular path search; 10 keeps batches near 33 KB.
  return [http(url, { batch: { batchSize: 10, wait: 16 }, timeout: 8_000, retryCount: 0 })];
}

export function createBaseReadTransport() {
  const transports = [
    ...goldenFleasRelayTransport("base"),
    ...(GATEWAY_URL
      ? [http(GATEWAY_URL, { batch: { batchSize: 20, wait: 16 }, timeout: 8_000, retryCount: 0 })]
      : []),
    ...BASE_PUBLIC_RPC_URLS.map((url) =>
      http(url, {
        batch: true,
        timeout: 8_000,
        retryCount: 0,
      })
    ),
  ];
  return fallback(transports, { retryCount: 1 });
}
