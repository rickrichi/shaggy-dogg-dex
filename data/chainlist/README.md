# Chain directory data

The application serves `/data/rpcs.json` only on the lazy `/chains` routes. This is a **reachable-network snapshot**, not a list of networks supported by the DEX. Trading chains, wallet connectors, transports, and CSP are configured separately and are unchanged by this feature.

`catalog.json` is the unverified source catalog. It is never published to the browser. `overrides.json`, `extra-rpcs.json`, and `chain-slugs.json` contain data imported from the local DefiLlama Chainlist checkout. The upstream license is preserved in `LICENSE.chainlist.txt`; the frontend implementation and validation/probe code were written for this application.

## Update the data

From the repository root:

```powershell
# Rebuild/validate the local catalog, without network access.
npm run chains:sync

# Refresh the catalog from chainid.network and DefiLlama using the vendored additions.
npm run chains:sync -- --refresh

# Import changed additions from the original checkout and refresh the catalog.
npm run chains:sync -- --source D:\chainlist-main --refresh

# Verify and publish only reachable entries. Uses read-only JSON-RPC calls.
npm run chains:verify
```

Updates are explicit and separate from `npm run build`. The generated files are committed with the source; normal web, server and desktop builds need no upstream registry requests. After refreshing, run verification and commit both `public/data/rpcs.json` and `server/src/chains/registry.json` together. The latter is the exact server allowlist. A running server needs a restart/redeployment to use an updated allowlist.

## Publication checks

- Positive, safely representable chain ID and valid native currency metadata.
- Explicitly deprecated catalog entries are excluded before probing.
- Testnets are classified using Viem's known testnet IDs, explicit flags, name/title/network keywords and known testnet parent IDs. They remain separately labeled and selectable; mainnets are the directory default. Testnet TVL is always discarded.
- RPCs must use HTTPS on port 443, with no URL credentials, fragments, unresolved key templates, private IP literals or local hostnames. WSS endpoints are not published because this verifier does not test them.
- DNS must resolve to public IPv4. The connection is pinned to that address, with the original hostname retained for TLS verification and SNI. No second DNS lookup, redirects, ambient browser cookies, wallet addresses or API credentials are forwarded.
- `eth_chainId` must match the catalog chain ID. `eth_blockNumber` must return a valid nonzero height. `eth_getBlockByNumber` must return that exact height and a timestamp no older than 24 hours and no more than five minutes ahead of the verifier clock.
- Each endpoint gets four seconds total, including DNS and the read calls. Response bodies are bounded to 512 KiB. The verifier prefers lower-tracking endpoints and collects up to **5 verified HTTPS RPCs across distinct hosts** per chain (configurable via `CHAIN_VERIFY_MAX_RPCS`), then publishes only those verified endpoints. Other endpoints remain unpublished. Each published endpoint records its verification time and height.

Reachability is measured from the verifier's network at the recorded time. Temporary outages, rate limits, IPv6-only services, stale nodes, missing historical block methods and regional restrictions can cause omissions. Passing does not establish operator trust, decentralization, wallet compatibility or future availability. Users can manually recheck an endpoint on its detail page.

## Probe API

`POST /api/chains/probe` accepts only `{ "chainId": 1, "url": "<exact published HTTPS RPC>" }`. The same implementation runs in the Hono server for local development/Render and as a Node function on Vercel. It repeats chain ID, block and timestamp checks, pins public DNS, rejects redirects, enforces body/response/time limits, coalesces duplicate requests and caches results for 45 seconds.

Limits are 20 valid probes per client per minute, 200 per process per minute, and 12 concurrent distinct probes. Memory stores are bounded. Limits are per process; configure platform-level limits for shared enforcement across serverless instances. Rate limits are an abuse bound, not authentication.

Desktop builds include the committed snapshot and directory pages. Their existing local shell does not bundle the Hono API, so live checks require the web app or a separately configured backend; static browsing remains available. No desktop backend or trading behavior was changed.

## Verify changes

```powershell
node --test scripts/sync-chainlist.test.mjs
npm --prefix server test -- src/chains/probe.test.ts
npm run check
npm test -- --run
npm run build
npm --prefix server run typecheck
npm --prefix server run build
```
