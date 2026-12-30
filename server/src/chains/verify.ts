import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parseRpcResult, pinnedRpc } from "./probe.js";

interface Rpc {
  url: string;
  tracking: string;
  verifiedAt?: string;
  height?: string;
}
interface Chain {
  chainId: number;
  rpc: Rpc[];
  [key: string]: unknown;
}
interface Catalog {
  chains: Chain[];
  [key: string]: unknown;
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const catalog = JSON.parse(
  await readFile(resolve(root, "data/chainlist/catalog.json"), "utf8")
) as Catalog;
const CONCURRENCY = 24;
const MAX_RPCS_PER_CHAIN = Math.min(
  10,
  Math.max(1, Number.parseInt(process.env.CHAIN_VERIFY_MAX_RPCS ?? "5", 10) || 5)
);
const MAX_ATTEMPTS_AFTER_FIRST = 16;
const TRACKING_RANK: Record<string, number> = {
  none: 0,
  limited: 1,
  unspecified: 2,
  yes: 3,
};
const results: Chain[] = [];
let next = 0,
  completed = 0,
  checkedEndpoints = 0;
const failures: Record<string, number> = {};
const started = Date.now();
console.log(
  `Checking ${catalog.chains.length} catalog entries; concurrency ${CONCURRENCY}; up to ${MAX_RPCS_PER_CHAIN} verified RPCs/chain; 4s timeout per endpoint.`
);

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return url;
  }
}

async function worker() {
  while (next < catalog.chains.length) {
    const chain = catalog.chains[next++];
    if (!chain) continue;
    // Prefer lower-tracking HTTPS endpoints first, collecting up to MAX_RPCS_PER_CHAIN
    // verified endpoints across distinct hosts so users have real provider backups.
    const https = chain.rpc.filter((rpc) => rpc.url.startsWith("https://"));
    const candidates = [...https].sort(
      (a, b) => (TRACKING_RANK[a.tracking] ?? 2) - (TRACKING_RANK[b.tracking] ?? 2)
    );
    const verified: Rpc[] = [];
    const seenHosts = new Set<string>();
    let extraAttempts = 0;
    for (const rpc of candidates) {
      if (verified.length >= MAX_RPCS_PER_CHAIN) break;
      if (verified.length > 0 && extraAttempts >= MAX_ATTEMPTS_AFTER_FIRST) break;
      const host = hostnameOf(rpc.url);
      if (seenHosts.has(host)) continue;
      if (verified.length > 0) extraAttempts++;
      checkedEndpoints++;
      try {
        const height = parseRpcResult(await pinnedRpc(rpc.url), chain.chainId);
        verified.push({ ...rpc, verifiedAt: new Date().toISOString(), height });
        seenHosts.add(host);
      } catch (error) {
        const message = error instanceof Error ? error.message : "unavailable";
        const reason = message.startsWith("getaddrinfo") ? "dns_error" : message;
        failures[reason] = (failures[reason] ?? 0) + 1;
      }
    }
    if (verified.length > 0) {
      results.push({ ...chain, rpc: verified });
    }
    completed++;
    if (completed % 100 === 0 || completed === catalog.chains.length) {
      console.log(
        `Checked ${completed}/${catalog.chains.length}; reachable ${results.length}; endpoints ${checkedEndpoints}; ${Math.round((Date.now() - started) / 1000)}s elapsed`
      );
    }
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, worker));
if (results.length === 0)
  throw new Error(
    "No reachable chains; existing published snapshot retained. Check network access."
  );
results.sort((a, b) => a.chainId - b.chainId);
const snapshot = {
  ...catalog,
  generatedAt: new Date().toISOString(),
  chains: results,
  reachability: {
    checkedAt: new Date().toISOString(),
    catalogChains: catalog.chains.length,
    reachableChains: results.length,
    checkedEndpoints,
  },
};
async function publish(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.tmp`, `${JSON.stringify(value)}\n`);
  await rename(`${path}.tmp`, path);
}
await publish(resolve(root, "public/data/rpcs.json"), snapshot);
await publish(
  resolve(root, "server/src/chains/registry.json"),
  results.map((chain) => ({ chainId: chain.chainId, urls: chain.rpc.map((rpc) => rpc.url) }))
);
const totalPublishedRpcs = results.reduce((sum, chain) => sum + chain.rpc.length, 0);
console.log(
  `Published ${results.length} reachable chains with ${totalPublishedRpcs} verified HTTPS RPCs (up to ${MAX_RPCS_PER_CHAIN}/chain). Omitted ${catalog.chains.length - results.length} unverified entries.`
);
console.log(`Failed endpoint checks: ${JSON.stringify(failures)}`);
