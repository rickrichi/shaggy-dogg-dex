# Base flash executor

This dedicated worker targets router `0x218ae62391c697b38fd6e8770266af1d64f55b3f` on Base, Aave pool `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5`, and profit recipient `0x9dC0a2E92cC1f08050D2c5F560A45229CcF47C98`.

The checked-in profile is **shadow only**. Its 1,000 USDC quote size and $1 screening target are simulation assumptions, not approved trading limits. No ETH is spent, no funds are borrowed, and no signing key is loaded in shadow mode. The deployed container has no key or live flag. There is no promise of a profitable opportunity.

## Operation

The worker rotates through both directions of USDC/WETH/cbBTC, USDC/WETH/AERO and USDC/WETH/VIRTUAL Uniswap V3 triangles. It searches fee tiers, reads the current Aave premium, builds an exact-input cycle and simulates the complete flash operation. The final swap and flash callback enforce the repayment and profit floor. An on-chain deadline rejects late inclusion. Aave oracle prices convert the configured USD target and ETH gas allowance to USDC without assuming its dollar peg.

This initial strategy covers these V3 cycles only; it does not place CEX orders or run the existing liquidation/MEV service. The on-chain router cannot borrow an outstanding balance: flash principal and premium must be repaid within the same transaction. Failed transactions can still cost gas.

## Local checks

Set a read RPC as BASE_RPC_HTTP. Credentials belong in the process environment or an ignored environment file, never JSON, command arguments, logs or Git.

```powershell
npm run bot:flash:preflight
npm run bot:flash:shadow -- --once
# To use the existing ignored read-RPC environment:
npx tsx --tsconfig scripts/tsconfig.json --env-file=.env.private-routing scripts/base-flash-executor.ts --once
npm run bot:flash:build
```

The preflight prints a public unsigned setOperator transaction if authorization is missing. It never sends that transaction. The configured dedicated operator is `0xc1c3d6552231DB22A22Bdf513C0833024FF3f42B`. Never substitute the admin signing key.

## Shadow deployment

Build produces a self-contained Node bundle and public profile in `.tmp/flash-executor-release`. Upload only that release and install-shadow.sh to the chosen host, then run:

```sh
sh /path/to/install-shadow.sh /path/to/flash-executor-release
```

The isolated Docker service `lumsian-flash-shadow` restarts after host/container failures, uses a persistent `/state` directory, has bounded CPU/memory and log rotation, and exposes no ports. The installer refuses to overwrite a different deployment unless --update-inactive is supplied and no container exists. The Compose file is an optional equivalent for hosts with the Compose plugin. It does not touch `mev-authority` or `market-data`.

```sh
docker logs --tail 30 lumsian-flash-shadow
docker stop lumsian-flash-shadow
```

## Required before live activation

1. Obtain explicit limits for maximum USDC borrowed per trade, minimum net USD profit, daily ETH gas allowance and per-trade ETH fee allowance. Set those positive values in an external profile and set mode to live. Every quote size must be within the borrowing cap. The checked-in profile deliberately leaves all four unset.
2. Confirm the dedicated key is exclusive to this executor. Provide OPERATOR_PRIVATE_KEY securely to a separate live service. Provide BASE_RPC_HTTP and a protected submission endpoint using PRIVATE_BASE_RPC_HTTP and PRIVATE_BASE_RPC_PROVIDER; verify the provider's MEV-protection setting separately. The endpoint health check proves chain/authentication, not ordering protection or inclusion. Signed transactions never fall back to a public endpoint.
3. Have the router admin review and sign the unsigned setOperator transaction. Verify authorization on-chain. Keep only the approved operational gas allowance in the operator wallet. Do not fund the router with loan principal; its USDC balance must be zero before trading to prevent old funds from subsidizing losing routes.
4. Re-run the preflight and bounded shadow scans with the exact approved profile. Inspect successful simulations and fee estimates. A live flag is an additional explicit gate, even when the profile says live. A private submission provider and profitable live conditions must still be available.
5. On Linux install flock (util-linux); the worker holds a kernel lock across container restarts. Start a separately reviewed live service with `node worker.mjs --profile /secure/live-profile.json --state-dir /persistent/live-state --live`. Its environment needs the dedicated key; the shadow service must stay keyless. Never use the shadow state directory for live trading.

## Budget, crash recovery and stopping

The daily budget uses UTC days and conservatively charges the entire fee reservation for every signed submission, including reverts and transactions that cost less. It is never replenished from reported profit. L2 gas is limited explicitly; L1 data/operator fees are reserved at three times their current estimate. These latter fees can change before inclusion and are not protocol-capped by maxFeePerGas. A fee overrun halts further signing. Accordingly, the daily policy is a conservative dispatch limit, not an absolute guarantee against an L1 fee spike; the isolated operator balance also limits available funding.

A state file and process lock allow one pending transaction per worker. The signed hash and nonce are fsynced before broadcasting. Receipts are reconciled against Base's safe head and canonical block; actual L2, L1 and operator fees and USDC payouts are journaled. Unknown submission results, fee overruns or two consecutive reverts halt further signing. No automatic fee-bumping or replacement transactions are sent. Hourly attempt limits and prior spending survive restart. Do not delete state to clear limits.

Create a `STOP` file in the mounted state directory to suspend new work. The process stays alive and checks pending transactions. Removing STOP resumes only if no persistent halt exists. To clear a persistent halt, stop the service, inspect the saved transaction hash and on-chain nonce/receipt, and resolve the cause before editing state. Never clear a pending record merely because an RPC timed out. Stopping the process cannot cancel an already-broadcast transaction; its deadline and on-chain output limits still apply.

RPC and simulation exceptions are logged by category without credential-bearing URLs or raw provider messages. A lack of profitable quotes is normal and spends no transaction gas.
