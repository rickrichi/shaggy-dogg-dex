# Arbitrage Boogey: retained references and regression cases

The old project remains outside the DEX. This directory is research material, excluded from
Vercel uploads and never imported by the application or Foundry source tree. No legacy bot,
credential, dependency tree, V4 executor, or router address was added to the trading runtime.

## How the useful parts were integrated

| Original material | Integration in the maintained project |
| --- | --- |
| `TokenWhitelistManager.sol` | Retained as a non-executable reference. The policy boundary and cancellation/ownership requirements below are deliberate prerequisites for a future restricted executor. |
| Basic V2 example | Retained as `.sol.txt` educational material. Tests exercise the real maintained router's final minimum-profit requirement, lender repayment, idle reserves, and atomic rollback. |
| Broken V4/multi-pool executor | Regression requirements are applied to whole-route accounting and the existing V4 encoder/settlement suite. The broken executor is not copied. |
| Bot scripts | Failed/zero quote regressions and a directly tested single-flight execution loop, including receipt completion and retry after failure. No original bot is imported or run. |
| Router lists | Historical observations in `router-observations.json`, with the actual RPC chain ID checked before each code observation. These are not an execution allowlist. |

The legacy scripts contain embedded credential material; their source and `.env` were not
copied into this repository. The two `.sol.txt` references contain no credentials and retain
their original MIT identifiers. Their checksums and original relative paths are in
`provenance.json`.

## Profit accounting implemented in the maintained router

`AtomicFlashArbitrageRouter` accounting version 2 requires:

```
final borrowed-asset balance >= pre-loan balance + principal + lender premium + minimum profit
new profit = final balance - pre-loan balance - principal - lender premium
```

Only newly created profit is paid. A profitable intermediate swap cannot conceal an overall
loss. A failed route rolls back all swaps and preserves idle borrowed-asset reserves. The loan
callback must match an active loan and can be consumed only once. Gas remains a caller cost:
the caller must include its conservative gas/bid allowance in the requested profit floor.

The new router and suite-deployer launch artifacts are compiled from this source. The
approved-version registry retains old versions and adds the new compiler runtime hash under
an `accounting-v2-<creation hash prefix>` build label. This label identifies local bytecode;
it does not claim a deployment. Existing immutable on-chain routers are unchanged.

`scripts/arb-engine.mjs` negotiates the accounting version. Legacy payout events still have
the prior reserve subtracted; version 2 events already exclude it. RPC failures do not silently
select legacy accounting. The existing fresh-data, live-mode, signer, lender, and loss checks
remain in place. The engine was not started during this integration.

## Optional delayed admission policy

The existing generic executor accepts opaque arbitrary calls. Checking a token list at the
loan entry point would not constrain tokens or targets touched by those calls. Consequently,
a token whitelist was not presented as protection for this executor. Operators retain the
non-borrowed-token powers documented in `audit/KNOWN-ISSUES.md`.

A future restricted executor should use these admission rules together:

1. An explicit owner and two-step ownership transfer administer proposals and removals.
2. Proposal records a token and a 24-hour ready time; duplicate proposals fail atomically.
3. The owner can cancel pending proposals; re-proposal starts a new full delay.
4. Approval cannot occur before the ready time. Removal revokes admission immediately and
   cancels any pending proposal. Events identify every transition.
5. Typed execution adapters enforce admission for the borrowed asset, every input/output and
   intermediate token, plus separately approved targets/selectors. Opaque calls remain
   disabled in that restricted mode. Test every dispatcher and callback boundary.

These are design requirements, not an active on-chain admission policy. A standalone
whitelist contract without these execution constraints would add administration without the
intended protection.

## Regression coverage

- `contracts/test/AtomicFlashProfitAccounting.t.sol`: losing routes with reserves, unmet
  profit floors, lender fees, reserve-preserving payouts, final multi-pool accounting, atomic
  rollback, loan context reset, and callback replay rejection.
- `contracts/test/FlashRouterBaseFork.t.sol`: real Base Aave/Uniswap/Aerodrome paths and the
  idle-balance regression. Fork tests manufacture pool conditions; passing them is not proof
  that a profitable market opportunity exists now.
- `scripts/arb-engine-safety.test.mjs`: overlap coalescing through receipt completion,
  recovery from unavailable quotes, and version-aware realized profit.
- `src/lib/amm/matrix-quotes.test.ts`: reverted, malformed, wrong-ABI and zero-output quotes
  remain unavailable rather than becoming zero-priced opportunities.
- `src/lib/amm/uniswap-v4.test.ts`: real Universal Router action encoding, native settlement,
  output currency, interface fees, minimum output and multi-hop behavior.
- `scripts/lib/flash-executor-risk.test.ts`: enforced pending-transaction, spending, failure
  and retained-profit gates. Existing tests already covered these conditions, so no duplicate
  circuit-breaker feature or unconnected V4 settings were introduced.

## Historical router observations

The report records chain ID, observed block, code existence and runtime hash. Code presence
does not establish contract identity, correct ABI, liquidity, successful execution, or trust.
The copied Ethereum V2 address has no code on Sepolia in this observation. Goerli and the
historical BSC testnet claim were excluded because no corresponding verified registry endpoint
was available. The BSC mainnet address labeled Uniswap in old notes is recorded as a Pancake
claim rather than propagated into production configuration.

Official protocol interface references:

- [Uniswap V4 PoolManager](https://github.com/Uniswap/v4-core/blob/main/src/interfaces/IPoolManager.sol)
- [Uniswap V3 SwapRouter](https://github.com/Uniswap/v3-periphery/blob/main/contracts/interfaces/ISwapRouter.sol)
