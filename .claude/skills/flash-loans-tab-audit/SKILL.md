---
name: flash-loans-tab-audit
description: Findings from the 2026-12-18 audit of the Arbitrage Flash Loans tab (dex.lumsian.com/arbitrage/flash-loans) — five verified errors with evidence and fixes, what already works, and the Uniswap V3 + Aerodrome cycle search that followed. Use before fixing, reviewing, or extending the Flash Loans tab, its route search, or its Dispatch path.
---

# Flash Loans Tab Audit — 2026-12-18

Page: https://dex.lumsian.com/arbitrage/flash-loans
Code audited: `main` at `3010358` (pushed), `src/pages/Arbitrage.tsx` and the flash
search modules. Read-only: no wallet connected, nothing sent.

## Verdict

The money path is sound. The route search, Aave's fee, the pre-dispatch profit
check and the simulation are correct. Five errors are in routing and in the
labels shown to the user.

At the audit (before the fixes and the Aerodrome search), live result at
block #72226863: 8 assets, 2 directions, 4 sizes; 64 routes
screened and 64 complete paths verified. None was positive before gas. The best
was USDC → WETH → cbBTC → USDC on 3,125 USDC, at −7.32 USDC (−0.234%). Dispatch
sends nothing in that state.

## What works

- **Route search.** Every middle asset, both cycle directions, and the entered
  amount plus ½, ¼ and ⅛ of it, all quoted at one block.
- **Aave fee.** The 0.05% premium is read live from the pool and charged on
  each size.
- **Profit check before the wallet.** Dispatch holds unless the route covers
  principal + Aave fee + the user's minimum profit + gas (L2 and L1).
- **Pre-flight simulation.** The exact `executeGenericArbitrage` call is
  simulated before signing.
- **Contract guard.** `AtomicFlashArbitrageRouter` reverts unless the route
  ends with principal + premium + `minNetProfit`; profit goes to the wallet
  (`recipient: address`).

## Errors

**All five are fixed and live. Do not re-report or re-fix them.** Each entry
below records what the audit found on 2026-12-18 at `3010358`. Its **Fixed**
line names the commit and the test that fails if the error returns. If one of
those tests fails, the error has come back: fix it forward to match the
**Fixed** line. Do not change the test to match the old behaviour.

### 1. `/arbitrage/flashloans` opens the Pair Matrix

- **Where:** `TAB_ALIASES` in `src/pages/Arbitrage.tsx`.
- **Evidence:** the aliases are `flash-loans`, `flashloan` and `flash-loan`.
  The unknown `flashloans` falls back to `/arbitrage/matrix`, which the live
  page showed.
- **Fix:** add `flashloans: "flashloan"`.
- **Fixed** in `a30de20`. Guarded by `src/pages/Arbitrage.test.tsx`
  (`TAB_ALIASES.flashloans`) and by "opens from /arbitrage/flashloans" in
  `src/pages/Arbitrage.flashloan.test.tsx`.

### 2. "VIP Staking Fee Discount Tier" has no effect

- **Where:** the `vipTier` select (default "Tier 3: Gold (50% Fee Discount)").
- **Evidence:**
  - Neither `handleExecuteLiveFlashLoan` nor `FlashPreviewBox` reads
    `flashVipTier`.
  - `contracts/src/AtomicFlashArbitrageRouter.sol` and `AaveFlashBorrower.sol`
    contain no tier or discount logic.
  - Aave's premium and Uniswap's pool fees cannot be discounted by SD staking.
  - The only reader, `calculateAaveFlashArbitrage` (`sdStakedTier`), discounts
    pool fees. It runs only when `market.flashQuote === undefined`, and the
    Autopilot always passes `flashQuote`.
- **Fix:** keep the control. Label it "no fee discount applies on-chain yet"
  until a discount exists in a contract.
- **Fixed** in `a30de20`: the note "No fee discount applies on-chain yet"
  (`data-testid="vip-tier-note"`). Guarded by "states what the controls and
  the router actually do" in `src/pages/Arbitrage.flashloan.test.tsx`.

### 3. "DAI Stablecoin" can never be borrowed

- **Where:** the `flashAsset` select.
- **Evidence:** Aave V3 Pool `0xA238…c5d1` `getReservesList()` on Base returns
  15 reserves: WETH, cbETH, USDbC, wstETH, USDC, weETH, cbBTC, ezETH, GHO,
  wrsETH, LBTC, EURC, AAVE, tBTC and syrupUSDC. DAI
  (`0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb`) is not among them. Picking DAI
  always ends in "borrow USDC or WETH".
