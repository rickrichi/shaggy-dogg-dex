import { readFile, writeFile, mkdir, copyFile, stat, rename } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import * as knownChains from "viem/chains";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = resolve(root, "data/chainlist");
const catalogOutput = resolve(dataDir, "catalog.json");
const { values } = parseArgs({
  options: {
    source: { type: "string" },
    refresh: { type: "boolean", default: false },
  },
});
const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
const trackingValues = new Set(["none", "limited", "yes"]);
const knownTestnets = new Set(
  Object.values(knownChains)
    .filter((chain) => chain.testnet)
    .map((chain) => chain.id)
);

// Exclude non-public hosts, credentials, key placeholders and non-TLS URLs.
// The probe repeats DNS validation and pins the resolved public address at connection time.
export function publicUrl(value, websocket = false) {
  if (typeof value !== "string" || value.length > 2048 || /[${}<>{}\s]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (
      !["https:", ...(websocket ? ["wss:"] : [])].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.hash ||
      (url.port && url.port !== "443")
    )
      return null;
    const host = url.hostname.toLowerCase();
    if (
      !host.includes(".") ||
      /^[\d.]+$/.test(host) ||
      host.includes(":") ||
      /(^|\.)(localhost|local|internal|home|lan|test|invalid|example|onion)$/.test(host)
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}

export function normalizeChain(chain) {
  if (
    !Number.isSafeInteger(chain.chainId) ||
    chain.chainId <= 0 ||
    typeof chain.name !== "string" ||
    !chain.name.trim() ||
    chain.name.trim().length > 200 ||
    (typeof chain.shortName === "string" && chain.shortName.length > 100) ||
    chain.status === "deprecated"
  )
    return null;
  const currency = chain.nativeCurrency;
  if (
    !currency ||
    typeof currency.name !== "string" ||
    typeof currency.symbol !== "string" ||
    !currency.name.trim() ||
    currency.name.length > 100 ||
    !currency.symbol.trim() ||
    currency.symbol.length > 100 ||
    !Number.isInteger(currency.decimals) ||
    currency.decimals < 0 ||
    currency.decimals > 255
  )
    return null;
  const isTestnet =
    knownTestnets.has(chain.chainId) ||
    chain.isTestnet === true ||
    chain.testnet === true ||
    /testnet|test network|sepolia|goerli|hoodi|holesky|devnet|rinkeby|ropsten|kovan|mumbai|fuji|amoy|\btest\b/i.test(
      [chain.name, chain.title, chain.network].filter(Boolean).join(" ")
    ) ||
    (typeof chain.parent?.chain === "string" &&
      /eip155-(11155111|17000|560048)$/.test(chain.parent.chain));
  const rpc = new Map();
  for (const item of chain.rpc ?? []) {
    const entry = typeof item === "string" ? { url: item } : item;
    const url = publicUrl(entry?.url, true);
    if (url && !rpc.has(url))
      rpc.set(url, {
        url,
        tracking: trackingValues.has(entry.tracking) ? entry.tracking : "unspecified",
      });
  }
  const explorers = new Map();
  for (const explorer of chain.explorers ?? []) {
    const url = publicUrl(explorer.url);
    if (url && explorers.size < 100)
      explorers.set(url, {
        name:
          typeof explorer.name === "string" && explorer.name.trim() && explorer.name.length <= 200
            ? explorer.name
            : "Explorer",
        url,
      });
  }
  return {
    chainId: chain.chainId,
    name: chain.name.trim(),
    shortName: typeof chain.shortName === "string" ? chain.shortName : "",
    nativeCurrency: { name: currency.name, symbol: currency.symbol, decimals: currency.decimals },
    rpc: [...rpc.values()].slice(0, 1000),
    explorers: [...explorers.values()],
    infoURL: publicUrl(chain.infoURL),
    isTestnet,
    tvl:
      !isTestnet && typeof chain.tvl === "number" && Number.isFinite(chain.tvl) && chain.tvl > 0
        ? chain.tvl
        : null,
  };
}

async function atomicJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value)}\n`);
  await rename(temporary, path);
}

async function getJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000), redirect: "error" });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
}

async function main() {
  let importedSnapshot;
  if (values.source) {
    const source = resolve(values.source);
    const [{ default: extra }, { overwrittenChains }, { default: slugs }] = await Promise.all([
      import(pathToFileURL(resolve(source, "constants/extraRpcs.js")).href),
      import(pathToFileURL(resolve(source, "constants/additionalChainRegistry/list.js")).href),
      import(pathToFileURL(resolve(source, "constants/chainIds.js")).href),
    ]);
    await mkdir(dataDir, { recursive: true });
    // Vendor data only, never the upstream React app, generator, hooks or dependencies.
    await atomicJson(
      resolve(dataDir, "overrides.json"),
      overwrittenChains.map(normalizeChain).filter(Boolean)
    );
    const extraData = Object.fromEntries(
      Object.entries(extra).map(([id, value]) => [
        id,
        (value.rpcs ?? []).map((entry) =>
          typeof entry === "string" ? { url: entry } : { url: entry.url, tracking: entry.tracking }
        ),
      ])
    );
    await atomicJson(resolve(dataDir, "extra-rpcs.json"), extraData);
    await atomicJson(resolve(dataDir, "chain-slugs.json"), slugs);
    await copyFile(resolve(source, "LICENCE.md"), resolve(dataDir, "LICENSE.chainlist.txt"));
    if (!values.refresh) {
      const snapshotPath = resolve(source, ".next/server/pages/index.json");
      const snapshot = await readJson(snapshotPath);
      importedSnapshot = {
        chains: snapshot.pageProps.chains,
        updatedAt: (await stat(snapshotPath)).mtime.toISOString(),
      };
    }
  }

  let snapshot;
  if (values.refresh || importedSnapshot) {
    const [overrides, extra, slugs] = await Promise.all([
      readJson(resolve(dataDir, "overrides.json")),
      readJson(resolve(dataDir, "extra-rpcs.json")),
      readJson(resolve(dataDir, "chain-slugs.json")),
    ]);
    let rawChains, tvls;
    const now = new Date().toISOString();
    if (values.refresh)
      [rawChains, tvls] = await Promise.all([
        getJson("https://chainid.network/chains.json"),
        getJson("https://api.llama.fi/chains"),
      ]);
    else rawChains = importedSnapshot.chains;
    if (!Array.isArray(rawChains) || rawChains.length < 100 || (tvls && !Array.isArray(tvls)))
      throw new Error("Invalid upstream registry; keeping existing snapshot");
    const byId = new Map(rawChains.map((chain) => [chain.chainId, chain]));
    for (const override of overrides) {
      const existing = byId.get(override.chainId);
      byId.set(override.chainId, {
        ...existing,
        ...override,
        rpc: [...(existing?.rpc ?? []), ...override.rpc],
      });
    }
    const chains = [...byId.values()]
      .map((chain) => {
        const tvlEntry = tvls?.find((item) => item.name.toLowerCase() === slugs[chain.chainId]);
        return normalizeChain({
          ...chain,
          rpc: [...(extra[chain.chainId] ?? []), ...(chain.rpc ?? [])],
          tvl: values.refresh ? tvlEntry?.tvl : chain.tvl,
        });
      })
      .filter(Boolean)
      .sort((a, b) => a.chainId - b.chainId);
    if (chains.length < 100)
      throw new Error("Registry validation failed; keeping existing snapshot");
    snapshot = {
      version: 1,
      generatedAt: now,
      sourceUpdatedAt: importedSnapshot?.updatedAt ?? now,
      tvlUpdatedAt: importedSnapshot?.updatedAt ?? now,
      sources: [
        "https://github.com/DefiLlama/chainlist",
        "https://chainid.network/chains.json",
        "https://api.llama.fi/chains",
      ],
      chains,
    };
  } else {
    snapshot = await readJson(catalogOutput);
    if (snapshot.version !== 1 || !Array.isArray(snapshot.chains) || snapshot.chains.length < 100)
      throw new Error("Invalid committed snapshot");
    for (const chain of snapshot.chains) {
      if (!normalizeChain(chain)) throw new Error(`Invalid chain: ${chain.chainId}`);
    }
    snapshot.chains = snapshot.chains.map(normalizeChain);
  }
  // This is an unverified catalog, never served by the frontend. Verification
  // publishes only chains and endpoints that return the expected chain ID and height.
  await atomicJson(catalogOutput, snapshot);
  console.log(
    `Catalog ingested: ${snapshot.chains.length} entries; source ${snapshot.sourceUpdatedAt}. Run npm run chains:verify to publish reachable entries.`
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
