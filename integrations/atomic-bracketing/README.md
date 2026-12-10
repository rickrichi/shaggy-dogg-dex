# Atomic bracketing integration

This is a shadow-only MEV Authority plug-in and `/mev` status card derived from
`engine/` in the atomic-order-flow-bracketing project. The integer constant-product model,
slippage bound, heuristic sizing, gas subtraction, builder tip and exit floor
are ported to TypeScript so the existing Node container needs no Python runtime.
The reference solver is heuristic; results are not certified global optima.

Install into the local bot checkout:

```powershell
& ./integrations/atomic-bracketing/install.ps1 -AuthorityRoot ../mev-authority
cd ../mev-authority
npm run typecheck
npm test -- test/atomic-bracketing.test.ts
npm run build
```

For deployment, put `atomic-bracketing.env.example` at
`/etc/mev-authority/atomic-bracketing.env`, configure the Ethereum RPC, router and
model capital, and append `atomic-bracketing` to the existing `AUTHORITY_EXTRA`
selection. If `AUTHORITY_INSTANCES` is explicitly set, append it there too.
Use the authority's existing build/deployment procedure while preserving its live
service images and existing extras. Installation alone does not deploy or enable it.
No keys are required. `BRACKET_MODE=live` is rejected.

Routes already pass through the DEX Vercel and Vite `/api/mev/*` proxies:

- `/api/mev/authority/atomic-bracketing/summary`: full telemetry and ten latest estimates.
- `/api/mev/authority/atomic-bracketing/health`: host block heartbeat.
- `/api/mev/authority/summary`: standard authority overview.
- Agent tool `get_mev_status` with `bot: "atomic-bracketing"`.

The scanner polls full pending blocks, accepts only direct exact-input WETH routes
through the configured standard 997/1000 V2 router, verifies its factory/WETH,
reads pair reserves at one confirmed block, and checks for a reorg before recording
an estimate. It caps RPC work per poll and retries failures on the next poll.
Some RPC providers expose empty or unsupported pending blocks; a healthy block
heartbeat does not imply useful pending-order coverage. The card separately checks
pending-feed freshness and displays scan errors. Local journals contain estimates,
not submissions or realized profit. A target can be reconsidered at a new head.

## Execution limits

The reference `BracketExecutor.sol` entry and exit are separate transactions;
an ordered builder bundle is not an EVM transaction spanning both. Its exit requests
only `wethOutMin`, leaving predicted excess output in the pool. It does not bind
entry inventory, exit pair, target token, block or nonce into one verified plan.
The reference dispatcher does not perform relay bundle
simulation. Consequently this integration does not deploy that executor, import
its signing keys, or connect its dispatcher to live submission.

Before adding live execution: repair and fork-test the executor, obtain complete
target raw transactions, simulate the entire ordered bundle at a pinned parent,
validate token behavior and settlement accounting, and integrate the existing
authority's risk controls, receipts and loss accounting. MEV-Share hash-only hints
are insufficient for a three-transaction entry/target/exit bundle. Base's
sequencer is outside this Ethereum PBS path.

## Ethereum settlement fork coverage

The reference project now includes `contracts/src/OperatorSwapSettlement.sol`
for a separate operator-funded sale. The operator approves an exact token amount
and calls `settle(tokenIn, amountIn, minWethOut, deadline)`. The Ethereum V2 router
sends the full WETH output directly to the operator. The contract checks the wallet's
balance increase, preserves existing inventory and clears the router allowance.
The operator can pause sales and recover custody balances while paused.

From the reference project, run
`forge test --fork-url <archive-ethereum-rpc> --fork-block-number 26596023 -vv`.
The pinned block hash is `0x61a5f660697ff4e3a161555344a22be8422c387b6d552dfea0952d8b00ea0d32`.
Nine fork cases and a deployment smoke test cover payout, rollback, expiry, operator
authorization, residual allowances, consecutive USDT swaps, custody recovery,
oversized legacy tips and pause/resume. The legacy exit still requests only the minimum.

### Rehearse through the bot host

Build the reference contracts with `forge build`, install the plug-in and build the
bot as above. From the DEX checkout run:

```sh
node integrations/atomic-bracketing/fork-check.mjs ../mev-authority ../atomic-order-flow-bracketing
node integrations/atomic-bracketing/fork-check.mjs ../mev-authority ../atomic-order-flow-bracketing --heads=2
```

The default run uses USDT at the pinned block. Each fresh-head run captures a
distinct mainnet block and samples a confirmed USDC-in swap from the preceding
256 blocks. An isolated Anvil node deploys both executors and uses its own wallet
and inventory for the rehearsal. The sample amount is capped at half the test wallet's
USDC. Each node stays pinned while the assertions run.

For an explicit wallet order, the host reads `OPERATOR_SETTLEMENT_ADDRESS`,
`OPERATOR_SETTLEMENT_CODE_HASH` (the trusted deployed runtime hash), and
`OPERATOR_SETTLEMENT_ORDER` once at startup. The JSON order contains exactly
`operator`, `tokenIn`, `amountIn`, `minWethOut` and `deadline`. Encode amounts
and the Unix deadline as decimal strings. The address and hash belong in the
instance configuration, independent of the order. The host checks the deployed
code and operator, simulates the call, estimates gas and simulates the next block
with one operator transaction using `eth_simulateV1`. It writes a timestamped
result to the instance data directory as `operator-settlement-preview.json`.
Only successful results include calldata. An old preview refers to its recorded block.

The harness restricts the host RPC to reads. It checks rejection of the legacy
address, a floor one wei above the quote, and an operator pause. It mines a rejected
sale on the fork, verifies custody, recovers one token base unit and resumes sales.
For the successful sale, the Anvil signer builds a one-transaction bundle and the
harness replays its bytes locally. It compares the payout, gas charge, and WETH
proceeds after gas to the bot simulation. The rehearsal uses the same gas price for
both and has no separate builder payment. Strategy P&L also requires valuing the
USDC or USDT spent. Rehearsals involve no private relay or mainnet transactions.

### Rollout gates

| Stage          | Evidence required to advance                                                                                                                                          |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shadow         | Fork payout and fee reconciliation, clean custody after success and revert, pause and recovery verified.                                                              |
| Mainnet canary | Operator-approved capital, USDC/WETH allowlist, enforced per-sale and daily loss limits, private submission, receipt reconciliation, and a dust pause/recovery drill. |
| Soak           | Agreed time window or landed-fill count with acceptable realized P&L drift, plus explicit approval of larger sizes or additional pairs.                               |
| Production     | Tested consecutive-revert stop, unexpected-balance-drop halt, and asset and allowance alerts.                                                                         |

For future landed sales, the execution result records the next-block simulated
WETH received and gas used, the gas estimate, and signed receipt-minus-simulation
drift for output and gas. These values are included in the host's serialized
execution record and journal. Gas varies with state, so retain the simulation
and receipt when assessing drift; changing a historical baseline does not turn
an earlier failed gate into a pass. A new observation period and any revised
pass criteria need to be agreed before another live soak.

The installed plug-in implements shadow mode. Its capital setting is a model input.
Canary limits, automated stops, private relay inclusion and mainnet dust recovery
are separate from the fork evidence.
