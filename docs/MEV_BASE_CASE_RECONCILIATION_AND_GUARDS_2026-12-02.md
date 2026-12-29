# Base Case Audit, Journal Reconciliation, and Pre-Flight Guards (2026-12-02)

This note archives the findings from the `base_case/` review (`the_case.md`, `LiquidationGuard.sol`,
`ExecutorV2GuardMixin.sol`, `LiquidationGuard.t.sol`, `reconcile_unaccounted.sql`) and documents
the implementations landed in `D:\aave-mev` and `D:\aave-base-mev`.

**Audit correction (2026-12-02):** The initial completion and restart-attribution claims below
were too strong. The original V6 at `0xCfc5783c447fE29c3b6C9097130F985BB4Cf6e95`
contained a full-precision arithmetic defect. Corrected source and artifacts were tested in
section 4 and subsequently deployed with the user's explicit approval; see section 5.

---

## 1. Live Reconciliation Findings (`D:\aave-mev`)

Running `npm run arb:reconcile -- --url https://dex.lumsian.com/api/mev/arb/summary` (`scripts/reconcile-unaccounted.ts`) against production confirmed:

| Scope | Attempts | Accepted | Landed | Reverted | Not Included | Pending | Unresolved | Computed Gap | Recent Rows (`submissions`) | Staleness |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `chain:base` | 30 | 30 | 3 | 27 | 0 | 0 | 0 | 0 | 25 | 3 s |
| `chain:ethereum` | 159 | 159 | 0 | 0 | 157 | 0 | 2 | 2 | 25 | 4 s |
| `backrun:ethereum` | 246,937 | 245,975 | 0 | 0 | 237,804 | 0 | 8,171 | 8,171 | 25 | 3 s |

- **Historical accounting snapshot:** `reportedPending` was `0` and `reportedUnresolved === computedGap` (`2` on Ethereum, `8,171` on Backrun). This equality follows from the counter formula and does not prove restart attribution or absence of accounting leaks. The journal reassessment in section 4 replaces the earlier blanket attribution.
- **`submissions` rows exist:** Each scope exposes `chains[].submissions` and `backrun.submissions` (25 rows each), not `submissions/recent`.
- **Pipeline health:** All three loops are fresh (3–4 s lag vs. wall clock); the earlier `09:17Z` observation came from reading an offline snapshot 30 minutes after capture.
- **Tooling:** `D:\aave-mev\scripts\reconcile-unaccounted.ts` (`npm run arb:reconcile`) ports the 5-bucket SQL reconciliation logic to stream `arb-base.jsonl`, `arb-ethereum.jsonl`, `arb-backrun.jsonl`, and `arb-summary.json` (tested in `test/reconcile-unaccounted.test.ts`).

---

## 2. Base Arbitrage Pre-Flight Guard (`D:\aave-mev`)

The 27 Base reverts in `the_case.md` came from the cross-DEX arbitrage bot (`ProfitTooLow`), not Aave liquidations. To make lost Base races cheap without risking bundle inclusion bids on Ethereum:

- **Contract (`contracts/src/ArbExecutorV6.sol`, 23,889 bytes deployed):**
  - Inherits `ArbExecutorV5` with zero added storage slots (preserving slots `0..5` for `eth_call` state overrides).
  - Adds `executeGuarded`, `executeFundedGuarded`, `executeRouteGuarded`, and `executeRouteFundedGuarded` accepting `GuardParams { uint64 maxBlockNumber, bool softFail }`.
  - Checks `block.number > maxBlockNumber` **before** `allowedQuote` or `PoolManager.unlock`, and checks a provable mathematical spot-price upper bound (`getReserves()` for V2, `slot0()` + `mulDivUp` for V3, `extsload` for V4) before flash-borrowing or swapping.
  - On Base (`softFail = true`), emits `ArbSkipped(quote, reason, observed)` and returns `0`. Earlier gas figures were internal-call mock measurements, not comparable full production receipt costs. No production savings percentage has been established.
  - On Ethereum bundles (`softFail = false`), reverts with `ArbGuardSkipped(reason, observed)` so builders drop the bundle at zero cost.
- **Bot & Deploy Wiring:**
  - `src/arb/executor.ts`, `src/arb/live.ts` (`ARB_GUARD_MAX_LATE_BLOCKS_<CHAIN>`, default `0` until V6 is deployed), `src/arb/submission.ts` (decodes `ArbSkipped` so a soft-failed `status: "success"` receipt is recorded as a low-cost loss rather than a false landed trade), `scripts/deploy-arb.ts` (`ARB_CONTRACT=v6`), and `deploy/gce/pack.sh`.
  - Verified by `contracts/test/ArbExecutorV6Guard.t.sol` (8/8 Foundry tests) and `test/arb-guard.test.ts`.
