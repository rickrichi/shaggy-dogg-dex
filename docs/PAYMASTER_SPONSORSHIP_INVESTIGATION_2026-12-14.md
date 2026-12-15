# Paymaster source and deployment reconciliation — 2026-12-14

## Production identified

The inspected production URL is https://dex.lumsian.com/paymaster. Vercel resolves it to deployment `dpl_8vBTS892AZMg9vWo6mpiXWr1qPiJ`, at `shaggy-dogg-mdo9cdspv-richardseattle08-9538s-projects.vercel.app`. Vercel reports `source: cli`, `meta.actor: codex`, and no `gitSource` or commit SHA. The browser loads `index-EGNlEE4D.js` and `Paymaster-9hCXMdkg.js`.

The local checkout was at `f614f9b593a6c6696d58e9fc63b977da2316f0ef` on `main`. Its local paymaster history includes `c1df5de` (disable website-signed sponsorship), `e1f445f` and `9d13183` (UI/migration changes). Searches of the available history did not locate the deployed wallet-managed implementation. The Vercel source-file API provided the actual deployed files for comparison; this is source drift from an unrecorded CLI upload, not proof that a particular Git commit was deployed.

The deployed source has an ERC-7677 adapter, wallet-managed `wallet_sendCalls`, and receipt verification absent from local source. Its capability helper catches all request failures and returns false, hiding authorization, unsupported-method, and transport failures behind the same unsupported-wallet warning.

## Read-only checks against production and Base

Observed on 2026-12-15 UTC (2026-12-14 America/Los_Angeles). All public RPC reads used the existing `/api/rpc/base` relay; no private keys were read or changed.

| Check | Observed result |
| --- | --- |
| Base chain | 8453 |
| Active paymaster | `0x9cD40EBa4B0793C43FdF8C5A3272073820f77CB4` |
| Onchain EntryPoint | v0.7, `0x0000000071727De22E5E9d8BAf0edAc6f37da032` |
| Configured and onchain signer | Both `0x852Cd18B109Be741d04bBcb98CB2BD766D9A7d70` |
| Reward token | MRWD, `0xC17227AAa33C54634B6cE7AD0bf33A156563c179` |
| Reward per operation | 100 MRWD |
| Available rewards | 10,000 MRWD |
| EntryPoint deposit | 0.0001 ETH |
| Maximum operation cost | 0.0001 ETH |
| Paused | false |
| Public owner account | `0x9dC0a2E92cC1f08050D2c5F560A45229CcF47C98` |
| Owner delegation | `0xef010063c0c19a282a1b52b07dd5a65b58948a07dae32b` |
| Bundler | Responds to `eth_supportedEntryPoints`, including v0.7 |
| ERC-7677 service | Answers both stub and final-data requests |

A one-base-unit MRWD transfer was encoded for the public owner's delegated account **for simulation only**. The service accepted the policy check and returned sponsor stub data. `eth_estimateUserOperationGas` succeeded (representative response: pre-verification 48,044; verification 47,641; call 21,285; paymaster verification 140,000). A final sponsorship response was then obtained for the estimated operation, and its signature was recovered against the contract's own `sponsorshipMessage`; it matched the onchain sponsor signer. These are gas/policy/signature checks, not an executed transfer or a verified user reward. No `eth_sendUserOperation`, wallet signature, or transaction submission was requested.

The inspection browser has no injected wallet provider. The actual user's raw `wallet_getCapabilities` response and wallet version therefore remain unobserved. The public owner's delegation above is not a claim about which account is connected in the user's browser.

## Corrections

- Merge the deployed wallet-managed transport into the current UI, retaining the newer migration ownership checks and React Query status handling. Remove the unusable website-signed UserOperation path from the operation form.
- Preserve the raw EIP-5792 per-chain response and explicit request errors. Show account, connected chain, Base delegation, response, and error in expandable diagnostics. Retry refreshes configuration, delegation, paymaster state, and wallet support. An account or connector change gets its own query result.
- Keep required sponsorship, atomic execution, zero native transfer value, and disabled paid transaction fallback. Require the existing supported MetaMask delegation and v0.7 paymaster, and check the configured signer against the onchain signer before submission.
- Verify completed batches using public Base receipts and `RewardPaid` logs from the selected paymaster for the submitting account. Keep unconfirmed batches available for status checks rather than inviting resubmission.
- Restore the ERC-7677 endpoint with one shared implementation for Vercel and local/Render. Both stub and final requests go through the existing signer policy, including portfolio balances, allowed actions, cooldown, funds, EntryPoint compatibility, and gas limits. Only this cookie-free endpoint accepts arbitrary wallet preflight origins; signer and administrative routes retain their existing origin restrictions.
- Change `render.yaml` and `server/.env.example` from the old `0x221A…` paymaster to the verified `0x9cD4…` v0.7 address. Production already points to the correct address, so no live credentials or environment values needed replacement.
- Mark config readiness as configuration readiness and disable config-response caching. It is not a promise of successful wallet execution.
- Emit `/build-info.json` with commit metadata when available and a SHA-256 fingerprint of the paymaster sources, including the API adapter. CLI deployments without Git metadata still identify their actual paymaster implementation. `.vercelignore` includes the one shared adapter while keeping the rest of the server and its environment files excluded.

## Validation and remaining boundary

Targeted frontend tests cover supported and unsupported capability responses, request errors, wrong chains, missing Base support, required sponsorship flags, receipt reward checks, the supported transfer form, retry diagnostics, and existing migration/stale-status protections. Targeted API tests cover both ERC-7677 methods, original-policy rejections, EntryPoint/chain/paymaster mismatch, authorization refusal, CORS, and URL redaction. Validation completed: 23 targeted frontend tests and 12 targeted API tests passed (35 total), `npm run type-check` passed, `npm --prefix server run build` passed, the production frontend build passed, and ESLint passed for the changed frontend/API files. A browser smoke check of the production build loaded the correct onchain balances, showed the disconnected-wallet notice, omitted the old blanket restriction, and produced no page errors. The emitted paymaster source fingerprint was `963c3afaca08c2285d4d42185326d5e81382813a63b31369ac38413cffdc49c4`.

Release procedure: deploy the reconciled commit rather than the previously uploaded snapshot. After deployment, compare `/build-info.json`, refresh the wallet support check, and inspect its diagnostics. A wallet that returns no `paymasterService.supported: true` remains blocked; changing server addresses or bypassing the guard cannot grant the wallet that capability. Successful estimation does not establish that the user's wallet can sign or submit a sponsored batch.

Protocol references: [ERC-7677](https://eips.ethereum.org/EIPS/eip-7677), [MetaMask wallet_getCapabilities](https://docs.metamask.com/metamask-connect/evm/reference/json-rpc-api/wallet_getCapabilities/), and [MetaMask wallet_sendCalls](https://docs.metamask.com/metamask-connect/evm/reference/json-rpc-api/wallet_sendCalls/). MetaMask's published capability example describes atomic batching; sponsorship must be discovered separately from the wallet's actual response.
