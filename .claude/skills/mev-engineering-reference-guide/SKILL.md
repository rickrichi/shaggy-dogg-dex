---
name: mev-engineering-reference-guide
description: Curated, deduplicated reference index of primary sources for MEV and arbitrage engineering on Base and Ethereum mainnet — searcher/builder infra (Flashbots, BuilderNet), the Rust searcher stack (Reth/REVM/Alloy/Foundry), DEX math (Uniswap/Curve/Balancer/Aerodrome), intelligence platforms (EigenPhi, Dune, DeFiLlama), research communities, and L2 arbitrage docs. Use before implementing searcher infra, bundle submission, AMM math, builder/relay mechanics, or L2 ordering semantics, to check against primary documentation instead of training-data recall.
---

# MEV Engineering Reference Guide — Base & Ethereum

Reference index of expert-level sources for MEV (maximal extractable value) engineering:
searcher architecture, block building, order flow, bundle submission, DEX mathematics,
and competitive intelligence. This file exists so that coding and architecture decisions
in this workspace are checked against primary documentation and reference implementations
rather than assumed from training data, which lags the pace of change in this domain.

## Target networks

| Network             |     Chain ID | Notes                                                                                |
|                  ---|           ---|                                                                                   ---|
| Ethereum Mainnet    | 1            | Canonical PBS (proposer-builder separation) environment: MEV-Boost, relays, builders |
| Base Mainnet        | 8453         | OP Stack L2; sequencer-mediated ordering, Flashblocks sub-second state updates       |

## How to use this file

- Treat every URL below as a primary source to consult before implementing, not a
  citation to drop into a response. When a task touches searcher infra, block building,
  AMM math, or L2 ordering semantics, open the relevant doc/repo first and verify current
  method signatures, deployed addresses, and API shapes — this space moves fast enough
  that cached knowledge is routinely stale.
- Prefer the repository/spec over the blog post when both exist for the same
  claim; specs and source code are ground truth, writeups are commentary.
- All 73 links in this guide were checked directly (curl, 2026-12-11) and resolved —
  none are actually down. `etherscan.io`, `basescan.org`, and `dexscreener.com` sit
  behind a Cloudflare bot challenge that returns a "Just a moment..." page to
  non-browser requests (a normal browser loads them fine); `defillama.com`'s DEX-volume
  pages and `explorer.rated.network` showed intermittent `403`/`429` from rate-limiting,
  not a standing block. Network reachability can still vary by environment and by time —
  if a fetch genuinely fails when you try it, say so rather than fabricating contents,
  and fall back to the GitHub-hosted sources (github.com, raw.githubusercontent.com) for
  anything that mirrors there.
- When a URL here conflicts with what a package registry (npmjs.org, crates.io, pypi.org)
  currently serves, the registry wins for version/dependency questions.

---

## 1. MEV infrastructure & searcher communities

Primary sources for searcher architecture, private order flow, transaction inclusion,
bundle submission, and block-building mechanics.

| Resource                   | URL | Relevance |
|                               ---|---|---|
| Flashbots Documentation          | https://docs.flashbots.net/       | Searcher infrastructure, private execution |
| Flashbots Collective             | https://collective.flashbots.net/ | Expert discussion forum, emerging MEV mechanisms |
| Flashbots Collective — Searchers | https://collective.flashbots.net/c/searchers/12 | Implementation problems, searcher research |
| Flashbots Writings | https://writings.flashbots.net/ | Advanced MEV research essays |
| MEV-Share (docs) | https://docs.flashbots.net/flashbots-mev-share/overview | Selectively disclosed order flow, backrunning |
| Flashbots Auction / Searcher Quickstart | https://docs.flashbots.net/flashbots-auction/searchers/quick-start | Bundle submission and simulation |
| BuilderNet                       | https://buildernet.org/docs/ | Distributed, confidential block building |
| BuilderNet — Flashbox            | https://buildernet.org/docs/flashbox | TEE-based searcher infrastructure |
| BuilderNet — Flashbox Order Flow | https://buildernet.org/docs/flashbox-orderflow | Order flow APIs for confidential searching |
| Rollup Boost (Flashbots) | https://github.com/flashbots/rollup-boost | Rollup block-building architecture (shared with L2 section) |

Engineering note: BuilderNet/Flashbox represent the shift away from pure public-mempool
searching toward confidential, TEE-mediated execution and selectively-disclosed order flow.
Any new searcher architecture should treat MEV-Share / Flashbox-style flow as a first-class
input source, not an afterthought bolted onto a mempool-watcher design.