- **Fix:** keep the option, labelled "not an Aave Base reserve".
- **Fixed** in `a30de20`. Guarded by the same test (the option's exact label).

### 4. The router description names the wrong venues

- **Where:** the paragraph under "Arbitrage Router Contract".
- **Evidence:** it says "triangular arbitrage across Uniswap V2 & Aerodrome",
  but Dispatch builds one three-hop Uniswap V3 cycle (`v3ExactInputStep`
  through SwapRouter02).
- **Fix (2026-12-18):** describe the Uniswap V3 cycle it actually runs.
- **Fixed** in `a30de20`, then reworded in `47546e9` when Dispatch began
  running Uniswap V3 **and** Aerodrome hops. Since the Arbitrum and Aero work
  (2026-12-19) the text names the selected chain's venues: on Base "each hop on
  a Uniswap V3, Aero or Aerodrome pool", on Arbitrum "a Uniswap V3 or Aero
  pool". Do not narrow it back. Guarded by the same test (the Base phrase
  present, no "Uniswap V2").

### 5. The Dispatch footer misstates the guard and the cost

- **Where:** the text under "Dispatch Live Aave Flash Loan".
- **Evidence:** it reads "If net profit doesn't cover the 0.05% fee, the EVM
  reverts with $0 capital loss."
  - The page holds unless the route covers Aave's fee **and** the minimum
    profit target **and** gas, all before the wallet opens.
  - A transaction that does revert on-chain still pays its gas.
- **Fix:** state those three checks, and that a revert costs only gas.
- **Fixed** in `a30de20`. Guarded by the same test ("…covers Aave's fee, your
  minimum profit and…", "only its gas", no "$0 capital loss").

## Minor

Both fixed in `a30de20`. The least-losing label is guarded by "calls the size
least-losing when no route is profitable". The loading toast ("…of up to
25,000 USDC…", never "Requesting Live") is guarded by "dispatches the selected
smaller borrow on exactly the quoted pools", added 2026-12-19. Both tests are
in `src/pages/Arbitrage.flashloan.test.tsx`.

- The loading toast says "Requesting Live 25,000 USDC…" even when the search
  picked a smaller size. The history entry and the logs already show the
  amount actually borrowed.
- With every route negative, "Principal Borrowed (best size)" shows the
  smallest size, because it loses least. "Least-losing size" would be more
  exact in that state.

## Opportunity (implemented, see Status)

At the audit, the flash search quoted Uniswap V3 pools only. On the Cross-DEX tab, Aerodrome
Slipstream (CL) pools were repeatedly the best sell or buy-back venue, and the
tick-spacing-100 pool's dynamic fee was 0.0115–0.0247% on 2026-12-18. Adding
Aerodrome CL hops to the flash cycle search is the change most likely to
surface a profitable route.

## Status

Fixes 1–5, the loading-toast wording and the least-losing label were made on
2026-12-18 in `src/pages/Arbitrage.tsx`, with tests in
`Arbitrage.flashloan.test.tsx` and `Arbitrage.test.tsx`. Removing the
`flashloans` alias fails two of them. Before the fixes, the facts were
re-checked on Base: 15 Aave reserves and no DAI, a 5 bps flash premium, and no
discount logic in either contract. Type-check, lint, 838 tests and the build
passed. Committed and pushed as `a30de20` (2026-12-18); a live browser check
confirmed every fix.

The opportunity shipped as `47546e9` (2026-12-19), live on the site:

- `src/lib/amm/venue-cycles.ts` discovers each pair's pools from the factories
  (Uniswap V3 fee tiers; Aerodrome CL by tick spacing; Aerodrome volatile and
  stable) and quotes every one on any hop, mixed freely. Pool discovery is
  cached for 10 minutes; if discovery fails, the pools are quoted blind.
- Two-hop cross-venue round trips run alongside the three-hop cycles in both
  directions: 100 routes over 17 pairs, up from 64.
- The search is exact: one quote per pool per hop, each at the amount that
  pool would receive. `venue-cycles.test.ts` checks it against a brute-force
  search over every pool sequence.
- Dispatch builds steps from the same hops (`venueCycleSteps`): adjacent
  Uniswap hops join one path. Each step after an Aerodrome hop spends 2 bps
  less than its quote, and that dust stays in the router (`rescueTokens`).
- Live after deploy, at block #72383256: best route USDC → USDT → USDC
  (Uniswap V3 0.01% / Aerodrome CL ts1), −2.30 on 3,125 USDC. The best
  all-Uniswap cycle was −7.53. The exact steps of a route like it, simulated
  with `eth_simulateV1`, returned the quoted output exactly.
