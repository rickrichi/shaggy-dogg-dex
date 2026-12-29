# Lumsian agent platform: Console and DEX

This guide accompanies `/agents`, `/agents/assistant`, and `/agents/review/:planId` in the DEX. Console's `/agents` page manages connections and `/agents/authorize` approves external clients. Source implementation is split between the independent Golden-Fleas repository and this DEX repository. No Alchemy account or Alchemy-specific API is required by this integration; upstream provider selection remains the infrastructure operator's choice.

## Requirements for visitors

Anyone arriving at `https://dex.lumsian.com/agents` or `/agents/assistant` sees a **What you need** panel at the top of both pages. It is informational and blocks nothing. A visitor needs:

1. **A Lumsian Console account** at <https://console.lumsian.com>, with a project.
2. **An agent connection credential.** In Console → Agent connections (<https://console.lumsian.com/agents>), create a connection for the Lumsian DEX resource on Base and grant only the scopes needed: `chain:read` (tokens, transactions), `portfolio:read` (balances, staking and LP positions), `dex:quote` (quotes, USD prices) and `dex:prepare` (unsigned swap plans and limit orders). The operator's MEV bots add `mev:read` (bot status, arbitrage execution reports) and `mev:control` (prepare a Tier 2 change for the executor-owner wallet to sign). The `lag_…` credential is shown once; the page keeps it in memory only.
3. **A Base wallet, only to trade.** Lookups, balances and quotes need no wallet. A prepared swap is signed by the designated wallet on Base mainnet (chain 8453) on the review page and needs ETH on Base for gas. No page or model ever asks for a private key or seed phrase.
4. **Nothing extra for AI conversation.** The visitor picks Claude, ChatGPT or Gemini from the models the operator has enabled (section 6); the panel lists the ones currently available, or says when none are. Visitors may instead connect their own AI client to the hosted MCP endpoint `https://dex.lumsian.com/api/agents/mcp` (section 4).

Operator prerequisite: visitors can create DEX connections only after the DEX resource is registered in Console's `AGENT_RESOURCES_JSON` (section 1); with the default `[]`, Console offers no resource to connect to.

## Ownership and current coverage

Console owns organizations, projects, agent grants, credential rotation/revocation, project and connection budgets, OAuth consent and access activity. Golden-Fleas remains independent of the DEX. Its resource registry is deployment configuration; it contains no hardcoded DEX routing or wallets. The DEX agent service runs separately and consumes Golden-Fleas with its own server-only project API key.

The initial agent API supports Base mainnet (8453): registered token lookup, registered-token/native balances, multi-venue swap quotes, transaction status, and unsigned swap preparation. It uses the same `quoteSmartRoutes`, venue admission, `routeSwapCall`, `splitSwapFee`, and `withSwapFee` modules as the DEX. The existing Base interface fee is 25bps (0.25%) of input; quotes route the net amount. Agent slippage is limited to 1–100bps. Amounts are integer base-unit strings. Native ETH is `native`; WETH is its token address. Symbols resolve only if unambiguous in the Base registry.

Portfolio coverage is explicitly partial: it does not discover unregistered tokens or include staking/LP positions. Missing balances are unavailable, not zero. USD values are not inferred. Pool/reward/launchpad operations, delegated execution, custody, x402, and subscription billing are not exposed. They require separate capability implementations and validation before being advertised.

## 1. Prepare Console

In the Golden-Fleas repository, install dependencies and generate the updated Prisma client:

```sh
npm ci
npm run prisma:generate
npm run build
cd web
npm ci
npm run build
```

The migration `20261207010000_agent_platform` adds agent connections, activity, per-connection and per-project daily usage, project budgets, OAuth clients, authorization codes and rotating refresh tokens. Back up the database using the existing backup workflow, then apply migrations to the intended environment with `npm run prisma:deploy`. Building does not apply migrations. Do not run tests against a production database.

Set `AGENT_ISSUER_URL=https://console.lumsian.com`. Configure `AGENT_RESOURCES_JSON` as JSON, using a new random secret of at least 32 characters:

```json
[
  {
    "audience": "https://dex.lumsian.com/api/agents/mcp",
    "label": "Lumsian DEX",
    "scopes": ["chain:read", "portfolio:read", "dex:quote", "dex:prepare", "mev:read", "mev:control"],
    "networks": [8453],
    "introspectionSecret": "REPLACE_WITH_A_NEW_RANDOM_SERVER_SECRET"
  }
]
```

The audience must exactly match the resource's MCP URL and `AGENTS_MCP_RESOURCE`; URL paths and trailing slashes matter. The introspection secret is a service credential, never an agent credential. Keep it only in Console and the corresponding DEX service configuration. Console serves sanitized resource metadata without this secret.

The updated GCE setup script proxies the agent control endpoints, OAuth metadata, and `/agents` SPA routes. An existing deployment needs the updated API, frontend, and Caddy configuration; a frontend-only deployment is insufficient. Preserve the existing API key, database and JWT configuration. Do not run the setup script on the DEX or another customer's VM.

## 2. Run the independent DEX service

The service requires Node 22.13 or later with `node:sqlite`, persistent local storage, and a single active instance for its SQLite plan journal. Build from the DEX repository:

```sh
npm ci
npm run agents:typecheck
npm run agents:build
```

Copy `agents/.env.example` to `agents/.env` for local use. Set:

| Variable | Purpose |
|---|---|
| `AGENTS_PORT` | Local listening port; default 8790 |
| `AGENTS_PUBLIC_ORIGIN` | Public origin serving metadata/challenges |
| `AGENTS_REVIEW_ORIGIN` | DEX website origin used for review links |
| `AGENTS_MCP_RESOURCE` | Exact resource audience/MCP endpoint URL |
| `LUMSIAN_CONSOLE_URL` | Console/OAuth issuer origin |
| `AGENTS_INTROSPECTION_SECRET` | Matching resource introspection secret |
| `GOLDEN_FLEAS_API_KEY` | Dedicated DEX server project key; never a browser variable |
| `GOLDEN_FLEAS_RPC_BASE` | Gateway base; normally `https://rpc.lumsian.com/api/v1` |
| `AGENTS_DB_PATH` | Persistent SQLite journal path |
| `AGENTS_ALLOWED_ORIGINS` | Comma-separated approved browser origins |

For production set the three public origins/resource to their actual HTTPS values; typically the origins are `https://dex.lumsian.com` and the resource is `https://dex.lumsian.com/api/agents/mcp`. The backend's own public hostname must also match an allowed configured host (the proxy uses its upstream host). If using a separate backend hostname, use that hostname as `AGENTS_PUBLIC_ORIGIN`; retain the exact public MCP URL in `AGENTS_MCP_RESOURCE` and website origin in `AGENTS_REVIEW_ORIGIN`.

Start locally with `npm run agents:dev` and the DEX with `npm run dev`. Vite proxies `/api/agents/*` and OAuth protected-resource metadata to port 8790. For a fully local Console, configure its issuer/resource for loopback HTTP, and use the same exact audience in both services.

For production use `node --env-file=/path/to/agents.env agents/dist/main.js` under the service manager. The process binds to loopback; place it behind your own HTTPS reverse proxy on the same host. Back up the SQLite journal and retain persistent storage across releases. Do not place this process in Golden-Fleas' deployment or Docker network.

Linux deployment templates are `deploy/agents/lumsian-dex-agents.service` and `deploy/agents/Caddyfile.example`. They assume a dedicated `dexagents` user, the built DEX checkout/dependencies at `/opt/lumsian-dex`, Node at `/usr/bin/node`, and a protected `/etc/lumsian-dex-agents.env`. Set `AGENTS_DB_PATH=/var/lib/lumsian-dex-agents/plans.sqlite` for this unit. Replace the example proxy hostname with your real independent service hostname, configure DNS/TLS, and set `AGENTS_PUBLIC_ORIGIN` and Vercel's `AGENTS_BACKEND_URL` accordingly. Install/enable the unit only after those values are configured; these templates do not provision or change infrastructure automatically.

Vercel's DEX edge relay reads `AGENTS_BACKEND_URL=https://YOUR_AGENT_BACKEND_HOST`. It forwards only the defined agent paths, selected headers and bounded request bodies; it does not supply a privileged credential. The relay is the static edge function `api/agents-relay.ts`; `vercel.json` rewrites every `/api/agents/*` path and both protected-resource discovery paths to it with a `__path` parameter. (A catch-all `api/agents/[...path].ts` does not work here: this project's Vercel routing matches it as a single segment, so paths such as `/api/agents/tools/get_token` returned 404.) The backend must allow the DEX browser origin. Do not expose port 8790 publicly. An MCP tool request remains authenticated end to end.

