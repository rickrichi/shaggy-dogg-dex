# Equity visibility and arbitrage integration — 2026-12-30

Market Data and Arbitrage are primary navigation destinations. `/market-data` displays
daily equity benchmarks before the long live-crypto table, with links to flash-loan route
estimates and confirmed wallet activity. Stock benchmarks are explicitly informational;
they are not presented as flash-borrowable assets. Daily closes, session dates, provider,
freshness, stale refresh notices and independent loading/errors remain visible. Existing
arbitrage execution and wallet authorization are unchanged.

No strategy source, bot credentials or new ABI/code panels were added to the interface.
Production source maps remain disabled. `.vercelignore` now explicitly excludes private bot
paths that previously depended only on machine-local `.git/info/exclude` rules, along with
the new research references. Deployments use tracked source exports.

## Equity data path and production activation

Stock DataSniffer stays in `D:/stock_datasniffer`, outside the DEX and the crypto service.
Its existing keyless Yahoo snapshot exporter was packaged as an independent collection job.
The existing `shaggy-dogg-market-data` equity API reads the normalized snapshot; it performs
no provider requests. The browser uses the existing same-origin market-data proxy. CSP and
runtime frontend dependencies are unchanged.

Production is GCE `market-data`, `us-central1-a`, project `gen-lang-client-0684646719`:

| Component | State |
| --- | --- |
| API source | `shaggy-dogg-market-data` commit `720d10b`; runtime diff verified as equity-only |
| API container | `market-data-equities-720d10b`, image `lumsian/market-data:equities-720d10b` (`e943f5de04cc`) |
| Previous API | Stopped `market-data` container and original image retained for rollback |
| Crypto history | Online SQLite backup, including WAL state, copied to `/home/fbada/state/market-data-equities-720d10b/crypto/market-data.sqlite` before warming the candidate |
| Equity snapshot | `/home/fbada/state/shaggy-equities/snapshot.json`, mounted read-only at `/srv/equities/snapshot.json` in the API |
| Ingest endpoint | Remains disabled; no ingest credential was installed |
| Research storage | `/home/fbada/state/stock-datasniffer`, never shared with the crypto database |
| Collector image | `lumsian/stock-datasniffer:equities-20261230` (`34da2ef9268f`) |
| Collector schedule | `stock-datasniffer-equities.timer`: weekdays 22:30 UTC, up to 180 seconds jitter, persistent missed-run handling |

The candidate was validated with six available equities, SPY's 90 bars, 61 live crypto books
and 28 priced crypto assets before Caddy traffic switched. The original service was stopped
after public API verification. Caddy's prior configuration is retained at
`/etc/caddy-lumsian/Caddyfile.before-equities-720d10b`. Other strategy containers were not
restarted or reconfigured during this rollout.

The isolated collector runs with the snapshot directory owner's UID/GID, all Linux
capabilities dropped, no-new-privileges, 0.5 CPU, 768 MiB memory and 64-process limits.
It keeps the existing one-job lock, request budget and atomic snapshot publication.
The initial real VM collection succeeded for all six symbols at
`2026-12-30T10:30:50.403141+00:00`, with latest session `2026-12-29`.
Provider failures retain prior data with degraded/freshness labels; the timer does not
guarantee provider availability or future freshness. The next actual run can be checked with
`systemctl list-timers stock-datasniffer-equities.timer`.

Collector source archive SHA-256:
`9234c58a649c6c0898171dec59a2c4676ce708bb1f588f014de594e063d0dc9c`.
Its isolated image resolved pandas 3.1.2, numpy 2.6.0 and pyarrow 27.0.0. These packages were
not installed into the API image or DEX dependencies. Stock DataSniffer still has no Git
repository; its source remains local, with the deployed collector image/archive providing
this release's reproducible artifact rather than an invented source commit.

## Arbitrage salvage boundary

See `research/arbitrage-boogey/README.md`. Two MIT Solidity references are retained as
non-executable `.sol.txt` files. Unsafe bots and broken V4 contracts were not imported.
Whole-route reserve/profit accounting was corrected in the maintained router and its launch
artifacts, with version-aware bot event accounting. Existing immutable deployed routers
remain unchanged. Optional delayed admission remains a documented restricted-executor
design rather than a whitelist that cannot constrain opaque generic calls.

Historical router checks found code at eight chain/address claims and no code for the
copied Ethereum V2 address on Sepolia. Two historical testnet claims were excluded without a
verified endpoint. Each observed endpoint's `eth_chainId` matched the requested chain before
code was checked at a recorded block. These observations do not establish contract identity
and are not an approved trading list.

The separately requested operational command is `scripts/configure-positive-arbitrage.ps1`.
Its read-only production plan passed. Applying explicit financial limits is a separate
invocation; no arbitrage configuration or live authority was changed here. See
`research/operations/POSITIVE_ARBITRAGE_CONFIGURATION.md`.

## Validation

- App: 1234 passing tests across 170 files, one existing TODO; focused follow-up UI tests
  passed after wording changes. TypeScript and production build passed.
- Router/suite: 33 passing Foundry tests across accounting, Base fork and suite-deployer
  suites. Nine deterministic accounting regressions and real-lender fork coverage.
- Execution utilities: four passing Node tests; operational helper: six passing Python
  tests; PowerShell parsed and its actual default SSH plan ran successfully.
- Market-data service: all 66 Python tests passed before production activation.
- Full-codebase lint: original `05f8e6e` source baseline **0 errors / 0 warnings**; final
  working-tree run **0 errors / 0 warnings**. Baseline used original tracked source contents
  with the same ESLint configuration. The active nested worktree is clean and its existing
  `.claude/worktrees/**` exclusion is retained.
- Changed application UI files pass scoped Prettier. Unrelated pre-existing formatting
  debt is not mass-reformatted: the full format check still flags 53 files, including
  local private bot artifacts that are excluded from Git and deployment. Consequently the
  aggregate `npm run check` is not fully green. Forge still prints the existing `.env` syntax warning and
  an unrelated paymaster AST diagnostic during some commands; the cited compiler/test
  commands completed successfully.
- Browser evaluation passed at desktop, tablet and mobile widths. Actual six-instrument
  success states, SPY/QQQ 90-session charts, selection requests, mobile navigation and
  independent unavailable states were checked; no horizontal overflow at 1440 or 375 px.

No on-chain deployment, wallet signing, order placement or bidder restart was performed.
