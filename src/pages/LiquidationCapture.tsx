import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  borrowerRiskPolicy,
  evaluateCandidate,
  maxInclusionBid,
  positionHealth,
  requiredCollateral,
  requiredRepayment,
} from "@/lib/mev/liquidation-capture";

import type { MevSummary } from "./MevBot";

export interface PipelineStage {
  step: string;
  title: string;
  count: number | null;
  detail: string;
}

/**
 * The manual's end-to-end resolution flow (§4), filled with the liquidator's live counts.
 * Landed and realized counts come from the recent-opportunity sample, not lifetime totals.
 */
export function pipelineStages(s: MevSummary): PipelineStage[] {
  const recent = s.recentOpportunities ?? [];
  const landed = recent.filter((r) => r.lifecycle === "landed" || r.lifecycle === "realized");
  const realized = recent.filter((r) => r.lifecycle === "realized");
  const top = (counts: Record<string, number> | undefined, skip?: string) =>
    Object.entries(counts ?? {})
      .filter(([reason, n]) => reason !== skip && n > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([reason, n]) => `${reason.replace(/_/g, " ")} ${n.toLocaleString()}`)
      .join(" · ");
  const rejected = top(s.decisions, "send");
  const simReasons = top(s.totals.simulationFailureReasons);
  const shadow = s.mode !== "live";
  return [
    {
      step: "1",
      title: "Observe protocol state",
      count: s.borrowersIndexed,
      detail: `borrowers watched; ${s.blocksProcessed.toLocaleString()} blocks read`,
    },
    {
      step: "2",
      title: "Health factor near threshold",
      count: s.hotAccounts,
      detail: "accounts with HF under 1.05",
    },
    {
      step: "3",
      title: "HF below 1: candidates",
      count: s.totals.opportunities + s.totals.simFailed,
      detail: "liquidations simulated on real chain state (rules, close factor, bonus, exit)",
    },
    {
      step: "4",
      title: "Simulation failed",
      count: s.totals.simFailed,
      detail: simReasons
        ? `invariants did not hold: ${simReasons}`
        : "invariants did not hold, so it was never priced",
    },
    {
      step: "5",
      title: "Priced, rejected on economics",
      count: Math.max(0, s.totals.opportunities - s.totals.viable),
      detail: rejected ? `top reasons: ${rejected}` : "net profit not above the floor",
    },
    {
      step: "6",
      title: "Net profit positive: worth sending",
      count: s.totals.viable,
      detail: "after gas, flash fee, swap exit and builder bid",
    },
    {
      step: "7",
      title: "Executed through the authorized path",
      count: s.totals.submissions,
      detail: shadow ? "shadow mode: nothing is signed or sent" : "bundles sent to builders",
    },
    {
      step: "8",
      title: "Repayment verified and profit audited",
      count: recent.length ? landed.length : null,
      detail: recent.length
        ? `${landed.length} landed, ${realized.length} realized in the last ${recent.length} opportunities`
        : "no recent opportunities",
    },
  ];
}