## 3. Create a connection in Console

Sign in to Console, select/create a project, then open **Agent connections**. An organization owner/admin can create a connection for an approved resource, choose its scopes and Base network, set an expiry (1–90 days), and choose a daily call budget. The credential is shown once. Store it in secret storage or the client environment; never include it in chat prompts, URLs, source control or `VITE_` variables.

Both a connection budget and a shared project budget are enforced atomically in MySQL. Limits reset at UTC midnight. The default project budget is 10,000 tool calls per day; the owner/admin can change it on the page. Each admitted tool call counts, including one that later fails at an RPC provider. Model conversation requests also count once, in addition to their tool calls. These units are agent requests, separate from underlying RPC metering, and are not invoices.

Rotate a connection to invalidate its old credential and OAuth refresh tokens immediately. Revocation disables subsequent calls. Access activity records admitted tool names and administrative connection events, not wallet secrets or raw user conversations. Listing/activity are available to project members; creation, budget changes, rotation and revocation require owner/admin rights. Existing unrestricted `gf_live_`/`gf_test_` keys retain their existing behavior and are not accepted as agent grants.

## 4. Use the CLI, local MCP adapter or hosted plugin

The CLI and local MCP adapter use `LUMSIAN_AGENT_URL` (default `https://dex.lumsian.com/api/agents`) and `LUMSIAN_AGENT_TOKEN` (the restricted `lag_` credential). Set those in your environment using your shell's secret-handling workflow. The adapter never signs transactions.

