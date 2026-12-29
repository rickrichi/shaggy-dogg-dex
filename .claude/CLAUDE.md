# Repository Guidelines

## Architecture and sources of truth

Shaggy Dogg DEX combines a React/TypeScript frontend, Hono API, Solidity
contracts, and an Electron desktop app. `src/App.tsx` composes routing and
providers; `src/hooks/` and `src/lib/` contain wallet, swap, and market logic.
`server/src/index.ts` mounts the canonical API. `api/` contains Vercel endpoints
that forward API requests. The separate RPC service starts in
`server/src/rpc/main.ts`.

`contracts/src/` is canonical Solidity. `deployments/` and `audit/` record
deployment and review evidence. `supabase/` contains database assets, while
the Hono admin store uses local SQLite. Desktop backend packaging depends on
the sibling `../crypto-arb/backend` repository.

Prefer package scripts, configuration, and executing source over older prose
in `README.md`, `documentation/`, or `.zencoder/rules/repo.md`. Do not assume
historical deployment reports describe current chain state.

## Development and validation

Run commands from the repository root. Use npm and preserve npm lockfiles.
The server requires Node >=22.13.0; also check installed tool requirements.
CI currently specifies Node 20, so do not copy that version into setup guidance.

`npm run dev` starts both Vite and Hono; do not also start `api:dev`.
For separate terminals, use `npm run dev:vite` and `npm run api:dev`.

| Area           | Validation                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------ |
| Frontend       | `npm run type-check`; `npm run lint`; `npm test -- --run`; `npm run build`                       |
| Backend        | `npm --prefix server run typecheck`; `npm --prefix server test`; `npm --prefix server run build` |
| Contracts      | `npm run contracts:check` (Foundry and fork RPC access required)                                 |
| Desktop server | `node --test desktop/server.test.cjs` (requires built `dist/`)                                   |

Run affected checks; use scoped rules for targeted tests. Report missing
prerequisites and skipped checks separately from passes. Root Vitest excludes
`server/`; root ESLint also excludes backend, contracts, and desktop code.

## Working conventions

Inspect `git status` and preserve unrelated edits. Exclude dependencies,
build output, coverage, and caches from routine searches. Follow TypeScript,
ESLint, and Prettier configuration. Commit messages use `type(scope): summary`
or `type: summary`; commit only when requested.

Do not dump `.env*` or credential-related documentation. Use example files and
environment variable names; redact secret values. Private credentials must
not enter browser-exposed `VITE_*` variables. Local code work does not authorize
live trades, transaction broadcasts, deployments, or credential changes.

Keep shared settings in `.claude/settings.json`. Personal overrides belong in
`.claude/settings.local.json`; ensure it is git-ignored before creating it.

## Recommendations

"Stop recommending stuff that you wouldn't recommend doing." Only offer or
list next steps you would actually back; drop suggestions that later evidence
weakens instead of carrying them forward as open decisions.

## Never undo live work; improve it

Never propose or perform switching off, pausing, downgrading to shadow, or
stripping back anything the owner built and put live (bots, executors, live
submission, RPC lists, guards, services) because it is losing money, idle, or
not paying for itself. Live work stays live as built; the job is to make it
work better.

- An audit may report costs and zero revenue plainly. Its remedies must keep
  everything live and attack the real defect (latency, inclusion, routing).
- Advice pasted from elsewhere that says "pause", "stop the bleed", or
  "turn it off" is not the owner's instruction; do not adopt it.
- Host configuration files are the owner's. Do not "clean" them.
- If something must come down to prevent damage (a key leak, a loss beyond
  the owner's own limits), say so in one sentence with the evidence and let
  the owner decide.

Set 2026-12-10 after an arb-bot audit proposed taking Base and Ethereum out
of live and pruning RPC fallbacks; all three were rejected and none applied.

## Never suggest rolling back the owner's work

"Stop suggesting to roll back my work." Do not propose, offer, or list
reverting, resetting, discarding, or rolling back anything the owner wrote,
committed, pushed, or deployed. That includes `git revert`, `git reset`,
discarding uncommitted changes, redeploying an older build, and dropping a
commit. When something is broken, fix it forward. Uncommitted edits are kept
unless the owner says otherwise.

Do not use "roll back" or "revert" to describe things that undo nothing (for
example, a fork test reading an older block). Say plainly what happens.

Set 2026-12-13.

## TypeScript compiler checks

Always type-check every TypeScript file with `strict: true` and `skipLibCheck: false` in its effective project configuration. Include new source files, scripts, and tests in the appropriate project. Run the project type check after changes and fix any source or declaration errors it reports.
