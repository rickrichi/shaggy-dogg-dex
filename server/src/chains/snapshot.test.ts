import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";
import * as knownChains from "viem/chains";

import { parseChainRegistry } from "../../../src/lib/chains/registry.js";
import registry from "./registry.json" with { type: "json" };

describe("committed reachable registry", () => {
  it("satisfies the actual browser schema and exactly matches the backend allowlist", async () => {
    const raw: unknown = JSON.parse(
      await readFile(new URL("../../../public/data/rpcs.json", import.meta.url), "utf8")
    );
    const snapshot = parseChainRegistry(raw);
    expect(
      snapshot.chains.map((chain) => ({
        chainId: chain.chainId,
        urls: chain.rpc.map((rpc) => rpc.url),
      }))
    ).toEqual(registry);
  });
  it("labels known testnets and never publishes inherited testnet TVL", async () => {
    const raw: unknown = JSON.parse(
      await readFile(new URL("../../../public/data/rpcs.json", import.meta.url), "utf8")
    );
    const snapshot = parseChainRegistry(raw);
    const testnets = new Set(
      Object.values(knownChains)
        .filter((chain) => chain.testnet)
        .map((chain) => chain.id)
    );
    for (const chain of snapshot.chains) {
      if (testnets.has(chain.chainId)) expect(chain.isTestnet).toBe(true);
      if (chain.isTestnet) expect(chain.tvl).toBeNull();
    }
  });
});