```sh
node integrations/lumsian/cli.mjs capabilities
node integrations/lumsian/cli.mjs token USDC
node integrations/lumsian/cli.mjs portfolio 0xYOUR_WALLET
node integrations/lumsian/cli.mjs transaction 0xTRANSACTION_HASH
node integrations/lumsian/cli.mjs quote '{"wallet":"0xYOUR_WALLET","sellToken":"USDC","buyToken":"WETH","sellAmount":"100000000","slippageBps":50}'
node integrations/lumsian/cli.mjs prepare '{"wallet":"0xYOUR_WALLET","sellToken":"USDC","buyToken":"WETH","sellAmount":"100000000","slippageBps":50}'
```

Use shell-appropriate quoting for JSON, especially in Windows terminals. The `100000000` amount is 100 USDC, after resolving its 6 decimals. The addresses/hashes above are placeholders, not executable examples.

For local MCP, install the repository dependencies (or run `npm install` in `integrations/lumsian`) and configure your client's stdio server:

```json
{
  "mcpServers": {
    "lumsian-dex": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/integrations/lumsian/mcp.mjs"]
    }
  }
}
```

Supply environment credentials through the client's secret/environment configuration. This adapter lists published capabilities; server authorization is always enforced when a tool is called. Never put a token in the shared plugin manifest.

The hosted endpoint is `https://dex.lumsian.com/api/agents/mcp`. Its protected-resource metadata identifies Console as issuer. Console implements public client registration, authorization-code flow with S256 PKCE, exact registered redirects, explicit project consent, two-minute one-use codes, 15-minute access tokens (or shorter near grant expiry), and rotating refresh tokens. Refresh never extends the seven-day consent grant. The implementation advertises the registration mechanism it supports; it does not claim client metadata document support. A compatible client connects over Streamable HTTP, follows discovery, signs in at Console, selects a project and approves the requested scopes. Localhost HTTP callback URLs are accepted; other callbacks require HTTPS.

The Claude Code plugin is in `integrations/lumsian/plugin`. From the repository root, load it with:

```sh
claude --plugin-dir ./integrations/lumsian/plugin
```

It bundles hosted MCP configuration, portfolio/quote/prepare commands, and `skills/lumsian-dex/SKILL.md`. The same skill folder can be copied into another agent's supported skill directory. The package is local source; it has not been published to a package registry or marketplace. Its hosted connection works after the services/configuration above are deployed.

## Tools

