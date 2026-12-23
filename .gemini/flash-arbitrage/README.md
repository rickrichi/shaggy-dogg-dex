# Base swap-driven profit monitor

The worker watches the deployed `AtomicFlashArbitrageRouter` market universe on Base. It uses the latest completed expanded profit scan under `dogfood-output/` as its route seed, or the bundled `seed.json` when no local scan exists, resolves and verifies the pool contracts once, and then monitors their swaps and liquidity changes.

All new worker code, process controls and run evidence live in this directory. Existing project quote builders and RPC configuration are read as inputs. The worker does not sign, broadcast, change credentials, or change existing trading services.

```mermaid
flowchart LR
  A[WebSocket pool events] --> C[Ordered pool state and affected routes]
  B[HTTP block catch-up] --> C
  C --> D[Optimistic marginal-price screen]
  D --> E[Coalesced route queue]
  E --> F[Exact block-pinned quotes]
  F --> G[Positive edge: expand and refine loan size]
  G --> H[Fresh head, inventory check and router simulation]
  H --> I[Estimated full fees, profit floor and canonical-state checks]
  I --> J[Evidence files]
```

## Run

Run from the repository root with the project's installed Node and npm dependencies:

```powershell
node node_modules/tsx/dist/cli.mjs --tsconfig .gemini/flash-arbitrage/tsconfig.json .gemini/flash-arbitrage/monitor.ts
```

The default duration is continuous. For a bounded observation, append `--duration-seconds 90`. Node must support the global WebSocket API; this workspace was validated with Node 26.

To launch a hidden background worker on Windows:

```powershell
.\.gemini\flash-arbitrage\run.ps1
```

The launcher writes stdout/stderr inside this directory. It detects an existing monitor before starting another process.

The worker reads only `PRIVATE_BASE_RPC_HTTP`, `BASE_RPC_HTTP` and `BASE_RPC_WS` from `.env.private-routing` and `.env.bot`, with explicit process environment settings taking precedence. A configured project endpoint is preferred, and the public fallbacks remain available. Endpoint values and signer credentials are not written to evidence. Publicnode's ten-address log-filter limit is handled by complete, bounded catch-up shards.

HTTP log catch-up uses an independent provider budget from quoting. `BASE_LOG_RPC_HTTP` can supply a log endpoint; otherwise tested Blast/1RPC endpoints are used with the configured project RPC retained as a fallback. Failed catch-up requests back off without advancing the cursor or stopping WebSocket ingestion.

A clean checkout runs without further setup: `seed.json` holds the route universe of the Base scan at block 74,158,929, and `router-artifact.json` holds the router ABI and runtime bytecode, which startup compares with the deployed contract. Neither contains prices or credentials; prices, fees and pool state are always read live.

To refresh the route universe (needs `node scripts/compile-contracts.mjs` first):

```powershell
npx tsx --tsconfig scripts/tsconfig.json scripts/prove-flash-profit.ts --expanded --psm
```

## Status and stop

```powershell
node node_modules/tsx/dist/cli.mjs --tsconfig .gemini/flash-arbitrage/tsconfig.json .gemini/flash-arbitrage/monitor.ts --status
node node_modules/tsx/dist/cli.mjs --tsconfig .gemini/flash-arbitrage/tsconfig.json .gemini/flash-arbitrage/monitor.ts --stop
```

`--stop` creates this worker's `STOP` file. It affects this research worker only. To start it again after an intentional stop, remove that file explicitly. An atomic PID file prevents duplicate workers. A bounded run exits by itself.

## Executable quant framework