const usd = (v: number) =>
  Number.isFinite(v)
    ? `$${v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : "—";

interface CollateralRow {
  symbol: string;
  amount: string;
  price: string;
  lt: string;
}
interface DebtRow {
  symbol: string;
  amount: string;
  price: string;
}

// Defaults: the reference project's fixture (40 ETH at $2,500, LT 80%, 82,000 USDC debt, HF 0.97561)
// and the manual's cost example (§1.4, §1.6, §2.3).
const DEFAULT_COLLATERAL: CollateralRow[] = [
  { symbol: "ETH", amount: "40", price: "2500", lt: "80" },
];
const DEFAULT_DEBT: DebtRow[] = [{ symbol: "USDC", amount: "82000", price: "1" }];
const DEFAULTS = {
  snapshotAge: "1",
  maxAge: "3",
  repay: "10000",
  bonus: "5",
  haircut: "0",
  flashFee: "10",
  gas: "45",
  swap: "80",
  other: "5",
  minProfit: "150",
  maxRepay: "50000",
  reserve: "100",
  targetHf: "1.2",
};
type Field = keyof typeof DEFAULTS;

const num = (s: string) => (s.trim() === "" ? NaN : Number(s));

function Labeled({
  label,
  value,
  onChange,
  className,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  className?: string;
}) {
  return (
    <label className={`block min-w-0 text-xs text-muted-foreground ${className ?? ""}`}>
      {label}
      <Input
        className="mt-1 h-8 tabular-nums"
        inputMode="decimal"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

function Out({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b py-1 last:border-b-0">
      <span className="text-muted-foreground">{label}</span>
      <span className={`min-w-0 [overflow-wrap:anywhere] tabular-nums ${strong ? "font-semibold" : ""}`}>{value}</span>
    </div>
  );
}

const STATUS_TONE: Record<string, string> = {
  candidate: "bg-amber-500 text-amber-950",
  healthy: "bg-emerald-600",
  ineligible: "bg-slate-500",
};

export function LiquidationCalculator() {
  const [collateral, setCollateral] = useState<CollateralRow[]>(DEFAULT_COLLATERAL);
  const [debt, setDebt] = useState<DebtRow[]>(DEFAULT_DEBT);
  const [eligible, setEligible] = useState(true);
  const [v, setV] = useState<Record<Field, string>>(DEFAULTS);
  const set = (f: Field) => (value: string) => setV((prev) => ({ ...prev, [f]: value }));
  const n = (f: Field) => num(v[f]);

  const health = positionHealth(
    collateral.map((c) => ({
      symbol: c.symbol,
      amount: num(c.amount),
      priceUsd: num(c.price),
      liquidationThreshold: num(c.lt) / 100,
    })),
    debt.map((d) => ({ symbol: d.symbol, amount: num(d.amount), priceUsd: num(d.price) }))
  );
  const hf = health.healthFactor;
  const result = evaluateCandidate(
    health,
    n("snapshotAge"),
    {
      repayUsd: n("repay"),
      bonusRate: n("bonus") / 100,
      realizationHaircut: n("haircut") / 100,
      flashFeeUsd: n("flashFee"),
      gasUsd: n("gas"),
      swapCostUsd: n("swap"),
      otherCostUsd: n("other"),
    },
    {
      protocolEligible: eligible,
      maxSnapshotAgeBlocks: n("maxAge"),
      minimumProfitUsd: n("minProfit"),
      maxRepayUsd: n("maxRepay"),
    }
  );
  const sim = result.simulation;
  const bidCap = sim?.assumptionsValid
    ? maxInclusionBid(sim.estimatedNetUsd, n("reserve"), n("minProfit"))
    : NaN;
  // Borrower protection treats the weighted collateral as C·LT (exact for one threshold).
  const target = n("targetHf");
  const repayNeeded =
    target > 0 ? requiredRepayment(health.weightedCollateralUsd, 1, health.debtUsd, target) : NaN;
  const addNeeded =
    target > 0 && collateral.length === 1 && num(collateral[0]!.lt) > 0
      ? requiredCollateral(
          health.weightedCollateralUsd / (num(collateral[0]!.lt) / 100),
          num(collateral[0]!.lt) / 100,
          health.debtUsd,
          target
        )
      : NaN;

  const editCollateral = (i: number, k: keyof CollateralRow, value: string) =>
    setCollateral((rows) => rows.map((r, j) => (j === i ? { ...r, [k]: value } : r)));
  const editDebt = (i: number, k: keyof DebtRow, value: string) =>
    setDebt((rows) => rows.map((r, j) => (j === i ? { ...r, [k]: value } : r)));

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <div className="space-y-2">
        <div className="text-xs font-medium uppercase tracking-wide">Position</div>
        {collateral.map((c, i) => (
          <div key={`c${i}`} className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Labeled
              label="Collateral"
              value={c.symbol}
              onChange={(x) => editCollateral(i, "symbol", x)}
            />
            <Labeled
              label="Amount"
              value={c.amount}
              onChange={(x) => editCollateral(i, "amount", x)}
            />
            <Labeled
              label="Price $"
              value={c.price}
              onChange={(x) => editCollateral(i, "price", x)}
            />
            <Labeled label="LT %" value={c.lt} onChange={(x) => editCollateral(i, "lt", x)} />
          </div>
        ))}
        {debt.map((d, i) => (
          <div key={`d${i}`} className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Labeled label="Debt" value={d.symbol} onChange={(x) => editDebt(i, "symbol", x)} />
            <Labeled
              label="Debt amount"
              value={d.amount}
              onChange={(x) => editDebt(i, "amount", x)}
            />
            <Labeled
              label="Debt price $"
              value={d.price}
              onChange={(x) => editDebt(i, "price", x)}
            />
          </div>
        ))}
        <div className="flex flex-wrap gap-2 text-xs">
          <button
            type="button"
            className="underline"
            onClick={() =>
              setCollateral((r) => [...r, { symbol: "", amount: "0", price: "0", lt: "80" }])
            }
          >
            + collateral
          </button>
          <button
            type="button"
            className="underline"
            onClick={() => setDebt((r) => [...r, { symbol: "", amount: "0", price: "1" }])}
          >
            + debt
          </button>
          {collateral.length > 1 || debt.length > 1 ? (
            <button
              type="button"
              className="underline"
              onClick={() => {
                setCollateral((r) => r.slice(0, 1));
                setDebt((r) => r.slice(0, 1));
              }}
            >
              reset rows
            </button>
          ) : null}
        </div>
        <Out label="Weighted collateral Σ C·P·LT" value={usd(health.weightedCollateralUsd)} />
        <Out label="Debt Σ D·Q" value={usd(health.debtUsd)} />
        <Out
          label="Health factor"
          value={Number.isFinite(hf) ? hf.toFixed(5) : hf === Infinity ? "∞ (no debt)" : "—"}
          strong
        />
        <div className="grid grid-cols-2 gap-2">
          <Labeled label="Target HF" value={v.targetHf} onChange={set("targetHf")} />
        </div>
        <Out label="Borrower action" value={Number.isFinite(hf) ? borrowerRiskPolicy(hf) : "—"} />
        <Out label="Repay to reach target" value={usd(repayNeeded)} />
        <Out label="Or add collateral" value={usd(addNeeded)} />
      </div>

      <div className="space-y-2">
        <div className="text-xs font-medium uppercase tracking-wide">Monitor and simulation</div>
        <div className="grid grid-cols-2 gap-2">
          <Labeled
            label="Snapshot age (blocks)"
            value={v.snapshotAge}
            onChange={set("snapshotAge")}
          />
          <Labeled label="Max snapshot age" value={v.maxAge} onChange={set("maxAge")} />
        </div>
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={eligible}
            onChange={(e) => setEligible(e.target.checked)}
          />
          Protocol says liquidatable (eligibility, pause, close factor)
        </label>
        <div className="grid grid-cols-2 gap-2">
          <Labeled label="Debt repaid R (USD)" value={v.repay} onChange={set("repay")} />
          <Labeled label="Bonus b (%)" value={v.bonus} onChange={set("bonus")} />
          <Labeled label="Realization haircut (%)" value={v.haircut} onChange={set("haircut")} />
          <Labeled label="Flash-loan fee F (USD)" value={v.flashFee} onChange={set("flashFee")} />
          <Labeled label="Gas G (USD)" value={v.gas} onChange={set("gas")} />
          <Labeled label="Swap cost L (USD)" value={v.swap} onChange={set("swap")} />
          <Labeled label="Other costs C (USD)" value={v.other} onChange={set("other")} />
        </div>
        <div className="flex items-center justify-between gap-2 py-1">
          <span className="text-muted-foreground">Monitor</span>
          <span className="flex items-center gap-2">
            <Badge className={STATUS_TONE[result.observation.status]}>
              {result.observation.status}
            </Badge>
            <span className="text-xs text-muted-foreground">{result.observation.reason}</span>
          </span>
        </div>
        {sim ? (
          <>
            <Out label="Nominal seized S = R(1 + b)" value={usd(sim.nominalSeizedUsd)} />
            <Out label="Realized S·(1 − haircut)" value={usd(sim.realizedCollateralUsd)} />
            <Out label="Costs F + G + L + C" value={usd(sim.totalCostsUsd)} />
            <Out
              label="Net profit Π"
              value={sim.assumptionsValid ? usd(sim.estimatedNetUsd) : "invalid inputs"}
              strong
            />
          </>
        ) : (
          <p className="text-xs text-muted-foreground">Not a candidate, so nothing is simulated.</p>
        )}
      </div>

      <div className="space-y-2">
        <div className="text-xs font-medium uppercase tracking-wide">Risk gate and bid</div>
        <div className="grid grid-cols-2 gap-2">
          <Labeled
            label="Minimum profit Π_min (USD)"
            value={v.minProfit}
            onChange={set("minProfit")}
          />
          <Labeled label="Repay cap (USD)" value={v.maxRepay} onChange={set("maxRepay")} />
          <Labeled
            label="Execution-risk reserve (USD)"
            value={v.reserve}
            onChange={set("reserve")}
          />
        </div>
        <Out
          label="Decision"
          value={
            result.decision
              ? result.decision.approvedForPaperEvaluation
                ? "approve"
                : "reject"
              : "—"
          }
          strong
        />
        <p className="text-xs text-muted-foreground">
          {result.decision ? result.decision.reason : "No decision without a simulated candidate."}
        </p>
        <Out label="Bid ceiling B_max = Π − reserve − Π_min" value={usd(bidCap)} />
        <p className="text-xs text-muted-foreground">
          B_max is the most extra inclusion cost the trade could bear under these assumptions, not a
          recommended bid. The bots size real bids from simulated profit and measured winner shares.
        </p>
      </div>
    </div>
  );
}

/** Threat model checklist from the reference project (docs/threat-model.md). */
export const THREAT_MODEL: ReadonlyArray<readonly [string, string]> = [
  [
    "Stale or manipulated oracle",
    "Freshness, source validation, deviation limits, native oracle checks",
  ],
  ["Snapshot mismatch", "Pin reads to a block or hash; revalidate"],
  ["Callback spoofing", "Validate lender, initiator, asset, amount and callback data"],
  ["Reentrancy", "Audited guards and restricted callbacks"],
  ["Token surprises", "Allowlist; handle decimals, rebasing, transfer fees, return values"],
  ["Slippage and liquidity", "Bounds, minimum output, depth checks, adverse scenarios"],
  ["Gas griefing", "Explicit caps and a conservative reserve"],
  ["Governance changes", "Monitor parameters; pause on unknown configuration"],
  ["MEV competition", "No inclusion guarantees; bounded costs"],
  ["Accounting errors", "Balance-delta invariant and exact arithmetic"],
  ["Key compromise", "Minimal privileges, segregated funds, emergency pause"],
  ["Denial of service", "Bounded loops; no untrusted iteration in critical paths"],
];

export function LiquidationCaptureCard({ summary }: { summary: MevSummary }) {
  const stages = pipelineStages(summary);
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          Liquidation capture
          <Badge variant="outline" className="font-normal">
            observe → health factor → economics → simulate → execute → verify
          </Badge>
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          The Aave V3 liquidator&apos;s live counts at each stage of the end-to-end resolution flow,
          and a calculator for the underlying math.
        </p>
      </CardHeader>
      <CardContent className="space-y-6 text-sm">
        <ol className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {stages.map((st) => (
            <li key={st.step} className="rounded-md border p-3">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-mono text-[10px] text-muted-foreground">{st.step}</span>
                <span className="text-lg font-semibold tabular-nums">
                  {st.count === null ? "—" : st.count.toLocaleString()}
                </span>
              </div>
              <div className="font-medium">{st.title}</div>
              <div className="text-xs text-muted-foreground">{st.detail}</div>
            </li>
          ))}
        </ol>
        <div>
          <div className="mb-2 text-xs text-muted-foreground">
            Paper evaluation: monitor gate, simulation and risk gate, as in the reference project.
            Approval is never execution authorization. Simplified USD model: the bot itself uses
            protocol balances, oracle prices and fork simulation.
          </div>
          <LiquidationCalculator />
        </div>
        <details className="rounded-md border p-3">
          <summary className="cursor-pointer text-xs font-medium">Threat model checklist</summary>
          <div className="mt-2 max-w-full overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-left text-muted-foreground">
                <tr>
                  <th className="py-1 pr-3">Threat</th>
                  <th>Mitigation</th>
                </tr>
              </thead>
              <tbody>
                {THREAT_MODEL.map(([threat, mitigation]) => (
                  <tr key={threat} className="border-t">
                    <td className="py-1 pr-3 font-medium">{threat}</td>
                    <td className="text-muted-foreground">{mitigation}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </CardContent>
    </Card>
  );
}
