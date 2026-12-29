import { useEffect, useState } from "react";

import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Bot, ChevronDown, ExternalLink, Loader2 } from "lucide-react";
import { avalanche } from "viem/chains";

import { AtomicBracketingCard } from "@/components/mev/AtomicBracketing";
import { AuctionBidderCard } from "@/components/mev/AuctionBidder";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CHAIN_CONFIG } from "@/config/chains/config";

import { LiquidationCaptureCard } from "./LiquidationCapture";
import MevArb from "./MevArb";

import type { ReactNode } from "react";

// Read-only summary published by the aave-mev searcher on the market-data VM. vercel.json forwards
// /api/mev/* there; in development Vite proxies it.
export const MEV_SUMMARY_PATH = "/api/mev/summary";
/** Same liquidator, run against SparkLend (an Aave v3 fork) as its own container. */
export const SPARK_SUMMARY_PATH = "/api/mev/spark/summary";
const STALE_MS = 120_000;

export interface OpportunityRow {
  t: string;
  block: string;
  user: string;
  hf: number;
  pair: string;
  funding: string;
  profitEth: number;
  gasEth: number;
  netEth: number | null;
  decision: string;
  /** Exact settlement-asset economics; absent on older bot builds. */
  settlementSymbol?: string;
  settlementProfit?: number;
  profitRaw?: string;
  bribeEth?: number;
  lifecycle?: "simulated" | "submitted" | "landed" | "realized";
  realizedProfit?: number | null;
  realizedProfitEth?: number | null;
  tx?: string;
}

export interface CompetitorRow {
  t: string;
  block: string;
  tx: string;
  user: string;
  liquidator: string;
  pair: string;
  seenByUs: boolean;
}

export interface WinnerStats {
  txs: number;
  bonusEth: number;
  paidEth: number;
  shareP25: number | null;
  shareMedian: number | null;
  shareP75: number | null;
}

export interface WinnerRow {
  t: string;
  block: string;
  tx: string;
  liquidator: string;
  pairs: string[];
  bonusEth: number;
  paidEth: number;
  share: number | null;
  afterOracleUpdate: boolean;
}

export interface MevSummary {
  version: 1;
  mode: string;
  chain: string;
  startedAt: string | null;
  updatedAt: string;
  lastBlock: string | null;
  lastBlockAt: string | null;
  borrowersIndexed: number;
  hotAccounts: number;
  blocksProcessed: number;
  blocksSkipped: number;
  totals: {
    opportunities: number;
    viable: number;
    simFailed: number;
    /** Why simulations failed (replay, revert, rate_limited…). Absent on older bot builds. */
    simulationFailureReasons?: Record<string, number>;
    submissions: number;
    competitorLiquidations: number;
    competitorSeenByUs: number;
    errors: number;
    rateLimited: number;
  };
  /** Chainlink SVR oracle-update backruns. Absent on bot builds before 2026-11-11. */
  oracle?: {
    hints: number;
    unreplayable: number;
    aaveUpdates: number;
    positionsPushedUnder: number;
    opportunities: number;
    viable: number;
    simFailed: number;
    submissions: number;
    competitorTargets: number;
  };
  /** What winning liquidators earned and paid block builders. Absent on older bot builds. */
  winners?: {
    oracleBackruns: WinnerStats;
    other: WinnerStats;
    recent: WinnerRow[];
  };
  best: OpportunityRow | null;
  /** Preferred aggregate name; legacy builds expose only sumProfitEth. */
  simulatedOpportunityTotalEth?: number;
  sumProfitEth: number;
  recentOpportunities: OpportunityRow[];
  recentCompetitors: CompetitorRow[];
  decisions: Record<string, number>;
  /** Aave V4 Gold Spoke liquidations (shadow). Absent on bot builds before 2026-11-20. */
  spoke?: GoldSpokeSummary;
}

export interface GoldSpokeRow {
  t: string;
  block: string;
  user: string;
  hf: number;
  debt: string;
  legs: string[];
  funding: "morpho" | "aave";
  profitEth: number;
  gasEth: number;
  bribeEth: number;
  netEth: number | null;
  decision: string;
}

export interface GoldSpokeSummary {
  borrowers: number;
  withDebt: number;
  lowestHf: number | null;
  updates: number;
  /** Deprecated producer alias for cumulativeUnderObservations. */
  pushedUnder: number;
  currentlyUnder?: number;
  uniqueEverUnder?: number;
  freshCrossings?: number;
  cumulativeUnderObservations?: number;
  collateralDrivenCrossings?: number;
  debtDrivenCrossings?: number;
  minRequiredGoldMove?: number | null;
  tenSmallestRequiredMoves?: number[];
  maxObservedGoldMove?: number | null;
  opportunities: number;
  viable: number;
  simFailed: number;
  liquidatableSeen: number;
  competitorLiquidations: number;
  /** True only when we had priced that exact borrower via an oracle hint in the last 10 minutes — not discovery coverage. */
  competitorPricedRecently: number;
  /** True once a verified Gold Spoke executor is configured: bundles are sent. */
  live?: boolean;
  submissions?: number;
  accepted?: number;
  rejected?: number;
  rejectionReasons?: Record<string, number>;
  recent: GoldSpokeRow[];
  recentCompetitors: Array<{
    t: string;
    block: string;
    tx: string;
    user: string;
    liquidator: string;
    pricedRecently: boolean;
  }>;
}