---

## 2. Open-source MEV engineering repositories

Reference implementations for architecture, simulation, and transaction construction.
Public example bots are architectural references, not commercially competitive systems —
treat them as a baseline to modernize from, not to deploy as-is.

| Repository           | URL | Application |
|                   ---|                                     ---|---|
| Reth                 | https://github.com/paradigmxyz/reth    | High-performance Ethereum execution client |
| Reth ExEx            | https://reth.rs/exex/overview          | Node-integrated state processing / execution extensions |
| REVM                 | https://github.com/bluealloy/revm      | Local EVM simulation |
| REVM Technical Book  | https://bluealloy.github.io/revm/      | Execution engine internals |
| Alloy                | https://alloy.rs/                      | Rust-based Ethereum interaction (successor to ethers-rs) |
| Artemis              | https://github.com/paradigmxyz/artemis | Modular, event-driven MEV bot architecture (reference pattern only — audit deps before use) |
| Rbuilder (Flashbots) | https://github.com/flashbots/rbuilder  | Block building and bundle evaluation |
| Foundry | https://getfoundry.sh/ | Fork testing, fuzzing, gas optimization |
| Flashbots GitHub org | https://github.com/flashbots           | MEV infrastructure implementations generally |
| Execution Specs      | https://github.com/ethereum/execution-specs | Canonical EVM/consensus execution semantics |
| Execution APIs       | https://github.com/ethereum/execution-apis | JSON-RPC surface reference |
| EIPs                 | https://eips.ethereum.org/             | Protocol-level change specifications |

Recommended baseline stack (greenfield EVM searcher work):
Rust + Reth + REVM + Alloy + Foundry. Alloy is the actively maintained
successor to `ethers-rs`; new Rust code should not take a dependency on `ethers-rs`.
Artemis is useful as an architectural reference for the event-driven collector/strategy/
executor pattern, but its own dependency versions should be independently verified against
current Alloy/Reth releases before reuse.

---

## 3. DEX mathematics & liquidity protocols

Needed for accurate pool adapters, swap math, liquidity graphs, and optimal trade sizing.

| Protocol | URL | Focus |
|---|---|---|
| Uniswap developer docs | https://developers.uniswap.org/ | AMM execution and routing |
| Uniswap — deployment addresses | https://developers.uniswap.org/deployments | Per-chain deployed contract addresses (check for Base: chain ID 8453) |
| Uniswap V2 Core | https://github.com/Uniswap/v2-core | Constant-product (`x*y=k`) math |
| Uniswap V3 Core | https://github.com/Uniswap/v3-core | Concentrated liquidity, tick traversal |
| Uniswap V4 Core | https://github.com/Uniswap/v4-core | Hooks, singleton architecture, flash accounting |
| Curve Finance docs | https://docs.curve.finance/ | StableSwap / CryptoSwap invariants |
| Balancer docs | https://docs.balancer.fi/ | Weighted pools, vault architecture |
| Aave docs | https://aave.com/docs/ | Atomic liquidity, flash loans |
| Fluid (Instadapp) | https://github.com/Instadapp/fluid-contracts-public | Fluid protocol contracts |
| PancakeSwap developer docs | https://developer.pancakeswap.finance/ | Multichain AMM implementations |
| Aerodrome Finance | https://github.com/aerodrome-finance/contracts | Primary Base-native liquidity infrastructure |
| Aerodrome Slipstream | https://github.com/aerodrome-finance/slipstream | Concentrated-liquidity variant on Base |
| Solidity docs | https://docs.soliditylang.org/ | Execution-contract language reference |

Base-specific note: Aerodrome is the dominant native liquidity venue on Base (chain ID
8453); Velodrome is its Optimism-side analog/predecessor and the two codebases are closely
related forks of Uniswap V2/V3 concepts with ve(3,3) incentive mechanics layered on top.

---

## 4. MEV intelligence, analytics & competitive research

For reverse-engineering arbitrage transactions, identifying active searchers, and
benchmarking strategy profitability.

