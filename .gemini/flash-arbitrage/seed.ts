import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { Address } from "viem";
import type { CycleVenues } from "../../src/lib/amm/venue-cycles";

export interface SeedContext {
  chainId: number;
  router: Address;
  pool: Address;
  venues: CycleVenues & { weth: Address; usdc: Address };
  tokenMetadata: Array<{ symbol: string; address: Address; decimals: number }>;
}
export interface SeedRoute {
  asset: "USDC" | "WETH";
  tokens: Address[];
}
export interface LoadedSeed {
  path: string;
  seed: SeedContext;
  routes: SeedRoute[];
}

const readJson = <T>(path: string) => JSON.parse(readFileSync(path, "utf8")) as T;

function loadScan(directory: string): LoadedSeed {
  const { rows } = readJson<{
    rows: Array<{ tokens: Address[]; tag: { asset: SeedRoute["asset"] } }>;
  }>(resolve(directory, "quotes.json"));
  return {
    path: directory,
    seed: readJson<SeedContext>(resolve(directory, "context.json")),
    routes: rows.map((row) => ({ asset: row.tag.asset, tokens: row.tokens })),
  };
}

/** An explicit scan wins, then the newest complete local expanded scan, then the bundled seed. */
export function loadSeed(scansRoot: string, bundled: string, explicit?: string): LoadedSeed {
  if (explicit) return loadScan(explicit);
  const scans = existsSync(scansRoot)
    ? readdirSync(scansRoot)
        .filter((name) => name.startsWith("flash-profit-"))
        .sort()
        .reverse()
    : [];
  for (const name of scans) {
    const directory = resolve(scansRoot, name);
    try {
      const summary = readJson<{ context?: { expanded?: boolean }; rpcCoverageComplete?: boolean }>(
        resolve(directory, "summary.json")
      );
      if (summary.context?.expanded && summary.rpcCoverageComplete !== false)
        return loadScan(directory);
    } catch {
      /* Skip incomplete prior runs. */
    }
  }
  const seed = readJson<SeedContext & { routes: SeedRoute[] }>(bundled);
  return { path: bundled, seed, routes: seed.routes };
}