async function fetchSummary(path: string = MEV_SUMMARY_PATH): Promise<MevSummary> {
  let res: Response;
  try {
    res = await fetch(path, { signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new Error("The bot's server did not answer.");
  }
  if (!res.ok) throw new Error(`The bot's server answered HTTP ${res.status}.`);
  return (await res.json()) as MevSummary;
}

/** ETH amounts here are often dust: show 4 significant digits instead of rounding to 0. */
export function fmtEth(v: number | null): string {
  if (v === null) return "—";
  if (v === 0) return "0 ETH";
  const abs = Math.abs(v);
  return `${abs >= 0.01 ? v.toFixed(4) : v.toPrecision(3)} ETH`;
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const ago = (iso: string | null, now: number) => {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 90) return `${s}s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 172800) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
};
const ES = "https://etherscan.io";

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card>
      <CardContent className="p-4">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
        {hint ? <div className="mt-1 text-xs text-muted-foreground">{hint}</div> : null}
      </CardContent>
    </Card>
  );
}

const pct = (v: number | null) => (v === null ? "—" : `${(v * 100).toFixed(1)}%`);

export function fmtSettlement(row: OpportunityRow): string {
  if (row.settlementProfit === undefined || !row.settlementSymbol) return "—";
  return `${row.settlementProfit.toLocaleString(undefined, { maximumFractionDigits: 6 })} ${row.settlementSymbol}`;
}

function WinnerLine({ label, w }: { label: string; w: WinnerStats }) {
  return (
    <p>
      <strong>{label}:</strong> {w.txs.toLocaleString()} transactions · bonus {fmtEth(w.bonusEth)} ·
      paid to builders {fmtEth(w.paidEth)} · winners kept {fmtEth(w.bonusEth - w.paidEth)} · payment
      as share of bonus: median {pct(w.shareMedian)} (middle half {pct(w.shareP25)}–
      {pct(w.shareP75)})
    </p>
  );
}

/** Empirical Bribe-Auction CDF F_S(s), EV-optimal share s* & Bayes-shrunk Kelly equity panel. */
function EquityAuctionCard({
  winners,
  opportunities,
}: {
  winners: NonNullable<MevSummary["winners"]>;
  opportunities: OpportunityRow[];
}) {
  const shares = winners.recent
    .map((w) => w.share)
    .filter((s): s is number => s !== null && Number.isFinite(s) && s >= 0)
    .sort((a, b) => a - b);
  if (!shares.length) return null;
  const overbidders = shares.filter((s) => s >= 1).length;
  const overbidPct = (overbidders / shares.length) * 100;
  const grid = [0.7, 0.8, 0.85, 0.9, 0.92, 0.95, 0.97, 0.98, 0.99, 0.995, 0.998];
  let best = { s: 0.99, p: 0, ev: 0 };
  for (const s of grid) {
    const beaten = shares.filter((x) => x <= s).length;
    const p = (beaten + 1) / (shares.length + 2);
    const ev = p * (1 - s);
    if (ev > best.ev) best = { s, p, ev };
  }
  const nets = opportunities
    .filter((o) => o.decision === "send" && o.netEth !== null)
    .map((o) => o.netEth!);
  const n = nets.length;
  const rawMean = n ? nets.reduce((a, b) => a + b, 0) / n : 0;
  const variance =
    n > 1
      ? nets.reduce((a, b) => a + (b - rawMean) ** 2, 0) / (n - 1)
      : Math.max(1e-8, rawMean ** 2);
  const tau2 = 0.005 ** 2;
  const priorPrec = 1 / tau2;
  const dataPrec = n ? n / Math.max(1e-12, variance) : 0;
  const postVar = 1 / (priorPrec + dataPrec);
  const omega = priorPrec / (priorPrec + dataPrec);
  const shrunkMean = postVar * dataPrec * rawMean;
  const bayesianKelly = shrunkMean > 0 ? Math.min(1, shrunkMean / (variance + postVar)) : 0;
  // HJB jump-adjusted Kelly solver: sum_i (Y_i / (1 + f * Y_i)) = 0
  const scale = Math.max(0.01, Math.sqrt(variance) * 4);
  const jumps = nets.map((r) => Math.max(-0.95, r / scale));
  let jumpKelly = 0;
  if (jumps.length > 0) {
    const foc = (f: number) =>
      -f * 0.0025 + jumps.reduce((s, y) => s + y / Math.max(1e-6, 1 + f * y), 0) / jumps.length;
    if (foc(0) > 0) {
      let lo = 0;
      let hi = 1;
      for (let i = 0; i < 30; i++) {
        const mid = 0.5 * (lo + hi);
        if (foc(mid) > 0) lo = mid;
        else hi = mid;
      }
      jumpKelly = 0.5 * (lo + hi);
    }
  }
  const posShares = shares.filter((s) => s < 1);
  const medShare = posShares.length ? posShares[Math.floor(posShares.length / 2)]! : 0.95;
  const nEff = Math.max(2, Math.round(1 / Math.max(0.005, 1 - medShare)));

  return (
    <div className="rounded-md border border-emerald-500/30 bg-emerald-500/5 p-3 text-xs">
      <div className="font-semibold text-emerald-700 dark:text-emerald-300">
        Commercial Equity &amp; Bribe-Auction Optimizer (Inverse-Hazard F_S, Bayesian &amp; HJB
        Jump-Kelly)
      </div>
      <div className="mt-1 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <span className="text-muted-foreground">Inverse-Hazard Optimal Bid (s*):</span>{" "}
          <strong className="tabular-nums">{(best.s * 100).toFixed(1)}%</strong> (win prob{" "}
          {(best.p * 100).toFixed(1)}%, n_eff≈{nEff})
        </div>
        <div>
          <span className="text-muted-foreground">Overbidders (share ≥ 100%):</span>{" "}
          <strong className="tabular-nums">{overbidPct.toFixed(1)}%</strong> (bundled with DEX arb)
        </div>
        <div>
          <span className="text-muted-foreground">Bayesian Edge (E[μ|data]):</span>{" "}
          <strong className="tabular-nums">{fmtEth(shrunkMean)}</strong> (ω=
          {(omega * 100).toFixed(1)}%, f*_Bayes={(bayesianKelly * 100).toFixed(0)}%)
        </div>
        <div>
          <span className="text-muted-foreground">HJB Jump-Kelly / Policy:</span>{" "}
          <strong className="tabular-nums">{(jumpKelly * 100).toFixed(0)}%</strong> · Half-Kelly ·
          Floor <strong>0.00005 ETH</strong>
        </div>
      </div>
    </div>
  );
}

function GuideModule({
  number,
  title,
  tag,
  children,
}: {
  number: string;
  title: string;
  tag: string;
  children: ReactNode;
}) {
  return (
    <section
      className="border-l-2 border-indigo-500/35 pl-3"
      aria-labelledby={`mev-guide-${number}`}
    >
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-mono text-[10px] font-semibold tracking-[0.18em] text-indigo-600 dark:text-indigo-300">
          {number}
        </span>
        <h3 id={`mev-guide-${number}`} className="text-sm font-semibold">
          {title}
        </h3>
        <Badge variant="outline" className="text-[10px] font-normal text-muted-foreground">
          {tag}
        </Badge>
      </div>
      <div className="mt-2 space-y-2 text-[13px] leading-relaxed text-muted-foreground sm:text-sm">
        {children}
      </div>
    </section>
  );
}

const Formula = ({ children }: { children: ReactNode }) => (
  <div className="overflow-x-auto border-l-2 border-emerald-500/60 bg-emerald-500/5 px-3 py-2 font-mono text-xs leading-relaxed text-foreground sm:text-[13px]">
    {children}
  </div>
);

/** Operator-facing research notes: formulas are decision aids, not evidence of realized profit. */
export function MevExecutionFieldGuide({ summary }: { summary: MevSummary | undefined }) {
  const measuredWinnerShare = summary?.winners?.oracleBackruns.shareMedian;
  const spoke = summary?.spoke;
  return (
    <Card className="overflow-hidden border-indigo-500/25">
      <details className="group">
        <summary className="cursor-pointer list-none border-b border-transparent px-6 py-5 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden [&[open]]:border-border">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.22em] text-indigo-600 dark:text-indigo-300">
                Research terminal · model → simulate → measure
              </div>
              <h2 className="mt-1 text-base font-semibold">MEV Execution Field Guide</h2>
              <p className="mt-1 max-w-3xl text-xs leading-relaxed text-muted-foreground">
                Correct sizing math, auction-aware execution and risk gates. These are operating
                models—not proof of landed or realized profit.
              </p>
            </div>
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-700 dark:text-indigo-300">
              <span className="group-open:hidden">Open field guide</span>
              <span className="hidden group-open:inline">Close field guide</span>
              <ChevronDown
                className="size-4 transition-transform group-open:rotate-180"
                aria-hidden="true"
              />
            </span>
          </div>
        </summary>

        <CardContent className="space-y-6 pt-5">
          <section
            className="border border-amber-500/35 bg-amber-500/5 p-4"
            aria-labelledby="mev-guide-corrections"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Badge className="bg-amber-500 text-amber-950">Correction</Badge>
              <h3 id="mev-guide-corrections" className="text-sm font-semibold">
                CPMM direction and marginal output
              </h3>
            </div>
            <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground sm:text-sm">
              With P_ref quoted as Y per X, selling X into the pool is profitable when α·y/x &gt;
              P_ref. The reciprocal convention reverses the direction: the earlier expression only
              applies when P_ref is X per Y and the trade is Y→X.
            </p>
            <div className="mt-3 grid gap-2 md:grid-cols-2">
              <Formula>Δx* = (sqrt(α·x·y / P_ref) − x) / α</Formula>
              <Formula>marginal output = α·x·y / (x + α·Δx)²</Formula>
            </div>
          </section>

          <div className="grid gap-x-8 gap-y-6 md:grid-cols-2">
            <GuideModule number="01" title="Single-pool sizing" tag="curve aware">
              <p>
                For v3/v4 concentrated liquidity, solve the marginal-price condition inside each
                tick&apos;s virtual reserves and cross the boundary when the optimum overruns it.
                Concavity makes bisection or Newton across initialized ticks practical.
              </p>
              <p>
                Hooks, dynamic fees and non-CPMM curves require fork-state simulation and numerical
                maximization. Treat α as size- and block-dependent.
              </p>
              <Formula>B = s·(V − g); send when (1 − s)·(V − g) ≥ Π_min</Formula>
              <p>
                One bid base everywhere: a share s of profit after gas, which is what the bot
                computes. V is the simulated profit, g the gas cost.
              </p>
            </GuideModule>

            <GuideModule number="02" title="LVR sanity bound" tag="capacity">
              <Formula>LVR ≈ σ²·V / 8 per unit time</Formula>
              <p>
                This is an approximate continuous-time upper sanity bound that ignores fees. Fees
                create a no-trade band; discrete blocks bunch the available take when a threshold is
                crossed. Compare projected aggregate profit with pool value and volatility before
                treating it as economically plausible.
              </p>
            </GuideModule>

            <GuideModule number="03" title="Routing and funding" tag="atomic first">
              <p>
                Smooth multi-hop and multi-path curves support dual or marginal-price solvers, but
                the executable model must also choose atomic leg order and price Morpho, Balancer,
                Aave or inventory funding as c_fund.
              </p>
              <Formula>E[Π_non-atomic] = E[Π] − λ·Var(ΔP over hedge lag τ)</Formula>
            </GuideModule>

            <GuideModule number="04" title="Liquidation corners" tag="repay caps">
              <Formula>Π = (LB − 1)·V_repaid − exit cost − gas − bid</Formula>
              <p>
                Profit is normally linear in repay size, so test corner candidates: applicable close
                factors, position cap, pool liquidity and flash-funding capacity. Verify live V3.3
                close-factor parameters rather than assuming 50% or 100%.
              </p>
              <p>
                The exit is part of the valuation. On block 26467682 we and the winner repaid the
                same 1,409,331 USDT; the gross bonus was 33.48 ETH. Our single-route sale left 18.95
                ETH, a split exit 27.2 ETH (fork replay), and the winner kept 33.17 ETH by selling
                half into its own inventory. Compare bids to net value, not gross bonus.
              </p>
              <Formula>d* = (1 − HF₀) / (g·HF₀ − h)</Formula>
              <p>
                For Gold Spoke updates, rank by required move, not health factor alone. g is
                gold&apos;s liquidation-threshold-weighted share of collateral and h its share of
                debt; the formula is exact only for a gold-only move with the other prices fixed.
              </p>
            </GuideModule>

            <GuideModule number="05" title="Bidding is the auction" tag="empirical">
              <Formula>b(v) = v − ∫₀ᵛ G(t)^(n−1)dt / G(v)^(n−1)</Formula>
              <Formula>s* = argmax W(s)·(1 − s)</Formula>
              <p>
                G is the distribution of bidders&apos; values (the textbook first-price equilibrium,
                which assumes independent private values). Oracle backruns are closer to common
                value, since everyone sees the same bonus, so treat b(v) as intuition only. W(s) is
                the probability that our share s beats the field: fit it from winner shares and our
                submitted outcomes. Value combined bundles as bundles: extra users, pairs, routes
                and funding can justify a bid no isolated leg can support.
              </p>
              <p className="text-foreground">
                Live oracle-winner median:{" "}
                {measuredWinnerShare === null || measuredWinnerShare === undefined
                  ? "not measured"
                  : pct(measuredWinnerShare)}
                .
              </p>
            </GuideModule>

            <GuideModule number="06" title="Market structure" tag="revalidate">
              <p>
                Flashbots supports builder multiplexing, but its published builder set can change:
                fan out and record inclusion by builder. Ethereum&apos;s post-Fusaka default block
                gas limit is 60M with an approximately 16.78M per-transaction cap; re-measure gas
                instead of carrying older assumptions forward.
              </p>
              <p>
                ePBS / EIP-7732 and block access lists are still Glamsterdam test/devnet work; a Q4
                2026 mainnet date is not confirmed. Arbitrum One is replacing the Timeboost express
                lane with priority-gas auctions after a DAO vote; confirm the activation date before
                modelling either. Base Flashblocks publishes pending-state updates around every
                200ms, and Base plans to deprecate them in the Denim hardfork (not final). Keep each
                sequencer model independent from Ethereum priority-fee assumptions.
              </p>
            </GuideModule>

            <GuideModule number="07" title="CEX–DEX and carry" tag="markouts">
              <Formula>markout(τ) = E[V_(t+τ) − V_t | fill]</Formula>
              <p>
                Measure adverse selection per venue and size bucket; edge must clear markout, fees
                and asynchronous inventory-rebalance carry. For basis trades include venue funding
                clamps/caps, liquidation and ADL tail costs, then compare annualized return on
                capital—not notional.
              </p>
            </GuideModule>

            <GuideModule number="08" title="Risk and validation" tag="shadow first">
              <Formula>score = E[Π] − λ·CVaR</Formula>
              <p>
                Cap exposure with fractional Kelly. Replay real blocks and full bundles, then
                compare predicted, submitted, landed and realized results. Run new paths in shadow
                and use seenByUs against competitor wins before enabling execution.
              </p>
            </GuideModule>
          </div>

          <section className="border-t pt-5" aria-labelledby="mev-preemption-guard">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[10px] font-semibold tracking-[0.18em] text-indigo-600 dark:text-indigo-300">
                09
              </span>
              <h3 id="mev-preemption-guard" className="text-sm font-semibold">
                Preemption guard
              </h3>
              <Badge variant="outline" className="text-[10px] font-normal text-muted-foreground">
                atomic bounds · private flow
              </Badge>
            </div>
            <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground sm:text-sm">
              A competitor that lands first moves the reserves, changing F into F′. The executor
              must then revert rather than fill at a loss. Contract checks limit the damage when we
              are preempted. Private submission makes preemption less likely.
            </p>
            <div className="mt-3 grid gap-2 md:grid-cols-2">
              <Formula>F′(x_in) − x_in ≥ Π_min + G_used·P_gas</Formula>
              <Formula>B = s·(F′(x_in) − x_in − C_gas), 0 &lt; s &lt; 1, B ≤ maxBribeWei</Formula>
            </div>
            <ul className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
              <li className="border-l-2 border-emerald-500/60 pl-3">
                <strong>Profit invariant enforced on-chain.</strong>
                <span className="block text-muted-foreground">
                  The executor measures the realized quote and reverts with ProfitTooLow when net
                  &lt; minProfit, which leaves the state at S₀.
                </span>
              </li>
              <li className="border-l-2 border-emerald-500/60 pl-3">
                <strong>Bribe paid from realized profit.</strong>
                <span className="block text-muted-foreground">
                  block.coinbase is paid from the arbitrage output and clamped by maxBribeWei. A
                  reverted bundle pays no builder bid.
                </span>
              </li>
              <li className="border-l-2 border-emerald-500/60 pl-3">
                <strong>No public mempool.</strong>
                <span className="block text-muted-foreground">
                  Ethereum backruns go through mev_sendBundle behind the user transaction. Base goes
                  to the sequencer. A reverting backrun is dropped from the bundle.
                </span>
              </li>
              <li className="border-l-2 border-emerald-500/60 pl-3">
                <strong>Pinned-state simulation.</strong>
                <span className="block text-muted-foreground">
                  Each candidate is simulated at the hint&apos;s block with the shared post-state
                  applied. If net is below the floor, it is dropped off-chain.
                </span>
              </li>
              <li className="border-l-2 border-emerald-500/60 pl-3">
                <strong>Backrun window: 31 blocks, the relay maximum.</strong>
                <span className="block text-muted-foreground">
                  MEV-Share backruns stay valid for block+1 through block+31 (about 6 minutes), the
                  longest window relay.flashbots.net accepts. A slow user swap can still be backrun
                  when it lands. Per-block builder channels cover the first 10 blocks, and mempool
                  re-bids continue for up to 6 minutes. A late landing is still protected by the
                  minProfit revert.
                </span>
              </li>
              <li className="border-l-2 border-amber-500/60 pl-3">
                <strong>No on-chain block deadline.</strong>
                <span className="block text-muted-foreground">
                  The deployed executors rely on the bundle&apos;s inclusion window, not a
                  block.number check. Adding one would require redeploying the contracts.
                </span>
              </li>
            </ul>
          </section>

          <section className="border-t pt-5" aria-labelledby="mev-operator-queue">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id="mev-operator-queue" className="text-sm font-semibold">
                Operator queue
              </h3>
              <Badge className="bg-emerald-600">instrumentation online</Badge>
            </div>
            <ol className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
              <li className="border-l-2 border-foreground/25 pl-3">
                <strong>1 · Fit the empirical bid curve.</strong>
                <span className="block text-muted-foreground">
                  Join winner shares to our bid, outcome and relay evidence.
                </span>
              </li>
              <li className="border-l-2 border-emerald-500/60 pl-3">
                <strong>2 · The 111.05 ETH payment is explained.</strong>
                <span className="block text-muted-foreground">
                  It bought five liquidation pairs in one transaction with a 214.67 ETH gross bonus,
                  a 51.7% share, not an outlier bid.
                </span>
              </li>
              <li className="border-l-2 border-emerald-500/60 pl-3">
                <strong>3 · Diagnose bundle delivery.</strong>
                <span className="block text-muted-foreground">
                  Sent / accepted / rejected and rejection reasons are instrumented; use the next
                  sample to isolate relay failures.
                </span>
              </li>
              <li className="border-l-2 border-emerald-500/60 pl-3">
                <strong>4 · Calibrate Gold crossings.</strong>
                <span className="block text-muted-foreground">
                  Required-move ranking is instrumented
                  {spoke?.minRequiredGoldMove == null
                    ? "; awaiting a new decoded update"
                    : `; current minimum ${spoke.minRequiredGoldMove.toFixed(2)}%`}
                  .
                </span>
              </li>
            </ol>
          </section>
        </CardContent>
      </details>
    </Card>
  );
}

const verdict = (d: string) =>
  d === "send" ? (
    <Badge className="bg-violet-600">projected viable</Badge>
  ) : (
    <span className="text-muted-foreground">{d}</span>
  );

const lifecycle = (row: OpportunityRow) => row.lifecycle ?? "simulated";

function LifecycleBadge({ row }: { row: OpportunityRow }) {
  const state = lifecycle(row);
  const tone =
    state === "realized"
      ? "bg-emerald-600"
      : state === "landed"
        ? "bg-sky-600"
        : state === "submitted"
          ? "bg-amber-500 text-amber-950"
          : "bg-violet-600";
  return <Badge className={tone}>{state}</Badge>;
}

export default function MevBot() {
  const q = useQuery({
    queryKey: ["mev-summary"],
    queryFn: () => fetchSummary(),
    refetchInterval: 15_000,
  });
  const s = q.data;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  const live = !!s?.lastBlockAt && now - Date.parse(s.lastBlockAt) < STALE_MS;

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <Bot className="size-7" />
        <h1 className="text-2xl font-bold">MEV bots: Aave liquidations and Uniswap arbitrage</h1>
        {s ? (
          <>
            <Badge variant={live ? "default" : "destructive"}>
              {live ? "Running" : "Not responding"}
            </Badge>
            <Badge variant="outline">
              {s.mode === "live" ? "LIVE — sends bundles" : "Shadow — watches, never trades"}
            </Badge>
          </>
        ) : null}
      </div>
      <p className="max-w-3xl text-sm text-muted-foreground">
        Watches every Aave V3 borrower on Ethereum mainnet. When one can be liquidated it simulates
        the whole trade (flash loan, liquidation, swap, repay) on the real chain state, prices gas
        and a builder bribe, and records whether it would have been worth sending. In shadow mode
        nothing is signed or sent. Anyone can view the telemetry. Operator actions require a
        connected wallet.
      </p>

      <AuctionBidderCard now={now} />

      {q.isLoading ? (
        <div className="flex items-center gap-2">
          <Loader2 className="size-4 animate-spin" /> Loading the bot&apos;s summary…
        </div>
      ) : null}
      {q.isError ? (
        <Card className="border-destructive">
          <CardContent className="flex items-center gap-2 p-4">
            <AlertTriangle className="size-4 text-destructive" />
            {(q.error as Error).message}
          </CardContent>
        </Card>
      ) : null}

      <MevExecutionFieldGuide summary={s} />

      {s ? (
        <>
          <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2 md:grid-cols-3 lg:grid-cols-6">
            <Stat
              label="Last block checked"
              value={s.lastBlock ? `#${s.lastBlock}` : "—"}
              hint={ago(s.lastBlockAt, now)}
            />
            <Stat label="Borrowers watched" value={s.borrowersIndexed.toLocaleString()} />
            <Stat
              label="Close to liquidation"
              value={s.hotAccounts.toLocaleString()}
              hint="health factor under 1.05"
            />
            <Stat label="Liquidations simulated" value={s.totals.opportunities.toLocaleString()} />
            <Stat
              label="Worth sending"
              value={s.totals.viable.toLocaleString()}
              hint="profit after gas and bribe"
            />
            <Stat
              label="Taken by others"
              value={s.totals.competitorLiquidations.toLocaleString()}
              hint={`${s.totals.competitorSeenByUs} we had flagged`}
            />
          </div>

          <LiquidationCaptureCard summary={s} />

          <Card className="border-violet-200 bg-violet-50/40 dark:border-violet-900 dark:bg-violet-950/20">
            <CardContent className="flex flex-col gap-4 p-4 md:flex-row md:items-center md:justify-between">
              <div>
                <div className="text-xs font-medium uppercase tracking-wide text-violet-700 dark:text-violet-300">
                  Simulated opportunity total
                </div>
                <div className="mt-1 text-2xl font-semibold tabular-nums">
                  {fmtEth(s.simulatedOpportunityTotalEth ?? s.sumProfitEth)}
                </div>
                <p className="mt-1 max-w-2xl text-xs text-muted-foreground">
                  Sum of mutually exclusive historical projections. This is not earned, landed, or
                  realized P&amp;L.
                </p>
              </div>
              <div
                className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
                aria-label="Execution evidence legend"
              >
                <Badge className="bg-violet-600">simulated</Badge>
                <span>chain-state replay</span>
                <Badge className="bg-amber-500 text-amber-950">submitted</Badge>
                <span>sent to relay</span>
                <Badge className="bg-sky-600">landed</Badge>
                <span>included on-chain</span>
                <Badge className="bg-emerald-600">realized</Badge>
                <span>balance-delta P&amp;L</span>
              </div>
            </CardContent>
          </Card>

          {s.oracle ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  Oracle-update backruns (Chainlink SVR via MEV-Share)
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <p className="text-muted-foreground">
                  Most Aave liquidations happen in the same block as the price update that causes
                  them. Chainlink sends those updates privately through MEV-Share with the new price
                  in the hint, so the bot replays each update, finds the borrowers it pushes under
                  health factor 1 and simulates liquidating them right behind it.
                </p>
                <p>
                  Since restart, the bot received {s.oracle.hints.toLocaleString()} oracle hints ·{" "}
                  {s.oracle.unreplayable.toLocaleString()} could not be replayed.
                </p>
                <p>
                  Across recorded history, {s.oracle.aaveUpdates.toLocaleString()} updates moved an
                  Aave price · {s.oracle.positionsPushedUnder.toLocaleString()} borrowers pushed
                  under 1 · {s.oracle.opportunities.toLocaleString()} liquidations simulated ·{" "}
                  <strong>{s.oracle.viable.toLocaleString()} worth sending</strong>
                  {s.mode === "live" ? ` · ${s.oracle.submissions} sent` : ""}
                </p>
                <p className="text-xs text-muted-foreground">
                  {s.oracle.competitorTargets} liquidations by other bots were of borrowers we saw
                  an update push under 1 · {s.oracle.simFailed} simulations reverted
                </p>
              </CardContent>
            </Card>
          ) : null}

          {s.winners ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">What winning liquidators paid</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <p className="text-muted-foreground">
                  For every liquidation another bot makes: the bonus it earned (collateral seized
                  minus debt repaid, at Aave&apos;s prices) and what it paid the block builder to
                  win the slot. A bid has to beat that share to win.
                </p>
                <WinnerLine label="Right after an oracle update" w={s.winners.oracleBackruns} />
                <WinnerLine label="Other liquidations" w={s.winners.other} />
                <EquityAuctionCard winners={s.winners} opportunities={s.recentOpportunities} />
                {s.winners.recent.length ? (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead className="text-left text-xs text-muted-foreground">
                        <tr>
                          <th className="py-1 pr-3">When</th>
                          <th className="pr-3">Pair</th>
                          <th className="pr-3">Bonus</th>
                          <th className="pr-3">Paid builder</th>
                          <th className="pr-3">Share</th>
                          <th className="pr-3">Oracle backrun?</th>
                          <th>Transaction</th>
                        </tr>
                      </thead>
                      <tbody>
                        {s.winners.recent.map((w) => (
                          <tr key={w.tx} className="border-t">
                            <td className="whitespace-nowrap py-1 pr-3">{ago(w.t, now)}</td>
                            <td className="pr-3">{w.pairs.join(", ")}</td>
                            <td className="pr-3 tabular-nums">{fmtEth(w.bonusEth)}</td>
                            <td className="pr-3 tabular-nums">{fmtEth(w.paidEth)}</td>
                            <td className="pr-3 tabular-nums">{pct(w.share)}</td>
                            <td className="pr-3">{w.afterOracleUpdate ? "yes" : "no"}</td>
                            <td>
                              <a
                                className="inline-flex items-center gap-1 underline"
                                href={`${ES}/tx/${w.tx}`}
                                target="_blank"
                                rel="noreferrer"
                              >
                                {short(w.tx)} <ExternalLink className="size-3" />
                              </a>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <span className="text-muted-foreground">No liquidation measured yet.</span>
                )}
              </CardContent>
            </Card>
          ) : null}

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Best opportunity so far</CardTitle>
            </CardHeader>
            <CardContent className="text-sm">
              {s.best ? (
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div>
                    <div className="text-xs text-muted-foreground">Pair (collateral→debt)</div>
                    {s.best.pair}
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">Settlement profit</div>
                    <div className="font-medium tabular-nums">{fmtSettlement(s.best)}</div>
                    {s.best.profitRaw ? (
                      <div className="text-xs text-muted-foreground">raw {s.best.profitRaw}</div>
                    ) : null}
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">ETH equivalent</div>
                    {fmtEth(s.best.profitEth)}
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">Gas</div>
                    {fmtEth(s.best.gasEth)}
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">Builder payment</div>
                    {fmtEth(s.best.bribeEth ?? null)}
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">Projected net</div>
                    {fmtEth(s.best.netEth)}
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">Block</div>
                    <a
                      className="underline"
                      href={`${ES}/block/${s.best.block}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      #{s.best.block}
                    </a>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">Evidence status</div>
                    <div className="mt-1">
                      <LifecycleBadge row={s.best} />
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">Realized result</div>
                    <div className="font-medium tabular-nums">
                      {s.best.realizedProfit !== undefined &&
                      s.best.realizedProfit !== null &&
                      s.best.settlementSymbol
                        ? `${s.best.realizedProfit.toLocaleString(undefined, { maximumFractionDigits: 6 })} ${s.best.settlementSymbol}`
                        : "—"}
                    </div>
                    {s.best.realizedProfitEth !== undefined && s.best.realizedProfitEth !== null ? (
                      <div className="text-xs text-muted-foreground">
                        {fmtEth(s.best.realizedProfitEth)}
                      </div>
                    ) : null}
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">On-chain proof</div>
                    {s.best.tx ? (
                      <a
                        className="inline-flex items-center gap-1 underline"
                        href={`${ES}/tx/${s.best.tx}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {short(s.best.tx)} <ExternalLink className="size-3" />
                      </a>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">Projection</div>
                    <div className="mt-1">{verdict(s.best.decision)}</div>
                  </div>
                </div>
              ) : (
                <span className="text-muted-foreground">No liquidatable position seen yet.</span>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Recent simulated liquidations</CardTitle>
            </CardHeader>
            <CardContent>
              {s.recentOpportunities.length ? (
                <>
                  <div className="space-y-3 md:hidden">
                    {s.recentOpportunities.map((r) => (
                      <article
                        key={`mobile-${r.block}-${r.user}-${r.t}`}
                        className="border-l-2 border-violet-300 pl-3 text-sm dark:border-violet-800"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <div className="font-medium">{r.pair}</div>
                            <div className="text-xs text-muted-foreground">
                              HF {r.hf.toFixed(4)} · {ago(r.t, now)}
                            </div>
                          </div>
                          <LifecycleBadge row={r} />
                        </div>
                        <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2">
                          <div>
                            <dt className="text-xs text-muted-foreground">Settlement</dt>
                            <dd className="tabular-nums">{fmtSettlement(r)}</dd>
                          </div>
                          <div>
                            <dt className="text-xs text-muted-foreground">Projected net</dt>
                            <dd className="tabular-nums">{fmtEth(r.netEth)}</dd>
                          </div>
                          <div>
                            <dt className="text-xs text-muted-foreground">Realized</dt>
                            <dd className="tabular-nums">
                              {r.realizedProfit !== undefined &&
                              r.realizedProfit !== null &&
                              r.settlementSymbol
                                ? `${r.realizedProfit.toLocaleString(undefined, { maximumFractionDigits: 6 })} ${r.settlementSymbol}`
                                : "—"}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-xs text-muted-foreground">Proof</dt>
                            <dd>
                              {r.tx ? (
                                <a
                                  className="inline-flex items-center gap-1 underline"
                                  href={`${ES}/tx/${r.tx}`}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  {short(r.tx)} <ExternalLink className="size-3" />
                                </a>
                              ) : (
                                "—"
                              )}
                            </dd>
                          </div>
                        </dl>
                      </article>
                    ))}
                  </div>
                  <div className="hidden overflow-x-auto md:block">
                    <table className="w-full text-sm">
                      <thead className="text-left text-xs text-muted-foreground">
                        <tr>
                          <th className="py-1 pr-3">When</th>
                          <th className="pr-3">Borrower</th>
                          <th className="pr-3">Pair</th>
                          <th className="pr-3">Health</th>
                          <th className="pr-3">Settlement profit</th>
                          <th className="pr-3">ETH equivalent</th>
                          <th className="pr-3">Gas</th>
                          <th className="pr-3">Builder</th>
                          <th className="pr-3">Projected net</th>
                          <th className="pr-3">Realized</th>
                          <th className="pr-3">Proof</th>
                          <th>Projection</th>
                          <th className="sticky right-0 bg-background py-1 pl-3 shadow-[-8px_0_12px_-12px_hsl(var(--foreground))]">
                            Status
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {s.recentOpportunities.map((r) => (
                          <tr key={`${r.block}-${r.user}-${r.t}`} className="border-t">
                            <td className="whitespace-nowrap py-1 pr-3">{ago(r.t, now)}</td>
                            <td className="pr-3">
                              <a
                                className="underline"
                                href={`${ES}/address/${r.user}`}
                                target="_blank"
                                rel="noreferrer"
                              >
                                {short(r.user)}
                              </a>
                            </td>
                            <td className="pr-3">{r.pair}</td>
                            <td className="pr-3 tabular-nums">{r.hf.toFixed(4)}</td>
                            <td className="whitespace-nowrap pr-3 tabular-nums">
                              {fmtSettlement(r)}
                            </td>
                            <td className="whitespace-nowrap pr-3 tabular-nums">
                              {fmtEth(r.profitEth)}
                            </td>
                            <td className="pr-3 tabular-nums">{fmtEth(r.gasEth)}</td>
                            <td className="whitespace-nowrap pr-3 tabular-nums">
                              {fmtEth(r.bribeEth ?? null)}
                            </td>
                            <td className="whitespace-nowrap pr-3 tabular-nums">
                              {fmtEth(r.netEth)}
                            </td>
                            <td className="whitespace-nowrap pr-3 tabular-nums">
                              {r.realizedProfit !== undefined &&
                              r.realizedProfit !== null &&
                              r.settlementSymbol
                                ? `${r.realizedProfit.toLocaleString(undefined, { maximumFractionDigits: 6 })} ${r.settlementSymbol}`
                                : "—"}
                              {r.realizedProfitEth !== undefined && r.realizedProfitEth !== null ? (
                                <div className="text-xs text-muted-foreground">
                                  {fmtEth(r.realizedProfitEth)}
                                </div>
                              ) : null}
                            </td>
                            <td className="pr-3">
                              {r.tx ? (
                                <a
                                  className="inline-flex items-center gap-1 underline"
                                  href={`${ES}/tx/${r.tx}`}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  {short(r.tx)} <ExternalLink className="size-3" />
                                </a>
                              ) : (
                                "—"
                              )}
                            </td>
                            <td>{verdict(r.decision)}</td>
                            <td className="sticky right-0 bg-background py-1 pl-3 shadow-[-8px_0_12px_-12px_hsl(var(--foreground))]">
                              <LifecycleBadge row={r} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : (
                <span className="text-sm text-muted-foreground">None yet.</span>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Liquidations other bots made</CardTitle>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              {s.recentCompetitors.length ? (
                <table className="w-full text-sm">
                  <thead className="text-left text-xs text-muted-foreground">
                    <tr>
                      <th className="py-1 pr-3">When</th>
                      <th className="pr-3">Pair</th>
                      <th className="pr-3">Liquidator</th>
                      <th className="pr-3">Did we see it?</th>
                      <th>Transaction</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.recentCompetitors.map((c) => (
                      <tr key={c.tx + c.user} className="border-t">
                        <td className="whitespace-nowrap py-1 pr-3">{ago(c.t, now)}</td>
                        <td className="pr-3">{c.pair}</td>
                        <td className="pr-3">
                          <a
                            className="underline"
                            href={`${ES}/address/${c.liquidator}`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {short(c.liquidator)}
                          </a>
                        </td>
                        <td className="pr-3">{c.seenByUs ? "yes" : "no"}</td>
                        <td>
                          <a
                            className="inline-flex items-center gap-1 underline"
                            href={`${ES}/tx/${c.tx}`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {short(c.tx)} <ExternalLink className="size-3" />
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <span className="text-sm text-muted-foreground">
                  None since the bot started watching.
                </span>
              )}
            </CardContent>
          </Card>

          <p className="text-xs text-muted-foreground">
            Started {ago(s.startedAt, now)} · {s.blocksProcessed.toLocaleString()} blocks checked,{" "}
            {s.blocksSkipped.toLocaleString()} skipped while busy · {s.totals.simFailed} simulations
            reverted · {s.totals.errors} errors ({s.totals.rateLimited} were the free RPC
            rate-limiting) · summary {ago(s.updatedAt, now)}
          </p>
        </>
      ) : null}
      {s?.spoke ? <GoldSpokeCard spoke={s.spoke} now={now} /> : null}
      <MevAuthorityCard now={now} />
      <SparkLendCard now={now} />
      {LENDING_MONITORS.map((m) => (
        <LendingMonitorCard key={m.path} {...m} now={now} />
      ))}
      <MevArb now={now} />
      <AtomicBracketingCard now={now} />
    </div>
  );
}

export const AUTHORITY_SUMMARY_PATH = "/api/mev/authority/summary";

export interface AuthorityInstance {
  name: string;
  kind: string;
  state: "starting" | "running" | "restarting";
  healthy: boolean;
  restarts: number;
  lastError: string | null;
  summary: {
    protocol: string;
    mode: "shadow" | "live";
    lastBlock: string | null;
    lastBlockAt: string | null;
    backfill: { from: string; syncedTo: string; target: string | null; done: boolean };
    markets: number;
    positions: number;
    hot: number;
    liquidatableNow: number;
  } | null;
}

export interface AuthoritySummary {
  version: 1;
  startedAt: string;
  updatedAt: string;
  healthy: number;
  total: number;
  instances: AuthorityInstance[];
}

const AUTHORITY_LABELS: Record<string, string> = {
  liquidator: "Aave V3 + Gold Spoke liquidator",
  "liquidator-shadow": "Aave V3 + Gold Spoke liquidator · parity run",
  "arb-ethereum": "Uniswap arbitrage · Ethereum",
  "arb-base": "Uniswap arbitrage · Base",
  spark: "SparkLend",
  compound: "Compound III",
  morpho: "Morpho Blue",
  euler: "Euler v2",
  "aave-arbitrum": "Aave V3 · Arbitrum",
  "aave-base": "Aave V3 · Base",
  "aave-optimism": "Aave V3 · Optimism",
  "aave-polygon": "Aave V3 · Polygon",
  "aave-avalanche": "Aave V3 · Avalanche",
};

/** MEV Authority: every strategy plug-in running in one host, with one health check. */
export function MevAuthorityCard({ now }: { now: number }) {
  const q = useQuery({
    queryKey: ["mev-authority"],
    queryFn: async (): Promise<AuthoritySummary> => {
      let res: Response;
      try {
        res = await fetch(AUTHORITY_SUMMARY_PATH, { signal: AbortSignal.timeout(15_000) });
      } catch {
        throw new Error("The MEV Authority host did not answer.");
      }
      if (!res.ok) throw new Error(`The MEV Authority host answered HTTP ${res.status}.`);
      return (await res.json()) as AuthoritySummary;
    },
    refetchInterval: 15_000,
  });
  const a = q.data;
  const staleReport = !!a && now - Date.parse(a.updatedAt) >= STALE_MS;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          MEV Authority
          {a ? (
            <Badge variant={staleReport || a.healthy !== a.total ? "secondary" : "default"}>
              {a.healthy}/{a.total} healthy
              {staleReport ? ` at last report · ${ago(a.updatedAt, now)}` : ""}
            </Badge>
          ) : null}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          One host running every strategy, with one health check. The live liquidator and arbitrage
          bot run inside it as supervised processes at full priority; every shadow monitor runs as a
          plug-in.
        </p>
        {q.isLoading ? (
          <div className="flex items-center gap-2">
            <Loader2 className="size-4 animate-spin" /> Loading…
          </div>
        ) : null}
        {q.isError ? (
          <div className="flex items-center gap-2 text-destructive">
            <AlertTriangle className="size-4" /> {(q.error as Error).message}
          </div>
        ) : null}
        {a ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th className="py-1 pr-3">Strategy</th>
                  <th className="pr-3">Status</th>
                  <th className="pr-3">Mode</th>
                  <th className="pr-3">Last block</th>
                  <th className="pr-3">Positions</th>
                  <th className="pr-3">Near liquidation</th>
                  <th>Liquidatable now</th>
                </tr>
              </thead>
              <tbody>
                {a.instances.map((i) => {
                  const s = i.summary;
                  const progress = s ? backfillPct(s.backfill) : null;
                  const status =
                    !s || i.state !== "running"
                      ? i.state
                      : !s.backfill.done
                        ? `indexing${progress === null ? "" : ` ${progress}%`}`
                        : i.healthy
                          ? "running"
                          : s.lastBlockAt
                            ? "stale"
                            : "first pass";
                  return (
                    <tr key={i.name} className="border-t">
                      <td className="py-1 pr-3">{AUTHORITY_LABELS[i.name] ?? i.name}</td>
                      <td className="pr-3">
                        <Badge variant={i.healthy ? "default" : "secondary"}>{status}</Badge>
                        {i.restarts ? (
                          <span className="ml-1 text-xs text-muted-foreground">
                            {i.restarts} restarts
                          </span>
                        ) : null}
                      </td>
                      <td className="pr-3">{s?.mode ?? "—"}</td>
                      <td className="pr-3 tabular-nums">
                        {s?.lastBlock ? `#${s.lastBlock} · ${ago(s.lastBlockAt, now)}` : "—"}
                      </td>
                      <td className="pr-3 tabular-nums">
                        {s ? s.positions.toLocaleString() : "—"}
                      </td>
                      <td className="pr-3 tabular-nums">{s ? s.hot.toLocaleString() : "—"}</td>
                      <td className="tabular-nums">
                        {s ? s.liquidatableNow.toLocaleString() : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** Aave V4 Gold Spoke: borrowers priced behind each gold price update (shadow, from the main bot). */
export function GoldSpokeCard({ spoke: p, now }: { spoke: GoldSpokeSummary; now: number }) {
  const cumulativeUnder = p.cumulativeUnderObservations ?? p.pushedUnder;
  const requiredMoves = p.tenSmallestRequiredMoves ?? [];
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          Aave V4 Gold Spoke liquidations
          {p.live ? (
            <Badge className="bg-emerald-600">LIVE — sends bundles behind gold updates</Badge>
          ) : (
            <Badge variant="outline">Shadow — prices every gold update, never trades</Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          Gold Spoke borrowers post XAUt and borrow stablecoins. When Chainlink&apos;s gold price
          drops, some fall under health 1 and are liquidated right behind the update. The bot
          re-checks every borrower behind each gold update and prices each liquidation exactly
          (flash loan, the Spoke&apos;s liquidation, XAUt sale, builder bid).
        </p>
        <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2 md:grid-cols-3 lg:grid-cols-6">
          <Stat
            label="Borrowers indexed"
            value={p.borrowers.toLocaleString()}
            hint={`${p.withDebt.toLocaleString()} with debt`}
          />
          <Stat
            label="Lowest health"
            value={p.lowestHf === null ? "—" : p.lowestHf.toFixed(3)}
            hint="under 1 can be liquidated"
          />
          <Stat
            label="Gold updates checked"
            value={p.updates.toLocaleString()}
            hint={`${cumulativeUnder.toLocaleString()} cumulative under observations`}
          />
          <Stat
            label="Priced"
            value={p.opportunities.toLocaleString()}
            hint={`${p.viable.toLocaleString()} worth bidding on · ${p.simFailed.toLocaleString()} failed`}
          />
          {p.live ? (
            <Stat
              label="Bundles sent"
              value={(p.submissions ?? 0).toLocaleString()}
              hint={`${(p.accepted ?? 0).toLocaleString()} accepted · ${(p.rejected ?? 0).toLocaleString()} rejected`}
            />
          ) : (
            <Stat
              label="Under 1 between updates"
              value={p.liquidatableSeen.toLocaleString()}
              hint="found by the 12 s check"
            />
          )}
          <Stat
            label="Taken by others"
            value={p.competitorLiquidations.toLocaleString()}
            hint={`${p.competitorPricedRecently.toLocaleString()} we had priced`}
          />
        </div>
        {p.currentlyUnder !== undefined ? (
          <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2 md:grid-cols-4">
            <Stat
              label="Currently under 1"
              value={p.currentlyUnder.toLocaleString()}
              hint="on the latest gold update"
            />
            <Stat
              label="Unique ever under"
              value={(p.uniqueEverUnder ?? 0).toLocaleString()}
              hint={`${(p.freshCrossings ?? 0).toLocaleString()} fresh crossings`}
            />
            <Stat
              label="Crossing drivers"
              value={`${(p.collateralDrivenCrossings ?? 0).toLocaleString()} / ${(p.debtDrivenCrossings ?? 0).toLocaleString()}`}
              hint="collateral decline / debt rise"
            />
            <Stat
              label="Required gold move"
              value={p.minRequiredGoldMove == null ? "—" : `${p.minRequiredGoldMove.toFixed(2)}%`}
              hint={
                p.maxObservedGoldMove == null
                  ? "no decoded move yet"
                  : `${p.maxObservedGoldMove.toFixed(2)}% max observed`
              }
            />
          </div>
        ) : null}
        {requiredMoves.length ? (
          <p className="text-xs text-muted-foreground">
            Ten smallest required gold declines:{" "}
            {requiredMoves.map((move) => `${move.toFixed(2)}%`).join(" · ")}
          </p>
        ) : null}
        {p.rejectionReasons && Object.keys(p.rejectionReasons).length ? (
          <p className="text-xs text-muted-foreground">
            Relay rejections:{" "}
            {Object.entries(p.rejectionReasons)
              .map(([reason, count]) => `${reason} (${count})`)
              .join(" · ")}
          </p>
        ) : null}
        {p.recent.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th className="py-1 pr-3">When</th>
                  <th className="pr-3">Borrower</th>
                  <th className="pr-3">Health</th>
                  <th className="pr-3">Debt</th>
                  <th className="pr-3">XAUt sale</th>
                  <th className="pr-3">Profit</th>
                  <th className="pr-3">Bid</th>
                  <th>Decision</th>
                </tr>
              </thead>
              <tbody>
                {p.recent.map((r) => (
                  <tr key={r.t + r.user + r.debt} className="border-t">
                    <td className="whitespace-nowrap py-1 pr-3">{ago(r.t, now)}</td>
                    <td className="pr-3">
                      <a
                        className="underline"
                        href={`${ES}/address/${r.user}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {short(r.user)}
                      </a>
                    </td>
                    <td className="pr-3 tabular-nums">{r.hf.toFixed(4)}</td>
                    <td className="pr-3">{r.debt}</td>
                    <td className="pr-3">
                      {r.legs.join(" + ")} · {r.funding}
                    </td>
                    <td className="pr-3 tabular-nums">{fmtEth(r.profitEth)}</td>
                    <td className="pr-3 tabular-nums">
                      {r.decision === "send" ? fmtEth(r.bribeEth) : "—"}
                    </td>
                    <td>{verdict(r.decision)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            No borrower priced yet: none has been pushed under by a gold update since this watch
            started.
          </p>
        )}
        {p.recentCompetitors.length ? (
          <div className="overflow-x-auto">
            <div className="mb-1 text-xs text-muted-foreground">
              Gold Spoke liquidations by others
            </div>
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th className="py-1 pr-3">When</th>
                  <th className="pr-3">Borrower</th>
                  <th className="pr-3">Liquidator</th>
                  <th className="pr-3">Had we priced it?</th>
                  <th>Transaction</th>
                </tr>
              </thead>
              <tbody>
                {p.recentCompetitors.map((c) => (
                  <tr key={c.tx + c.user} className="border-t">
                    <td className="whitespace-nowrap py-1 pr-3">{ago(c.t, now)}</td>
                    <td className="pr-3">{short(c.user)}</td>
                    <td className="pr-3">
                      <a
                        className="underline"
                        href={`${ES}/address/${c.liquidator}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {short(c.liquidator)}
                      </a>
                    </td>
                    <td className="pr-3">{c.pricedRecently ? "yes" : "no"}</td>
                    <td>
                      <a
                        className="inline-flex items-center gap-1 underline"
                        href={`${ES}/tx/${c.tx}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {short(c.tx)} <ExternalLink className="size-3" />
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        <p className="text-xs text-muted-foreground">
          {p.live
            ? "Profits and bids are simulated behind the real update; worth-bidding liquidations are re-checked through the deployed executor and sent as one bundle behind the update."
            : "Profits and bids are simulated behind the real update, before any is sent. Sending needs the Gold Spoke executor deployed (not yet)."}
        </p>
      </CardContent>
    </Card>
  );
}

/** Summary served by the Compound III / Morpho Blue / Euler v2 liquidation monitors (shadow). */
export interface MonitorRow {
  t: string;
  block: string;
  market: string;
  account: string;
  hf: number;
  debt: number;
  estBonus: number;
  unit: string;
  estBonusUsd?: number;
}

export interface LendingMonitorSummary {
  protocol: string;
  mode: "shadow" | "live";
  startedAt: string;
  updatedAt: string;
  lastBlock: string | null;
  lastBlockAt: string | null;
  backfill: { from: string; syncedTo: string; target: string | null; done: boolean };
  markets: number;
  positions: number;
  hot: number;
  liquidatableNow: number;
  totals: {
    scans: number;
    liquidatableSeen: number;
    competitorLiquidations: number;
    errors: number;
    rateLimited: number;
  };
  best: MonitorRow | null;
  recent: MonitorRow[];
}

export const LENDING_MONITORS = [
  {
    title: "Compound III liquidations",
    path: "/api/mev/compound/summary",
    marketsLabel: "Markets",
    description:
      "Watches every borrower in the cUSDCv3, cWETHv3 and cUSDTv3 markets. Underwater accounts can be absorbed, then their collateral bought at the store-front discount; the reward shown is that discount.",
  },
  {
    title: "Morpho Blue liquidations",
    path: "/api/mev/morpho/summary",
    marketsLabel: "Markets",
    description:
      "Watches every Morpho Blue market and borrower. A position past its LLTV can be liquidated for the market's incentive (up to 15%); the reward shown is that incentive on the debt the collateral can cover.",
  },
  {
    title: "Euler v2 liquidations",
    path: "/api/mev/euler/summary",
    marketsLabel: "Vaults",
    description:
      "Watches every borrower of every Euler vault with an oracle. An unhealthy account can be liquidated at a discount of 1 − health factor, capped per vault; the reward shown is that discount on the whole debt.",
  },
  ...(
    [
      ["arbitrum", "Arbitrum", CHAIN_CONFIG[42161].explorerUrl],
      ["base", "Base", CHAIN_CONFIG[8453].explorerUrl],
      ["optimism", "Optimism", CHAIN_CONFIG[10].explorerUrl],
      ["polygon", "Polygon", CHAIN_CONFIG[137].explorerUrl],
      ["avalanche", "Avalanche", avalanche.blockExplorers.default.url],
    ] as const
  ).map(([key, label, explorerUrl]) => ({
    title: `Aave V3 liquidations — ${label}`,
    path: `/api/mev/aave-${key}/summary`,
    explorerUrl,
    marketsLabel: "Reserves",
    description: `Watches every Aave V3 borrower on ${label}. An account under health 1 can be liquidated for its collateral's bonus (typically 4–10%); the reward shown is the best collateral/debt pair under Aave's close-factor rules, after the protocol's share.`,
  })),
] as const;

async function fetchMonitor(path: string): Promise<LendingMonitorSummary> {
  let res: Response;
  try {
    res = await fetch(path, { signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new Error("The monitor's server did not answer.");
  }
  if (!res.ok) throw new Error(`The monitor's server answered HTTP ${res.status}.`);
  return (await res.json()) as LendingMonitorSummary;
}

const fmtAmount = (v: number, unit: string) =>
  `${v.toLocaleString(undefined, { maximumFractionDigits: unit === "USD" ? 0 : 4 })} ${unit}`;

const backfillPct = (b: LendingMonitorSummary["backfill"]) => {
  if (b.done) return 100;
  if (!b.target) return null;
  const from = Number(b.from);
  const span = Number(b.target) - from;
  if (span <= 0) return null;
  const percent = ((Number(b.syncedTo) - from) / span) * 100;
  return Number.isFinite(percent) ? Math.max(0, Math.min(100, Math.round(percent))) : null;
};

/** Card for one shadow liquidation monitor (Compound III, Morpho Blue or Euler v2). */
export function LendingMonitorCard({
  title,
  path,
  marketsLabel,
  description,
  explorerUrl = CHAIN_CONFIG[1].explorerUrl,
  now,
}: {
  title: string;
  path: string;
  marketsLabel: string;
  description: string;
  explorerUrl?: string;
  now: number;
}) {
  const q = useQuery({
    queryKey: ["lending-monitor", path],
    queryFn: () => fetchMonitor(path),
    refetchInterval: 15_000,
  });
  const s = q.data;
  const live = !!s?.lastBlockAt && now - Date.parse(s.lastBlockAt) < STALE_MS;
  const pct = s ? backfillPct(s.backfill) : null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          {title}
          {s ? (
            <>
              <Badge variant={live ? "default" : "secondary"}>
                {!s.backfill.done
                  ? `Indexing history${pct === null ? "" : ` ${pct}%`}`
                  : live
                    ? "Running"
                    : "Not responding"}
              </Badge>
              <Badge variant="outline">
                {s.mode === "live" ? "LIVE — sends bundles" : "Shadow — watches, never trades"}
              </Badge>
            </>
          ) : null}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">{description}</p>
        {q.isLoading ? (
          <div className="flex items-center gap-2">
            <Loader2 className="size-4 animate-spin" /> Loading…
          </div>
        ) : null}
        {q.isError ? (
          <div className="flex items-center gap-2 text-destructive">
            <AlertTriangle className="size-4" /> {(q.error as Error).message}
          </div>
        ) : null}
        {s ? (
          <>
            {!s.backfill.done ? (
              <div className="space-y-1">
                {pct !== null ? (
                  <div className="h-2 w-full overflow-hidden rounded bg-muted">
                    <div className="h-full bg-violet-600" style={{ width: `${pct}%` }} />
                  </div>
                ) : null}
                <p className="text-xs text-muted-foreground">
                  Reading borrower history: block {Number(s.backfill.syncedTo).toLocaleString()} of{" "}
                  {s.backfill.target ? Number(s.backfill.target).toLocaleString() : "—"}
                </p>
              </div>
            ) : null}
            <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2 md:grid-cols-3 lg:grid-cols-6">
              <Stat
                label="Last block checked"
                value={s.lastBlock ? `#${s.lastBlock}` : "—"}
                hint={ago(s.lastBlockAt, now)}
              />
              <Stat label={marketsLabel} value={s.markets.toLocaleString()} />
              <Stat label="Positions with debt" value={s.positions.toLocaleString()} />
              <Stat
                label="Close to liquidation"
                value={s.hot.toLocaleString()}
                hint="health factor under 1.05"
              />
              <Stat
                label="Liquidatable now"
                value={s.liquidatableNow.toLocaleString()}
                hint={`${s.totals.liquidatableSeen.toLocaleString()} seen so far`}
              />
              <Stat
                label="Taken by others"
                value={s.totals.competitorLiquidations.toLocaleString()}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              Best so far:{" "}
              {s.best
                ? `${s.best.market} · health ${s.best.hf.toFixed(3)} · debt ${fmtAmount(s.best.debt, s.best.unit)} · est. reward ${fmtAmount(s.best.estBonus, s.best.unit)}${s.best.estBonusUsd !== undefined && s.best.unit !== "USD" ? ` (≈$${s.best.estBonusUsd.toFixed(0)})` : ""}`
                : "none yet"}{" "}
              · rewards are estimates before gas and the builder bid · {s.totals.errors} errors
            </p>
            {s.recent.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-xs text-muted-foreground">
                    <tr>
                      <th className="py-1 pr-3">When</th>
                      <th className="pr-3">Market</th>
                      <th className="pr-3">Account</th>
                      <th className="pr-3">Health</th>
                      <th className="pr-3">Debt</th>
                      <th>Est. reward</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.recent.slice(0, 5).map((r) => (
                      <tr key={`${r.market}:${r.account}:${r.t}`} className="border-t">
                        <td className="whitespace-nowrap py-1 pr-3">{ago(r.t, now)}</td>
                        <td className="pr-3">{r.market}</td>
                        <td className="pr-3">
                          <a
                            className="inline-flex items-center gap-1 underline"
                            href={`${explorerUrl}/address/${r.account}`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {short(r.account)} <ExternalLink className="size-3" />
                          </a>
                        </td>
                        <td className="pr-3 tabular-nums">{r.hf.toFixed(3)}</td>
                        <td className="pr-3 tabular-nums">{fmtAmount(r.debt, r.unit)}</td>
                        <td className="tabular-nums">{fmtAmount(r.estBonus, r.unit)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** Compact card for the SparkLend liquidator (same bot and summary format as Aave). */
function SparkLendCard({ now }: { now: number }) {
  const q = useQuery({
    queryKey: ["mev-summary", "spark"],
    queryFn: () => fetchSummary(SPARK_SUMMARY_PATH),
    refetchInterval: 15_000,
  });
  const s = q.data;
  const live = !!s?.lastBlockAt && now - Date.parse(s.lastBlockAt) < STALE_MS;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          SparkLend liquidations
          {s ? (
            <>
              <Badge variant={live ? "default" : "secondary"}>
                {live ? "Running" : s.lastBlockAt ? "Not responding" : "Indexing borrowers"}
              </Badge>
              <Badge variant="outline">
                {s.mode === "live" ? "LIVE — sends bundles" : "Shadow — watches, never trades"}
              </Badge>
            </>
          ) : null}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          The same liquidator, run against SparkLend (an Aave v3 fork): it simulates each possible
          liquidation on the real chain state and records whether it would be worth sending.
        </p>
        {q.isLoading ? (
          <div className="flex items-center gap-2">
            <Loader2 className="size-4 animate-spin" /> Loading…
          </div>
        ) : null}
        {q.isError ? (
          <div className="flex items-center gap-2 text-destructive">
            <AlertTriangle className="size-4" /> {(q.error as Error).message}
          </div>
        ) : null}
        {s ? (
          <>
            <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2 md:grid-cols-3 lg:grid-cols-6">
              <Stat
                label="Last block checked"
                value={s.lastBlock ? `#${s.lastBlock}` : "—"}
                hint={ago(s.lastBlockAt, now)}
              />
              <Stat label="Borrowers watched" value={s.borrowersIndexed.toLocaleString()} />
              <Stat
                label="Close to liquidation"
                value={s.hotAccounts.toLocaleString()}
                hint="health factor under 1.05"
              />
              <Stat
                label="Liquidations simulated"
                value={s.totals.opportunities.toLocaleString()}
              />
              <Stat
                label="Worth sending"
                value={s.totals.viable.toLocaleString()}
                hint="profit after gas and bribe"
              />
              <Stat
                label="Taken by others"
                value={s.totals.competitorLiquidations.toLocaleString()}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              Best so far:{" "}
              {s.best
                ? `${s.best.pair} · ${fmtEth(s.best.netEth)} net · ${s.best.decision}`
                : "none yet"}{" "}
              · started {ago(s.startedAt, now)}
            </p>
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}