| Concern                    | Implemented behavior                                                                                                                                                                                                             |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Timestamp integrity        | UTC capture times and a separate monotonic latency clock; block number/hash attached to quotes and events. Quotes cannot precede the triggering event block.                                                                     |
| Executable data            | Factory resolution and token-pair verification; no artificial pool seeding or state overrides. Unknown spot state never becomes a negative profitability conclusion.                                                             |
| 24/7 operation             | No equity-session boundaries. WebSocket reconnects, HTTP catch-up, duplicate handling, bounded queues and periodic state maintenance.                                                                                            |
| Microstructure             | Marginal rates only screen candidates. Full size-dependent router quotes incorporate AMM fees, ticks and price impact. Pool discovery is absent from the hot quote path.                                                         |
| Capital sizing             | Positive probes trigger geometric size expansion and a bounded adaptive grid. Minimum notional is 25 USDC equivalent; the default maximum is 50,000. This optimizes the observed profit curve without assuming a global optimum. |
| Borrowing cost             | Aave's current premium is read on-chain and included before candidate admission.                                                                                                                                                 |
| Execution evidence         | Positive candidates are re-quoted at a fresh head and simulated through the deployed router from its authorized admin. Existing borrowed/intermediate inventory blocks profit attribution.                                       |
| Gas                        | L2 execution, L1 data and operator fees are estimated separately. A second simulation enforces a buffered profit floor. Future inclusion costs remain estimates.                                                                 |
| Staleness/reorganizations  | Event age, block age, chain epoch and canonical event/quote hashes gate confirmation. Reorganizations trigger state resynchronization.                                                                                           |
| Operational limits         | A coalescing queue, finite quote concurrency, stale-result rejection, RPC error accounting and an independent stop control. No wallet key is loaded.                                                                             |
| Statistical interpretation | Report observations, coverage, errors and latency distributions. Positive simulation results are hypothetical; realized P&L is null. There is no Sharpe, alpha, or general profitability claim from a short observation.         |

CEX maker queues, perpetual funding, ADL, ATR sizing and portfolio optimization are outside this atomic AMM worker. Purged walk-forward evaluation and multiple-testing correction become relevant when fitting and comparing predictive signals from the accumulated history. Private submission and canary capital allocation belong to a separately authorized execution integration.

## Defaults and tuning

Use `--help` for supported options. The default probes are 25 and 1,000 USDC equivalent, with four affected routes per quote batch. Two-swap round trips receive priority; every fifth completed batch is reserved for triangles when they are queued. If the preferred family has no work, the other family uses that batch. The default event-age limit is 4,000 ms and quote-age limit is 3,000 ms. These are rejection thresholds, not achieved latency guarantees.

`--seed-scan <directory>` selects an earlier completed expanded scan. `--probe-usdc 25,250,2500`, `--max-routes 4`, `--max-borrow-usdc 50000`, `--min-net-usd 0.01`, `--max-event-age-ms` and `--max-quote-age-ms` are explicit controls. Larger route batches improve breadth but can increase quote completion time.

## Evidence

Each `runs/<UTC timestamp>/` contains a verified `catalog.json`, rotating `events.jsonl`, and an atomically updated `summary.json`. Positive candidates additionally get `candidate-*.json` with calldata, simulations, fees, recipient balance changes and freshness checks. `latest.json` points to the most recent worker, and `monitor.pid` identifies its process.

Inspect both event-to-quote-start and quote-completion latency. `eventToQuoteStart` measures from the latest coalesced update; `firstQueuedToQuoteStart` separately measures waiting time from the first queued update. Also inspect unresolved RPC calls, stale results, catch-up progress, reconnects and queue pressure. A fast median does not establish that every event or transient opportunity was covered.

`roundTripQueueWait` and `triangleQueueWait` expose each family's first-update waiting time separately, and the counters record how many of each were actually quoted. Triangles may accumulate backlog under load.

## Validation

```powershell
npx vitest run --config .gemini/flash-arbitrage/vitest.config.ts
npm exec tsc -- --noEmit -p .gemini/flash-arbitrage/tsconfig.json
npm exec eslint -- .gemini/flash-arbitrage/monitor.ts .gemini/flash-arbitrage/monitor-core.ts .gemini/flash-arbitrage/monitor-core.test.ts
```

The effective TypeScript project uses `strict: true` and `skipLibCheck: false`. Tests exercise ordering, duplicates, event decoding, stable-pool decimal normalization, inactive-pool initialization, optimistic screening, bounded sizing, factory-free hot quoting, complete log shards, RPC-only configuration and canonical freshness gates.