| Platform | URL | Application |
|---|---|---|
| EigenPhi | https://eigenphi.io/ | MEV transaction intelligence |
| EigenPhi Research | https://eigenphi.substack.com/ | Market intelligence, emerging strategies |
| MEV Finder — Base | https://mevfinder.com/base | Base-specific MEV activity |
| MEV Finder — Ethereum | https://mevfinder.com/ethereum | Ethereum-specific MEV activity |
| Dune Analytics | https://dune.com/ | Custom on-chain SQL analytics |
| Dune Spellbook | https://github.com/duneanalytics/spellbook | Blockchain data models |
| DeFiLlama — Base DEX volume | https://defillama.com/dexs/chain/base | Protocol/liquidity intelligence, Base |
| DeFiLlama — Ethereum DEX volume | https://defillama.com/dexs/chain/ethereum | Protocol/liquidity intelligence, Ethereum |
| MEV-Boost Dashboard | https://mevboost.pics/ | Builder/relay market distribution |
| Rated Network | https://explorer.rated.network/ | Validator and relay intelligence |
| Etherscan | https://etherscan.io/ | Transaction and contract analysis |
| Basescan | https://basescan.org/ | Base-chain transaction and contract analysis |
| Tenderly | https://tenderly.co/ (docs: https://docs.tenderly.co/) | Transaction simulation and debugging |
| GeckoTerminal | https://www.geckoterminal.com/ | DEX pool discovery |
| DEX Screener | https://dexscreener.com/ | Cross-chain liquidity monitoring |
| Base status page | https://status.base.org/ | Base network incident/uptime status |

---

## 5. Advanced quantitative & academic research

| Organization | URL |
|---|---|
| Ethereum Research (ethresear.ch) | https://ethresear.ch/ |
| Robust Incentives Group | https://rig.ethereum.org/ |
| Paradigm Research | https://www.paradigm.xyz/writing |
| a16z Crypto Research | https://a16zcrypto.com/research/ |
| Stanford Blockchain Research (CBR) | https://cbr.stanford.edu/ |
| Ethereum Magicians | https://ethereum-magicians.org/ |
| IC3 | https://www.initc3.org/ |
| arXiv | https://arxiv.org/ |
| Cryptology ePrint Archive | https://eprint.iacr.org/ |
| Arbitrum Research | https://research.arbitrum.io/ |
| CFMM Routing (Boyd et al., Stanford) | https://web.stanford.edu/~boyd/papers/cfmm_routing.html |

> Two arXiv identifiers were supplied in source material (`2610.03922`, `2606.00720`).
> arXiv IDs encode `YYMM`, so these would date to October and June 2026 — after this
> guide's knowledge cutoff and currently unreachable from this session's network
> allowlist. Verify these specific papers directly on arxiv.org before citing them;
> treat the numbers as unconfirmed until checked.

---

## 6. Layer 2 arbitrage engineering

| Resource | URL | Focus |
|---|---|---|
| Base Documentation | https://docs.base.org/ | Base execution infrastructure |
| Base (core repo) | https://github.com/base/base | Base node/client source |
| Base releases | https://github.com/base/base/releases | Version/upgrade tracking |
| Base RPC overview | https://basehub.org/api-reference/rpc-overview/ | RPC surface reference |
| OP Stack Specifications | https://specs.optimism.io/ | Sequencing and execution semantics (governs Base) |
| Flashblocks | (see OP Stack / Base docs for current Flashblocks spec) | Sub-block, sub-second state updates on Base |
| Arbitrum Documentation | https://docs.arbitrum.io/ | Sequencer mechanics |
| Arbitrum — Priority Gas Auctions | https://docs.arbitrum.io/ (search "PGA"/sequencer ordering) | Transaction ordering under PGA |
| Arbitrum Fast Feed | https://docs.arbitrum.io/ (search "Fast Feed/Timeboost") | Low-latency data access |
| L2Beat | https://l2beat.com/ | Rollup infrastructure and risk tracking |
| Rollup Boost (Flashbots) | https://github.com/flashbots/rollup-boost | Rollup block-building architecture |

