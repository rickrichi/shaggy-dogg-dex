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
const results: Chain[] = [];
let next = 0,
  completed = 0,
  checkedEndpoints = 0;
const failures: Record<string, number> = {};
const started = Date.now();
console.log(
  `Checking ${catalog.chains.length} catalog entries; concurrency ${CONCURRENCY}; 4s timeout per endpoint.`
);

async function worker() {
  while (next < catalog.chains.length) {
    const chain = catalog.chains[next++];
    if (!chain) continue;
    // Try public defaults first, then upstream-reported privacy-none alternatives.
    // Stop at the first reachable endpoint; only that verified RPC is published.
    const https = chain.rpc.filter((rpc) => rpc.url.startsWith("https://"));
    const candidates = [...https].sort(
      (a, b) => Number(b.tracking === "none") - Number(a.tracking === "none")
    );
    for (const rpc of candidates) {
      checkedEndpoints++;
      try {
        const height = parseRpcResult(await pinnedRpc(rpc.url), chain.chainId);
        results.push({ ...chain, rpc: [{ ...rpc, verifiedAt: new Date().toISOString(), height }] });
        break;
      } catch (error) {
        const message = error instanceof Error ? error.message : "unavailable";
        const reason = message.startsWith("getaddrinfo") ? "dns_error" : message;
        failures[reason] = (failures[reason] ?? 0) + 1;
      }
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
console.log(
  `Published ${results.length} reachable chains with one verified HTTPS RPC each. Omitted ${catalog.chains.length - results.length} unverified entries.`
);
console.log(`Failed endpoint checks: ${JSON.stringify(failures)}`);
