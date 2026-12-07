---
description: Prepare an unsigned Base swap for human wallet review.
argument-hint: sell-token buy-token amount wallet-address
---
Resolve and confirm the user's intended tokens, amount, recipient wallet and slippage, then call prepare_swap. Return the reviewUrl and plan summary. Preparation is not execution. Only the user's connected wallet signs on the review page.
