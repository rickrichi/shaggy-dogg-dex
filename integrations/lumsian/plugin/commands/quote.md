---
description: Compare Lumsian Base swap venues.
argument-hint: sell-token buy-token amount wallet-address
---
Resolve the tokens with get_token, convert the requested amount using the verified decimals, then call get_swap_quotes. Report minimum received, the existing 25bps interface fee, venue and expiry. Ask for missing trade parameters; do not infer the wallet or amount.