- **Live Base Deployment & VM Rollout (2026-12-02 11:12 UTC):**
  - Deployed `ArbExecutorV6` on Base mainnet at `0xCfc5783c447fE29c3b6C9097130F985BB4Cf6e95` (tx `0x897bcb5715701bf9698901bd12466ffab284f33e1ae73c8b70b34ef8e3f423b9`), verified `owner` (`0x9dC0…7C98`), `operator` (`0x804E…00Be`), `beneficiary` (`0x9dC0…7C98`), `USDC`/`WETH` quote permissions, and live `executeGuarded` soft-fail.
  - Updated `/etc/uni-arb.env` (`ARB_EXECUTOR_BASE=0xCfc5783c447fE29c3b6C9097130F985BB4Cf6e95`, `ARB_GUARD_MAX_LATE_BLOCKS_BASE=8` / ~1.6 s at Base's 200 ms cadence) and rolled out `ARB_IMAGE=aave-mev:arb-v6-guard` (`mev-authority` image `aave-mev:mev-authority-3358512ff9`).
  - Rollback saved at `/etc/mev-authority/ROLLBACK-before-arb-v6-guard`.

---

## 3. L2 Liquidation Pre-Flight Guard (`D:\aave-base-mev`)

For flash-funded Aave V3 L2 liquidations:

- Ported `contracts/src/LiquidationGuard.sol` and `contracts/src/ExecutorV2GuardMixin.sol` into `D:\aave-base-mev`.
- Integrated `ExecutorV2GuardMixin` into `contracts/src/AaveL2LiquidationExecutor.sol` via `executeGuarded(plan, maxBlockNumber, maxHealthFactor, softFail)` (8,587 bytes deployed), pinning `market = address(aavePool)` so the operator key still cannot specify arbitrary external call targets and keeping storage slots `0..2` intact.
- Verified with `powershell -File scripts/forge.ps1 unit` (20/20 Foundry tests passing). Gas comparisons were mock internal-call benchmarks. The original bot still submitted `execute`; the corrected source now simulates, estimates, and submits `executeGuarded`, and credits actual receipt events rather than simulated profits. This source change requires a subsequent rollout with a compatible guarded liquidation executor.

## 4. Corrective implementation and deployment readiness

- Corrected V6's 512-bit remainder borrow from `gt(remainder, 0)` to `gt(remainder, prod0)`.
  Boundary tests and two fuzz properties exercise exact division, remainder rounding, invalid
  denominators, and overflowing products against an independent limb-arithmetic reference.
- Guards are attached before final scanner verification. Guarded plans cannot reuse unguarded
  measurements; the exact final plan is simulated and estimated. Signing does not refresh or
  attach a guard, and refuses a configured guard that was not supplied by the scanner.
- Successful guard skips record zero payout, zero builder bid, and negative observed gas fees
  in settlement. Receipt journals include executor, execution gas price, and reported L1 fees.
- Every new journal row carries its process session, and startup records explicit boundaries.
  The reconciler also recognizes legacy `start` records, separates future targets from observed
  heads, preserves unknown-head cases, and does not resolve different transaction hashes merely
  because they share an opportunity ID.
- The liquidation driver verifies guarded ABI support, uses a fixed block deadline through both
  simulations and signing, rejects zero-profit soft skips, and decodes skipped/landed receipts.
  Landed profit comes from the receipt; skipped transactions receive no profit credit.
- Keyless Base readiness check: corrected runtime **23,887 bytes**, deployment estimate
  **5,381,101 gas**, inherited production roles/quotes checked, expired soft-fail and hard-fail
  simulations passed. This readiness check did not broadcast; section 5 records the subsequent deployment.
- Applied and hash-verified 22 corrective files in the two bot repositories, preserving pre-apply
  backups under `.tmp/base-case-fixes/before-apply`. Both TypeScript checks pass. Post-apply
  Vitest results: arb **490 passed, 8 skipped, 0 failed**; liquidation **20 passed, 0 failed**.
  Foundry results: V6 **15 passed**, including **20,000 fuzz cases**; liquidation **20 passed**.
- Built both release archives, syntax-checked the bundles, built the local Docker image
  `aave-mev:fixed-v6-ready`, and smoke-tested its reconciliation utility with networking disabled.
  [release-manifest.json](base-case-validation/release-manifest.json) records archive hashes,
  image identity, and the explicit not-deployed status. No keys are included in the archives.

Read-only production reassessment at **2026-12-02 11:36:57 UTC** streamed the actual journals
under `/app/data/arb-ethereum` in `mev-authority`:

| Scope | Accepted journal rows | Resolved journal rows | Remaining classification |
| --- | ---: | ---: | --- |
| Base arb | 30 | 30 | None |
| Ethereum arb | 161 | 159 | 2 with restart/session evidence |
| Blind backrun | 244,894 | 236,738 | 8 missing targets; 8,148 overdue without session evidence |
| Priced backrun | 1,190 | 1,166 | 24 overdue without session evidence |

The journal has **8,180 unresolved backrun acceptance rows**, while the snapshot reports a
backrun counter gap of **8,174**. These are not interchangeable quantities; historical counter
rebasing and repeated acceptance of identical transactions require separate investigation.
No counters or journals were rewritten, and no universal restart explanation is claimed.

Validation outputs are stored in [base-case-validation](base-case-validation/): the production
reassessment, replacement readiness, receipt scan, and test results. `arb:receipt-costs` reports
observed execution and reported L1 fees only. An event-only scan cannot find reverted calls;
their transaction hashes must come from journals. The initial scan found no V6 trade/skip events
in its recorded block interval. Production savings remain unmeasured.

Rollout sequence: deploy the corrected V6 artifact; verify runtime, constructor roles and quotes;
roll out the matching scanner/submission bundle with the replacement address; roll out the
liquidation driver only with a guarded executor; collect receipt costs and outcomes under both
addresses before making an economic comparison. Keep the existing rollback configuration and
avoid resetting risk or lifetime accounting state.

## 5. Approved production deployment (2026-12-02)

The user explicitly requested commit, push, and production deployment. Release source is pushed:

| Repository | Branch | Commit |
| --- | --- | --- |
| `rickrichi/aave-mev` | `combined-2026-11-27` | `938cf05ef9f5f9d91046db14da9f02e01be54295` (release `af595e3`, then remote-history merge with no source-tree change) |
| `rickrichi/aave-base-mev` | `main` | `a2262bab692fee5948ff1d8bfbcf1f54c94c5dd5` |
| `rickrichi/mev-authority` | `main` | `f9ce6d113971a6bb06fa5d73034b019ce087a953` (production plugin port and projected-block parent pinning) |

The production host embeds its own `src/plugins/aave-l2/live.ts`; updating the standalone
Base repo alone would not update live liquidation behavior. The authority plugin now contains
the guard, final calldata and gas verification, receipt accounting, and existing priority bidding
and loss limits. Guards are opt-in per authority instance; Base is set to eight blocks while other
instances retain their existing entrypoints. Projected guarded sends use `eth_simulateV1` at the
priced parent block, with the same calldata and future block context for payout and gas; they fail
closed if the RPC cannot measure them. All **61 authority tests** and its TypeScript check pass.

Both replacements are deployed on Base and checked against the exact runtime returned by
constructor simulation, plus owner, operator, beneficiary, fixed dependencies, quote permissions
where applicable, and an expired guarded operator call:

| Contract | Address | Deployment transaction |
| --- | --- | --- |
| Corrected ArbExecutorV6 | `0x52fd2973b490a2c810e090967501f1effea3eae6` | `0x3184b6eb7a8ce4318dc2a4cc76704f6120ee5ec6b9a925f582aa1444dd171b9f` |
| Guarded AaveL2LiquidationExecutor | `0x1167fdaf7fbc99d341d4b703bc339a6456b58338` | `0x6c20a4dec61c21779bbe753d8365653899c7145be8c9255bf4a807fa0c80ce8f` |

The dedicated existing deployer paid creation gas; operational roles were copied from the old
contracts. No keys were copied into release artifacts or logs. Deployment receipt details are in
[production-deployment.json](base-case-validation/production-deployment.json).

The unified container `aave-mev:mev-authority-59e4fe51c0` receives the corrected arb bundle and updated authority
plugin, with both new addresses configured. Base arb and Base liquidation guards are set to
eight blocks; liquidation's health-factor ceiling is `1e18`. Risk files, journals, and the existing
data volume are preserved. The Base arb risk loss remained `81478894833644` wei after restart.
New journal rows carry the current session ID. A read-only projected expiry simulation against
the actual configured production RPC succeeded and returned a gas measurement.

Rollback, including the original authority bundle and root-only configuration backups, is saved at:

```sh
sudo bash /var/lib/mev-releases/before-guards-938cf05-584a5f6/rollback.sh
```

The latest [production-health.json](base-case-validation/production-health.json) records endpoint
health, live addresses, restarts, and heartbeat timestamps. Monitor startup includes full account
health scans before block watching. Receipt-cost reports remain observational; no trade savings
percentage is claimed from deployment receipts or from a window with no trade/skip receipts.

At **12:12:41 UTC**, Base liquidation had completed its initial scan and reported a fresh block
heartbeat at **12:12:35 UTC**, in live mode with the new guarded executor. Base and Ethereum arb
were healthy with MEV-Share connected. Eleven of twelve authority instances were healthy; the
Arbitrum shadow monitor was still completing its initial scan, with no restart or startup error.
At **12:14:12 UTC**, the authority health endpoint returned **200**, `ok: true`, and **12/12 healthy**.
Every instance reported a fresh heartbeat, zero restarts, and no startup error. Base liquidation's
latest heartbeat was **12:14:08 UTC**.
[production-runtime.json](base-case-validation/production-runtime.json) records the matching
deployed bundle/module hashes, pinned projected-block logic, current session IDs, preserved risk
counter, and successful production-RPC projected expiry measurement.

### Restart clarification

No additional restart was needed after this rollout. The deployment had already recreated and
started the unified `mev-authority` container, which started its hosted services. All twelve
instances subsequently passed health checks at **2026-12-02 12:14:12 UTC**.

The reported **zero restarts** refers to each hosted instance's restart counter after startup:
none had entered an automatic failure/restart cycle. It does not mean the deployment skipped
the container restart. This records the verified post-deployment state, not a new live health check.
