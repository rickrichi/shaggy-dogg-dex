# Live, not simulated

Set by Richard on 2026-12-19: "not simulate. Only live from now on per my
configurations."

## Rule

- When Richard asks to run, deploy, launch, or check something, do it live on
  mainnet using the values in his configuration files (for example
  `config/base-mainnet.json`, his env files, his live RPC lists). Do not
  substitute a fork run, dry run, `forge script` without `--broadcast`, or any
  other simulation for the action he asked for.
- Do not offer a simulation, rehearsal, or dry run as a next step or as a
  stand-in for going live.
- When the action is a transaction Claude cannot sign (his wallet holds the
  key), prepare the exact live command with his configured values and hand it
  to him to broadcast. Do not run a simulation in its place.
- Each live broadcast still goes ahead only on Richard's go-ahead in chat, as
  the project instructions require for deployments, trades, and transactions.

## Scope

This governs how Claude works for Richard. It does not remove simulation that
is part of his products: Dispatch's exact-path check, the bots' pre-send
`eth_simulateV1` and recheck guards, and section 22 (F) of
`flash-loan-mathematics.md` stay as built. Removing them would undo his work.
