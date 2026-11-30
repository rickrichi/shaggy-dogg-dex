# Limit Orders via CoW Protocol (2026-11-30)

The `/swap` page's **Limit** tab, previously a disabled "Limit · Soon" preview, now places real limit
orders on **Base (8453)** and **Ethereum (1)**. Orders are settled by
[CoW Protocol](https://cow.fi): the user signs an order off-chain and CoW's solvers fill it only at
the limit price or better, before it expires.

Status: implemented and tested locally. **Not committed, not deployed, and not yet checked in a browser.**

## Why CoW Protocol

| Option | Why it wasn't chosen |
| --- | --- |
| Our own limit-order contract plus a keeper | Needs a new mainnet contract that holds user approvals (audit risk), a deployment, and a funded keeper wallet that pays gas. |
| 1inch Limit Order Protocol | Its order book API needs an API key. Without it we would have to run our own order book and filler. |
| **CoW Protocol** | Audited settlement contract already live on both chains. Public order book API with no key. Solvers fill orders and pay the gas. |

With CoW, the DEX deploys no contract, runs no keeper and holds no funds. Running it costs us nothing.

## User flow

1. Pick a sell token (any ERC-20 token), a buy token, an amount, a limit price and an expiry (1 h,
   24 h, 7 d, 30 d, or custom up to 1 year).
2. **Approve:** the first time, the user approves the exact sell amount to CoW's vault relayer. This is
   the only on-chain transaction and the only gas the user pays.
3. **Sign:** the user signs the EIP-712 order in their wallet. Signing is free.
4. The order is submitted to the CoW order book and the card links to it on CoW Explorer.
5. **Your limit orders** lists the wallet's recent orders (open, filled, cancelled or expired) and
   refreshes every 30 s. Open orders have a **cancel** button. Cancelling is a free, off-chain signed
   cancellation that takes effect for solvers immediately.

Notes shown to the user:

- Native ETH cannot be *sold*, because a signed order can only pull ERC-20 tokens, so the card tells
  them to sell WETH instead. Native ETH *can* be the buy token: CoW pays it out unwrapped.
- "Use market price" and the "% vs market" readout come from a live CoW quote with fees included.
- A limit set below market shows a warning: the order fills almost at once, at market price or better.

## Order parameters

| Field | Value | Reason |
| --- | --- | --- |
| `kind` | `sell` | Sell exactly the amount entered. |
| `buyAmount` | sellAmount × limit price, **rounded up** | A fill can never come in below the typed price. |
| `partiallyFillable` | `false` | Fill-or-kill: the order fills completely or not at all. |
| `feeAmount` | `0` | Limit orders carry no signed fee; CoW takes its fee from surplus above the limit. |
| `receiver` | the signer | Proceeds go back to the user's own wallet. |
| `appData` | keccak256 of `{"appCode":"Shaggy Mutt DEX","metadata":{"orderClass":{"orderClass":"limit"}},"version":"1.3.0"}` | Tags the order as a limit order from this DEX. The full JSON is sent with the order. |
| `sell/buyTokenBalance` | `erc20` | Plain ERC-20 balances (no Balancer vault). |

## Verified contract addresses

Both addresses are the same on Base and Ethereum. They were checked on-chain on 2026-11-30:
`domainSeparator()` equals the hash of the domain the code signs with, and `vaultRelayer()` returns
the relayer below.

| Contract | Address |
| --- | --- |
| GPv2Settlement (EIP-712 verifying contract) | `0x9008D19f58AAbD9eD0D60971565AA8510560ab41` |
| GPv2VaultRelayer (approval spender) | `0xC92E8bdf79f0507f65a392b0ab4667716BFE0110` |

EIP-712 domain: `name "Gnosis Protocol"`, `version "v2"`, `chainId` 8453 or 1,
`verifyingContract` = settlement.

API endpoints used:

| Chain | Base URL | Explorer |
| --- | --- | --- |
| Ethereum | `https://api.cow.fi/mainnet` | `https://explorer.cow.fi/orders/<uid>` |
| Base | `https://api.cow.fi/base` | `https://explorer.cow.fi/base/orders/<uid>` |

- `POST /api/v1/quote`: market price for the "Use market price" button.
- `POST /api/v1/orders`: submit a signed order; returns the order UID.
- `GET /api/v1/account/{owner}/orders?limit=20`: list the wallet's orders.
- `DELETE /api/v1/orders`: signed off-chain cancellation (`OrderCancellations { bytes[] orderUids }`).

The browser calls the CoW API directly; nothing goes through our Hono `/api` server.

## Files

| File | Change |
| --- | --- |
| `src/lib/limit/cow.ts` | **New.** Addresses, EIP-712 domain and types, app data, `minBuyAmount`, `buildLimitOrder`, and the quote, submit, list and cancel API calls with CoW error parsing. |
| `src/lib/limit/cow.test.ts` | **New.** 11 tests covering price conversion across decimals, rounding up, input validation, signature recovery, request body format, error surfacing and quote fee handling. |
| `src/components/swap/LimitOrderCard.tsx` | **Rewritten** from a preview into a working card: balance check, exact approval (using the existing `approvalSequence`, which handles USDT-style tokens), signing, submission, order list and cancel. Handles connecting the wallet and switching network. |
| `src/pages/Swap.tsx` | Limit tab enabled; the tab is now controlled and renders `LimitOrderCard`. |
| `src/pages/Swap.defaults.test.tsx` | Now expects an enabled **Limit** tab instead of the disabled "coming soon" one. |
| `.claude/rules/frontend.md` | Replaced the "limit orders are preview-only" rule with the CoW design constraints. |

## Verification (2026-11-30)

- **On-chain:** the domain separator and vault relayer match on Base and Ethereum (see above).
- **Live API:** a Base quote returned 100 USDC → 0.0603 WETH. An order signed by an unfunded
  test key (Anvil #0) was rejected only with `InsufficientBalance`. That means CoW accepted the
  signature, app data and order format, and no order was created.
- **Tests:** `npx vitest run src/lib/limit src/pages/Swap src/components/swap` passes 36 tests.
- **Lint, formatting and build:** `eslint` and `prettier --check` are clean for the new files, and
  `npm run build` succeeds.
- **Pre-existing issues not touched by this change:**
  - One type error at `src/pages/Swap.tsx:603`: `SwapCard`'s `approveHash` under
    `exactOptionalPropertyTypes`. It is present on `HEAD`.
  - `Swap.tsx` was not Prettier-formatted on `HEAD`.
- **Not yet done:** a manual check in a browser (dev server and wallet) and a real funded order.

## Economics

- Users pay gas only for the one-time approval. CoW's fee comes out of surplus above their limit.
- The DEX earns nothing on these orders as built. CoW app data supports a partner fee, but adding one
  is a business decision and has not been implemented.

## Remaining steps

1. Open `/swap` → **Limit** in the dev server (`npm run dev`) and check the card with a wallet.
2. Commit and push. The site deploys through Vercel, so pushing to `main` may publish it.
