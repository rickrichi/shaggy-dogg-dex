# Preserve the owner's live-trading intent

Richard's preference, confirmed on 2026-12-29: account connection and application
improvements are intended for live operation. Do not assume he wants trading disabled.

- Preserve configured live operation while connecting accounts, diagnosing problems,
  maintaining services, or improving the interface.
- Do not set `ARB_LIVE_TRADING=false`, select paper/shadow mode, pause an executor,
  or disable execution controls as an unrequested precaution.
- When Richard explicitly requests live mode, prepare and configure live mode using
  his selected accounts and endpoints. Keep credentials private and retain his
  existing budgets, execution checks, and order-confirmation controls.
- Account connection, live-mode configuration, and submission of an actual order
  are separate actions. Submit orders only with the required explicit authorization.

For this connection task, Richard explicitly requested live Kraken and Alpaca operation.
