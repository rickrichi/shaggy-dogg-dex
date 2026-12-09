import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  borrowerRiskPolicy,
  healthFactor,
  liquidationProfit,
  maxInclusionBid,
  requiredCollateral,
  requiredRepayment,
  seizedCollateral,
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

// Defaults are the manual's worked examples (§1.2, §1.4, §1.6, §2.3).
const DEFAULTS = {
  collateral: "100000",
  lt: "80",
  debt: "82000",
  repay: "10000",
  bonus: "5",
  realized: "10480",
  flashFee: "10",
  gas: "45",
  swap: "80",
  other: "5",
  reserve: "100",
  minProfit: "150",
  targetHf: "1.2",
};
type Field = keyof typeof DEFAULTS;

function Num({
  label,
  field,
  values,
  set,
  suffix,
}: {
  label: string;
  field: Field;
  values: Record<Field, string>;
  set: (f: Field, v: string) => void;
  suffix?: string;
}) {
  return (
    <label className="block text-xs text-muted-foreground">
      {label}
      {suffix ? ` (${suffix})` : ""}
      <Input
        className="mt-1 h-8 tabular-nums"
        inputMode="decimal"
        value={values[field]}
        onChange={(e) => set(field, e.target.value)}
      />
    </label>
  );
}

function Out({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b py-1 last:border-b-0">
      <span className="text-muted-foreground">{label}</span>
      <span className={`tabular-nums ${strong ? "font-semibold" : ""}`}>{value}</span>
    </div>
  );
}

export function LiquidationCalculator() {
  const [v, setV] = useState<Record<Field, string>>(DEFAULTS);
  const set = (f: Field, value: string) => setV((prev) => ({ ...prev, [f]: value }));
  const n = (f: Field) => (v[f].trim() === "" ? NaN : Number(v[f]));
  const lt = n("lt") / 100;
  const hf = healthFactor([{ valueUsd: n("collateral"), liquidationThreshold: lt }], [n("debt")]);
  const seized = seizedCollateral(n("repay"), n("bonus") / 100);
  const profit = liquidationProfit({
    collateralRealizedUsd: n("realized"),
    debtRepaidUsd: n("repay"),
    flashFeeUsd: n("flashFee"),
    gasUsd: n("gas"),
    swapCostUsd: n("swap"),
    otherCostsUsd: n("other"),
  });
  const bidCap = maxInclusionBid(profit, n("reserve"), n("minProfit"));
  const target = n("targetHf");
  const validTarget = target > 0 && lt > 0;
  const repayNeeded = validTarget ? requiredRepayment(n("collateral"), lt, n("debt"), target) : NaN;
  const addNeeded = validTarget ? requiredCollateral(n("collateral"), lt, n("debt"), target) : NaN;
  const execute = Number.isFinite(profit) && profit > n("minProfit");

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <div className="space-y-2">
        <div className="text-xs font-medium uppercase tracking-wide">Position</div>
        <div className="grid grid-cols-2 gap-2">
          <Num label="Collateral value" field="collateral" values={v} set={set} suffix="USD" />
          <Num label="Liquidation threshold" field="lt" values={v} set={set} suffix="%" />
          <Num label="Debt value" field="debt" values={v} set={set} suffix="USD" />
          <Num label="Target HF" field="targetHf" values={v} set={set} />
        </div>
        <Out label="Health factor" value={Number.isFinite(hf) ? hf.toFixed(5) : "—"} strong />
        <Out
          label="Potentially liquidatable"
          value={Number.isFinite(hf) ? (hf < 1 ? "yes (HF < 1)" : "no") : "—"}
        />
        <Out label="Borrower action" value={Number.isFinite(hf) ? borrowerRiskPolicy(hf) : "—"} />
        <Out label="Repay to reach target" value={usd(repayNeeded)} />
        <Out label="Or add collateral" value={usd(addNeeded)} />
      </div>

      <div className="space-y-2">
        <div className="text-xs font-medium uppercase tracking-wide">Liquidation</div>
        <div className="grid grid-cols-2 gap-2">
          <Num label="Debt repaid R" field="repay" values={v} set={set} suffix="USD" />
          <Num label="Bonus b" field="bonus" values={v} set={set} suffix="%" />
          <Num label="Collateral realized" field="realized" values={v} set={set} suffix="USD" />
          <Num label="Flash-loan fee F" field="flashFee" values={v} set={set} suffix="USD" />
          <Num label="Gas G" field="gas" values={v} set={set} suffix="USD" />
          <Num label="Swap cost L" field="swap" values={v} set={set} suffix="USD" />
          <Num label="Other costs C" field="other" values={v} set={set} suffix="USD" />
        </div>
        <Out label="Nominal seized S = R(1 + b)" value={usd(seized)} />
        <Out label="Net profit Π" value={usd(profit)} strong />
      </div>

      <div className="space-y-2">
        <div className="text-xs font-medium uppercase tracking-wide">Decision and bid</div>
        <div className="grid grid-cols-2 gap-2">
          <Num label="Minimum profit Π_min" field="minProfit" values={v} set={set} suffix="USD" />
          <Num label="Execution-risk reserve" field="reserve" values={v} set={set} suffix="USD" />
        </div>
        <Out
          label="Π > Π_min"
          value={Number.isFinite(profit) ? (execute ? "execute" : "reject") : "—"}
          strong
        />
        <Out label="Bid ceiling B_max = Π − reserve − Π_min" value={usd(bidCap)} />
        <p className="text-xs text-muted-foreground">
          B_max is the most extra inclusion cost the trade could bear under these assumptions, not a
          recommended bid. The bots size real bids from simulated profit and measured winner shares.
        </p>
      </div>
    </div>
  );
}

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
            Liquidation math calculator. Defaults are the manual&apos;s worked examples. Simplified
            USD model: the bot itself uses protocol balances, oracle prices and fork simulation.
          </div>
          <LiquidationCalculator />
        </div>
      </CardContent>
    </Card>
  );
}