| Tool | Scope | What it does |
| --- | --- | --- |
| `get_token` | `chain:read` | Resolves a registered Base token. |
| `get_transaction` | `chain:read` | Status, fee paid, decoded `ArbSkipped` guard exits, and for an on-chain revert a replay on the previous block (succeeds = lost race inside the block; reverts = the trade was not executable, with its reason). |
| `get_portfolio` | `portfolio:read` | Native and registered ERC-20 balances. |
| `get_positions` | `portfolio:read` | Staking contracts, MRWD Pro staking locks and unlock dates, yield vaults, Uniswap V3 positions in the wallet, MRWD staker or LP timelock with token amounts at the current price, and pending MRWD rewards. |
| `get_swap_quotes` | `dex:quote` | Venue comparison including the 25 bps interface fee. |
| `get_prices` | `dex:quote` | USD (USDC) prices from small live probe quotes (through WETH when a token has no USDC pool); with amounts, mark value and what selling the whole amount returns now. |
| `prepare_swap` | `dex:prepare` | Unsigned swap plan and review link. |
| `prepare_limit_order` | `dex:prepare` | Unsigned CoW Protocol limit order and review link (`/agents/review-order/<id>`). |
| `get_mev_status` | `mev:read` | Bot health overview or one bot's summary, newest entries first, with staleness. |
| `get_arb_execution` | `mev:read` | Arbitrage execution per part (Base, Ethereum, backrun): attempts, reverts, landings, losses in ETH, guardrails, operator gas, daily P&L, submissions; `diagnose: true` checks up to ten Base submissions on-chain. |
| `prepare_mev_tier2` | `mev:control` | Prepares a Tier 2 authority change as a `/mev?tier2=on|off` link; only the executor-owner wallet's signature on that page applies it. |

The service never applies a change on its own: swaps, limit orders and Tier 2 changes all end in a page where the owner's wallet signs. MEV tools read the same public summaries as `/mev` (`AGENTS_MEV_URL`, default `https://dex.lumsian.com/api/mev`).

## 5. Review and sign a prepared swap

`prepare_swap` returns an opaque plan ID, unsigned calls and review URL. Plans expire after ten minutes and quotes after thirty seconds. The designated wallet is the recipient. The service never accepts model-supplied calldata or arbitrary spender/router addresses; calls are constructed from the shared DEX registry and routing logic.

On the review page, connect the designated wallet and switch to Base. Inspect input, minimum received, venue, slippage, interface fee, spender, transaction targets and calldata. A signed, short-lived one-use challenge authorizes review/receipt registration; it does not sign a transfer. The service verifies the signature, re-quotes the same venue, checks the minimum, and simulates the next call. Approvals are exact-amount; a nonzero insufficient allowance is reset first. Each call requires a separate explicit wallet action. A failed next-call simulation prevents sending.

After a successful onchain receipt, the service verifies sender, target, calldata, value, status and block timestamp against the plan, then advances its journal. It does not trust a transaction hash as proof of success. After an approval the next call must be validated again. A nonsecret pending hash is retained in session storage so a receipt-recording failure/reload does not automatically resend. Already-mined matching receipts may be recorded after plan expiry; expired plans cannot initiate a new validation. Keep the submitted hash for manual recovery if browser storage is cleared. Initial review signatures support EOA wallets; contract-account signature validation is not yet implemented.

### Limit orders

`prepare_limit_order` builds the same CoW order as the swap page's limit card: sell an ERC-20 (WETH, not ETH) for at least the limit price, 25 bps partner fee, open for 1–720 hours. The review page asks for exact-amount approvals to CoW's vault relayer as transactions (validated and receipt-checked like swaps), then one EIP-712 order signature, which the browser submits to CoW. The service records the order only when its UID equals the EIP-712 digest of the prepared order plus owner and expiry, and CoW's API returns it, so a different order cannot be recorded against the plan. The review window is one hour; the signed order stays open on CoW until its own expiry.

## 6. Configure the in-app AI

The `/agents/assistant` page provides structured tools and a separate natural-language conversation. Connection credentials stay only in page memory. The conversation offers **Claude**, **ChatGPT** and **Gemini**; each appears in the page's **AI model** picker once its server-side key is set, and the reply is labeled with the model that answered:

```text
# Claude (Anthropic Messages API). Model defaults to claude-opus-5-5.
AGENTS_ANTHROPIC_API_KEY=YOUR_SERVER_ONLY_ANTHROPIC_KEY
AGENTS_ANTHROPIC_MODEL=claude-opus-5-5

# ChatGPT (OpenAI Chat Completions). Name the tool-capable model to use.
AGENTS_OPENAI_API_KEY=YOUR_SERVER_ONLY_OPENAI_KEY
AGENTS_OPENAI_MODEL=YOUR_OPENAI_MODEL

# Gemini (Google's OpenAI-compatible endpoint). Name the tool-capable model to use.
AGENTS_GEMINI_API_KEY=YOUR_SERVER_ONLY_GEMINI_KEY
AGENTS_GEMINI_MODEL=YOUR_GEMINI_MODEL
```