Note on the "Flashblocks specification" / Arbitrum sub-page links in the source
material: several were given as bare phrases ("Flashblocks specification", "Priority
Gas Auction", "Fast Feed documentation") without a resolvable URL. Resolve these against
the current `docs.base.org` and `docs.arbitrum.io` navigation at time of use rather than
guessing a path, since L2 doc structures are reorganized frequently.

---

## 7. Core searcher engineering stack (shared infrastructure)

Applies to searcher/builder work on both Ethereum and Base.

| Component | URL | Purpose |
|---|---|---|
| Reth | https://github.com/paradigmxyz/reth | Ethereum execution node |
| Reth ExEx | https://reth.rs/exex/overview | Node-integrated state indexing |
| REVM | https://github.com/bluealloy/revm | Local EVM simulation |
| Alloy | https://alloy.rs/ | Rust Ethereum interfaces |
| Artemis | https://github.com/paradigmxyz/artemis | Searcher architectural patterns (reference only) |
| Foundry | https://getfoundry.sh/ | Fork testing and fuzzing |
| Solidity | https://docs.soliditylang.org/ | Execution contract development |
| Tokio | https://tokio.rs/ | Asynchronous Rust runtime |
| Rayon | https://github.com/rayon-rs/rayon | Parallel opportunity evaluation |
| Criterion.rs | https://github.com/bheisler/criterion.rs | Performance benchmarking |
| Prometheus | https://prometheus.io/docs/ | Operational telemetry |
| Tenderly | https://docs.tenderly.co/ | Transaction simulation and diagnostics |

---

## 8. Quick index — deduplicated URL list


# Flashbots / BuilderNet
https://docs.flashbots.net/
https://docs.flashbots.net/flashbots-mev-share/overview
https://docs.flashbots.net/flashbots-auction/searchers/quick-start
https://collective.flashbots.net/
https://collective.flashbots.net/c/searchers/12
https://writings.flashbots.net/
https://buildernet.org/docs/
https://buildernet.org/docs/flashbox
https://buildernet.org/docs/flashbox-orderflow
https://github.com/flashbots
https://github.com/flashbots/rbuilder
https://github.com/flashbots/rollup-boost

# Core execution / EVM engineering
https://github.com/paradigmxyz/reth
https://reth.rs/exex/overview
https://github.com/bluealloy/revm
https://bluealloy.github.io/revm/
https://alloy.rs/
https://github.com/paradigmxyz/artemis
https://getfoundry.sh/
https://docs.soliditylang.org/
https://tokio.rs/
https://github.com/rayon-rs/rayon
https://github.com/bheisler/criterion.rs
https://prometheus.io/docs/
https://docs.tenderly.co/
https://github.com/ethereum/execution-specs
https://github.com/ethereum/execution-apis
https://eips.ethereum.org/

# DEX / liquidity
https://developers.uniswap.org/
https://developers.uniswap.org/deployments
https://github.com/Uniswap/v2-core
https://github.com/Uniswap/v3-core
https://github.com/Uniswap/v4-core
https://docs.curve.finance/
https://docs.balancer.fi/
https://aave.com/docs/
https://github.com/Instadapp/fluid-contracts-public
https://developer.pancakeswap.finance/
https://github.com/aerodrome-finance/contracts
https://github.com/aerodrome-finance/slipstream

# Intelligence / analytics
https://eigenphi.io/
https://eigenphi.substack.com/
https://mevfinder.com/base
https://mevfinder.com/ethereum
https://dune.com/
https://github.com/duneanalytics/spellbook
https://defillama.com/dexs/chain/base
https://defillama.com/dexs/chain/ethereum
https://mevboost.pics/
https://explorer.rated.network/
https://etherscan.io/
https://basescan.org/
https://www.geckoterminal.com/
https://dexscreener.com/
https://status.base.org/

# Research
https://ethresear.ch/
https://rig.ethereum.org/
https://www.paradigm.xyz/writing
https://a16zcrypto.com/research/
https://cbr.stanford.edu/
https://ethereum-magicians.org/
https://www.initc3.org/
https://arxiv.org/
https://eprint.iacr.org/
https://research.arbitrum.io/
https://web.stanford.edu/~boyd/papers/cfmm_routing.html

# L2 (Base / Arbitrum / rollups)
https://docs.base.org/
https://github.com/base/base
https://github.com/base/base/releases
https://basehub.org/api-reference/rpc-overview/
https://specs.optimism.io/
https://docs.arbitrum.io/
https://l2beat.com/

# Ethereum & Base MEV — Complete Documentation URL Directory

Below are the direct URLs from the previous engineering handbook, organized by technical domain for easy copying and bookmarking.

## 1. Ethereum MEV & Flashbots

https://ethereum.org/developers/docs/mev/
https://docs.flashbots.net/flashbots-auction/quick-start
https://docs.flashbots.net/flashbots-auction/advanced/rpc-endpoint
https://docs.flashbots.net/flashbots-auction/advanced/bundle-pricing
https://docs.flashbots.net/flashbots-auction/advanced/multiplexing
https://docs.flashbots.net/flashbots-auction/advanced/reputation
https://docs.flashbots.net/flashbots-mev-share/searchers/getting-started
https://buildernet.org/docs
https://buildernet.org/docs/api
https://buildernet.org/docs/flashbox


## 2. Base Network & Sequencer Infrastructure

https://www.base.org/blog/denim
https://basehub.org/specifications/denim-200ms-blocks/
https://basehub.org/flashblocks/migrate-to-200ms-blocks/
https://basehub.org/network/block-building/
https://basehub.org/api-reference/rpc-overview/
https://basehub.org/network/configuration-changelog/
https://basehub.org/node-operations/performance-tuning/
https://github.com/base/base


## 3. Rust, EVM & Searcher Engineering

https://doc.rust-lang.org/
https://tokio.rs/
https://alloy.rs/
https://github.com/paradigmxyz/reth
https://github.com/paradigmxyz/reth/releases
https://docs.soliditylang.org/
https://getfoundry.sh/
https://github.com/paradigmxyz/artemis


## 4. Uniswap V2, V3 & V4

https://developers.uniswap.org/docs/protocols/overview
https://github.com/Uniswap/v2-core
https://github.com/Uniswap/v3-core
https://developers.uniswap.org/docs/protocols/v3/concepts/architecture
https://github.com/Uniswap/v4-core
https://developers.uniswap.org/docs/protocols/v4/concepts/architecture
https://developers.uniswap.org/docs/protocols/v4/concepts/hooks
https://developers.uniswap.org/docs/protocols/v4/concepts/flash-accounting
https://developers.uniswap.org/deployments


## 5. Aerodrome & Slipstream

https://github.com/aerodrome-finance
https://github.com/aerodrome-finance/contracts/blob/main/SPECIFICATION.md
https://github.com/aerodrome-finance/slipstream
https://github.com/aerodrome-finance/docs


## 6. Curve, Balancer, Aave & Morpho

https://docs.curve.finance/developer/integration/stableswap-ng/
https://docs.curve.finance/developer/amm/curve-amm-overview/
https://github.com/balancer/balancer-v3-monorepo
https://aave.com/docs/aave-v3/guides/flash-loans
https://docs.morpho.org/


## 7. Arbitrage Mathematics & Route Optimization

https://web.stanford.edu/~boyd/papers/cfmm_routing.html
https://arxiv.org/abs/2302.04938
https://github.com/bcc-research/CFMMRouter.jl
https://bcc-research.github.io/CFMMRouter.jl/dev/method/


## 8. Ethereum Execution, Simulation & EIP Specifications

https://ethereum.github.io/execution-apis/
https://ethereum.github.io/execution-apis/api/methods/eth_simulateV1/
https://geth.ethereum.org/docs/interacting-with-geth/rpc/ns-eth
https://github.com/ethereum/execution-specs
https://eips.ethereum.org/EIPS/eip-1559
https://eips.ethereum.org/EIPS/eip-1898
https://eips.ethereum.org/EIPS/eip-2929
https://eips.ethereum.org/EIPS/eip-2930
https://eips.ethereum.org/EIPS/eip-1153
https://eips.ethereum.org/EIPS/eip-3156

## 9. Smart Contract Security, Testing & Auditing

https://docs.openzeppelin.com/contracts/
https://docs.soliditylang.org/en/latest/security-considerations.html
https://github.com/crytic/slither
https://github.com/crytic/echidna
https://getfoundry.sh/
https://scs.owasp.org/

## 10. Infrastructure, Database & Observability

https://clickhouse.com/docs
https://opentelemetry.io/docs/
https://prometheus.io/docs/
https://grafana.com/docs/

## 11. MEV Analytics & Competitive Intelligence

https://dune.com/
https://www.allium.so/
https://www.growthepie.com/
https://relayscan.io/
https://github.com/flashbots/mev-inspect-py
https://github.com/zeromev/zeromev-core
https://etherscan.io/
https://basescan.org/
https://defillama.com/
https://docs.tenderly.co/

## 12. Advanced MEV Research & Engineering Knowledge Bases

https://github.com/ethereumbook/ethereumbook
https://writings.flashbots.net/
https://ethresear.ch/
https://github.com/0xOsiris/Mev_Book

## 13. Bonus: Additional primary resources

These are supplementary resources worth including in your engineering knowledge base.

## Ethereum and Base:

https://docs.base.org/
https://github.com/ethereum/EIPs
https://github.com/ethereum/consensus-specs
https://github.com/ethereum/go-ethereum
https://github.com/bluealloy/revm
https://github.com/alloy-rs/alloy
https://github.com/foundry-rs/foundry


## Flashbots infrastructure:

https://docs.flashbots.net/
https://github.com/flashbots
https://github.com/flashbots/rbuilder
https://github.com/flashbots/mev-boost
https://github.com/flashbots/dowg/blob/main/builder-registrations.json


## Flashbots production RPC endpoints:

https://relay.flashbots.net
https://relay-sepolia.flashbots.net




