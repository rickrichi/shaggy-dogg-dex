import { describe, expect, it } from "vitest";

import {
  type Chain,
  filterChains,
  isPublicRegistryUrl,
  networkStats,
  parseChainRegistry,
  preferredRpc,
} from "./registry";

const mainnet: Chain = {
  chainId: 1,
  name: "Ethereum Mainnet",
  shortName: "eth",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpc: [
    {
      url: "https://rpc.example.org",
      tracking: "unspecified",
      verifiedAt: "2026-12-29T00:00:00.000Z",
      height: "100",
    },
    {
      url: "https://private.example.org",
      tracking: "none",
      verifiedAt: "2026-12-29T00:00:00.000Z",
      height: "100",
    },
  ],
  explorers: [{ name: "Explorer", url: "https://scan.example.org" }],
  infoURL: null,
  isTestnet: false,
  tvl: 100,
};
const testnet: Chain = {
  ...mainnet,
  chainId: 11155111,
  name: "Sepolia",
  shortName: "sep",
  isTestnet: true,
  tvl: 9999,
};
const snapshot = {
  version: 1,
  generatedAt: "2026-12-29T00:00:00.000Z",
  sourceUpdatedAt: "2026-01-17T00:00:00.000Z",
  tvlUpdatedAt: null,
  sources: [],
  reachability: {
    checkedAt: "2026-12-29T00:00:00.000Z",
    catalogChains: 10,
    reachableChains: 2,
    checkedEndpoints: 20,
  },
  chains: [mainnet, testnet],
};

describe("chain registry", () => {
  it("rejects duplicate chain IDs and malformed wallet metadata", () => {
    expect(() => parseChainRegistry({ ...snapshot, chains: [mainnet, mainnet] })).toThrow(
      "invalid"
    );
    expect(() =>
      parseChainRegistry({
        ...snapshot,
        chains: [{ ...mainnet, nativeCurrency: { ...mainnet.nativeCurrency, decimals: -1 } }],
      })
    ).toThrow("invalid");
    expect(parseChainRegistry(snapshot).chains).toHaveLength(2);
  });

  it("rejects unsafe endpoint protocols, credentials, placeholders and private literals", () => {
    for (const url of [
      "http://rpc.example.org",
      "https://127.0.0.1",
      "https://[::1]",
      "https://a.local",
      "https://rpc.example.org:8080",
      "https://user:secret@rpc.example.org",
      "https://rpc.example.org/${API_KEY}",
      "javascript:alert(1)",
    ]) {
      expect(isPublicRegistryUrl(url)).toBe(false);
    }
    expect(isPublicRegistryUrl("wss://rpc.example.org")).toBe(false);
  });

  it("searches by chain ID or currency while retaining the requested network filter", () => {
    expect(filterChains(snapshot.chains, "11155111", "testnet")).toEqual([testnet]);
    expect(filterChains(snapshot.chains, "eth", "mainnet")).toEqual([mainnet]);
    expect(filterChains(snapshot.chains, "Sepolia", "mainnet")).toEqual([]);
  });

  it("never counts inherited testnet TVL in mainnet statistics", () => {
    const result = networkStats(snapshot.chains);
    expect(result).toMatchObject({ mainnets: 1, testnets: 1, tracked: 1, totalTvl: 100 });
    expect(result.topChains).toEqual([mainnet]);
  });

  it("prefers the registry's reported no-tracking HTTPS RPC and excludes WSS for wallets", () => {
    expect(preferredRpc(mainnet)).toBe("https://private.example.org");
    expect(
      preferredRpc({
        ...mainnet,
        rpc: [
          {
            url: "wss://rpc.example.org",
            tracking: "none",
            verifiedAt: "2026-12-29T00:00:00.000Z",
            height: "100",
          },
        ],
      })
    ).toBeNull();
  });

  it("rejects unverified endpoints and inconsistent reachable counts", () => {
    expect(() =>
      parseChainRegistry({
        ...snapshot,
        reachability: { ...snapshot.reachability, reachableChains: 10 },
      })
    ).toThrow("invalid");
    expect(() =>
      parseChainRegistry({
        ...snapshot,
        chains: [
          { ...mainnet, rpc: [{ url: "https://rpc.example.org", tracking: "none" }] },
          testnet,
        ],
      })
    ).toThrow("invalid");
    expect(() =>
      parseChainRegistry({ ...snapshot, chains: [{ ...mainnet, rpc: [] }, testnet] })
    ).toThrow("invalid");
  });
});