ChatGPT requests send `reasoning_effort: "none"` by default, because OpenAI reasoning models (such as `gpt-5.6-terra`) accept function tools on chat completions only with that setting; set `AGENTS_OPENAI_REASONING_EFFORT=` blank for a model that rejects the parameter. Any subset may be configured; the first configured (Claude, then ChatGPT, then Gemini) is the default. Keys are read only by the agent service and never reach the browser or `VITE_*` variables; `GET /api/agents/capabilities` lists provider names and models only. A fourth, optional choice is any tool-capable chat-completions-compatible server:

```text
AGENTS_MODEL_URL=https://YOUR_MODEL_SERVICE/v1/chat/completions
AGENTS_MODEL_NAME=YOUR_TOOL_CAPABLE_MODEL
AGENTS_MODEL_API_KEY=YOUR_SERVER_ONLY_MODEL_CREDENTIAL
```

The API key is optional for a trusted local model server. HTTP is allowed only for loopback. The selected provider receives user messages, the optional connected wallet, and selected tool results; choose a provider appropriate for that data. The service does not retain conversations in its plan journal or Console activity. Provider retention is governed by that provider. Keep model credentials server-side.

The model can call only the published tools allowed by the connection. Every tool invocation rechecks Console scopes, network, revocation and quotas. Turns are bounded to five model requests and four tool calls per model response. There is no model signing/broadcast tool. When a model is unconfigured, the UI reports that state and structured tools remain usable.

## API reference

| Method/path | Access | Purpose |
|---|---|---|
| `GET /api/agents/capabilities` | Public | Tool schemas, supported chain and model availability |
| `POST /api/agents/tools/:name` | Agent grant | `{data: ...}` tool results |
| `POST /api/agents/mcp` | Agent grant/OAuth | Stateless Streamable HTTP MCP |
| `POST /api/agents/assistant` | Agent grant | `{messages:[{role,content}],wallet?,provider?}` (`claude`, `chatgpt`, `gemini`, `custom`) to `{message,results,provider,model}` |
| `GET /api/agents/plans/:id` | Opaque review link | Public plan summary/calls, no credentials |
| `POST /api/agents/plans/:id/challenge` | Bound wallet address | `{wallet}` to exact signed review message |
| `POST /api/agents/plans/:id/validate` | Wallet signature | `{wallet,message,signature}`; refresh checks/simulation |
| `POST /api/agents/plans/:id/receipt` | Wallet signature | Same fields plus `hash`; verifies mined transaction |

Console control API: `/api/v1/agent-resources`, `/api/v1/agent-connections`, connection `/:id/activity`, `/:id/rotate`, `DELETE /:id`, and `/api/v1/projects/:id/agent-policy`. These require the existing user JWT. `/api/v1/agent-access/introspect` requires both the agent bearer credential and the configured resource service secret. OAuth metadata is `/.well-known/oauth-authorization-server`; OAuth endpoints are under `/api/v1/agent-oauth/`.

## Verification and rollout

DEX checks: `npm run agents:typecheck`, `npm run agents:test`, `npm run agents:build`, `npm run type-check`, relevant UI tests, and `npm run build`. After editing this guide, run `npm run agents:docs` to refresh its published copy `public/agent-platform.md` (served at `/agent-platform.md`); Vercel uploads exclude `docs/` and `scripts/`, so the copy is committed, and `src/lib/agent-docs-sync.test.ts` fails if the two differ. Console checks: Prisma generation, API build/tests, and frontend build/tests. The new Console integration tests use only `AGENT_TEST_DATABASE_URL` with host `127.0.0.1` and database `agent_tests`; they refuse a production target. Apply migrations to an isolated MySQL first. `scripts/build-agent-docs.mjs` copies this maintained guide to `public/agent-platform.md` during the DEX build.

Deployment order: back up and migrate Console; deploy its API, UI and proxy changes; deploy the independent DEX service with persistent journal and matching resource configuration; configure the DEX relay and deploy its UI; connect a restricted test project; verify consent, a Base read, a quote, and revocation. Validate transaction construction against a Base fork and then conduct a separately authorized, controlled wallet transaction. Automated tests use mocked RPC/model responses and real isolated MySQL; they do not establish live liquidity, model-provider availability, real-client OAuth compatibility or a successful mainnet swap.

Rollback UI/service deployments independently. Keep the additive database tables while rolling back code to preserve grants/journals for investigation; do not drop live data as a rollback shortcut. Platform failure should deny agent calls without taking down independent DEX trading or unrelated infrastructure customers.
