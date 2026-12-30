import assert from "node:assert/strict";
import { test } from "node:test";

import { normalizeChain, publicUrl } from "./sync-chainlist.mjs";

const base = {
  chainId: 1,
  name: "Ethereum Mainnet",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpc: ["https://rpc.example.org", "http://localhost", "https://rpc.example.org"],
  tvl: 100,
};
test("drops deprecated chains and malformed chain IDs/currencies", () => {
  assert.equal(normalizeChain({ ...base, name: "a".repeat(201) }), null);
  assert.equal(
    normalizeChain({ ...base, nativeCurrency: { name: "", symbol: "ETH", decimals: 18 } }),
    null
  );
  assert.equal(normalizeChain({ ...base, status: "deprecated" }), null);
  assert.equal(normalizeChain({ ...base, chainId: Number.MAX_SAFE_INTEGER + 1 }), null);
  assert.equal(normalizeChain({ ...base, nativeCurrency: { decimals: 999 } }), null);
});
test("recognizes metadata and testnet names and drops inherited TVL", () => {
  for (const metadata of [
    { testnet: true },
    { isTestnet: true },
    { name: "Polygon Amoy" },
    { title: "Sepolia" },
    { network: "testnet" },
    { name: "Avalanche Fuji" },
    { name: "Rinkeby" },
    { chainId: 51, name: "XDC Apothem Network" },
  ]) {
    const chain = normalizeChain({ ...base, ...metadata });
    assert.equal(chain.isTestnet, true);
    assert.equal(chain.tvl, null);
  }
  assert.equal(normalizeChain(base).tvl, 100);
});
test("deduplicates RPCs, removes unsafe URLs and leaves unknown privacy unspecified", () => {
  assert.deepEqual(normalizeChain(base).rpc, [
    { url: "https://rpc.example.org/", tracking: "unspecified" },
  ]);
  for (const url of [
    "http://rpc.example.org",
    "https://127.0.0.1",
    "https://user:pass@rpc.example.org",
    "https://rpc.example.org:8443",
    "https://rpc.example.org/${API_KEY}",
    "https://rpc.local",
    "javascript:alert(1)",
  ]) {
    assert.equal(publicUrl(url), null);
  }
});
