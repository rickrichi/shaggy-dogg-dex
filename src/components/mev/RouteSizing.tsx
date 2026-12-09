// src/components/mev/RouteSizing.tsx — cross-DEX route sizing on /mev: constant-product swap
// output, the buy-on-A / sell-on-B route, its optimal input q*, net profit after costs and the
// screening gates, with a grid check of the analytic optimum.
import { type ReactNode, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { type CpPool, evaluateRoute, gridBest, spotPrices } from "@/lib/mev/cross-dex-arb";

const Eq = ({ children }: { children: ReactNode }) => (
  <div className="overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-center font-serif text-[15px] italic text-slate-900">
    {children}
  </div>
);

// Defaults: the worked example (DEX A 100 X / 200 Y, DEX B 100 X / 230 Y, 0.30% each; gas 0.20 Y,
// other costs 0.05 Y, no flash-loan premium).
export const ROUTE_DEFAULTS = {
  ax: "100",
  ay: "200",
  af: "0.3",
  bx: "100",
  by: "230",
  bf: "0.3",
  gas: "0.2",
  builder: "0",
  premium: "0",
  other: "0.05",
  minProfit: "0.1",
  maxInput: "50",
};
type Field = keyof typeof ROUTE_DEFAULTS;

const num = (s: string) => (s.trim() === "" ? NaN : Number(s));
const fmt = (v: number, d = 5) => (Number.isFinite(v) ? v.toFixed(d) : "—");

function F({
  id,
  label,
  v,
  set,
}: {
  id: Field;
  label: string;
  v: Record<Field, string>;
  set: (f: Field, x: string) => void;
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor={`rs-${id}`} className="text-xs">
        {label}
      </Label>
      <Input
        id={`rs-${id}`}
        inputMode="decimal"
        className="h-8 font-mono"
        value={v[id]}
        onChange={(e) => set(id, e.currentTarget.value)}
      />
    </div>
  );
}

function Stat({ k, v, tone }: { k: string; v: string; tone?: "good" | "bad" | undefined }) {
  return (
    <div className="rounded-lg border p-2">
      <div className="text-xs text-muted-foreground">{k}</div>
      <div
        className={`font-mono text-base font-semibold ${tone === "good" ? "text-emerald-700" : tone === "bad" ? "text-red-600" : ""}`}
      >
        {v}
      </div>
    </div>
  );
}

type Computed =
  | { ok: false; error: string }
  | {
      ok: true;
      spot: ReturnType<typeof spotPrices>;
      r: ReturnType<typeof evaluateRoute>;
      grid: ReturnType<typeof gridBest>;
    };

function compute(v: Record<Field, string>): Computed {
  // Pool A is bought on (Y in, X out); pool B is sold on (X in, Y out).
  const a: CpPool = { reserveIn: num(v.ay), reserveOut: num(v.ax), fee: num(v.af) / 100 };
  const b: CpPool = { reserveIn: num(v.bx), reserveOut: num(v.by), fee: num(v.bf) / 100 };
  const pools = [a.reserveIn, a.reserveOut, b.reserveIn, b.reserveOut];
  if (!pools.every((x) => x > 0)) return { ok: false, error: "Reserves must be positive." };
  if (![a.fee, b.fee].every((f) => f >= 0 && f < 1))
    return { ok: false, error: "Fees must be at least 0% and below 100%." };
  const financingRate = num(v.premium) / 100;
  const costs = { gas: num(v.gas), builder: num(v.builder), other: num(v.other), financingRate };
  if (!Object.values(costs).every((c) => c >= 0))
    return { ok: false, error: "Costs must be zero or more." };
  const gates = { minProfit: num(v.minProfit), maxInput: num(v.maxInput) };
  if (!Number.isFinite(gates.minProfit) || !(gates.maxInput > 0))
    return { ok: false, error: "Set a minimum profit and a positive maximum input." };
  const r = evaluateRoute(a, b, costs, gates);
  return {
    ok: true,
    spot: spotPrices(a, b),
    r,
    grid: gridBest(a, b, gates.maxInput, 2000, financingRate),
  };
}

export function RouteSizingCard() {
  const [v, setV] = useState<Record<Field, string>>(ROUTE_DEFAULTS);
  const set = (f: Field, x: string) => setV((p) => ({ ...p, [f]: x }));
  const c = compute(v);

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          Cross-DEX route sizing
          <Badge variant="outline">constant-product model</Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <p className="text-xs text-muted-foreground">
          Buy X with Y on DEX A, sell the X back for Y on DEX B. A screening and sizing model on
          idealized x·y = k pools: the bots instead simulate the exact trade on real chain state
          (v2, v3 and v4 pools) at many sizes, and the executor reverts below the profit floor.
        </p>
        <div className="grid gap-2 md:grid-cols-2">
          <Eq>
            O(q) = R<sub>out</sub> · γq / (R<sub>in</sub> + γq), γ = 1 − f
          </Eq>
          <Eq>Y(q) = Aq / (B + Cq), q* = (√(AB/(1 + λ)) − B) / C if A &gt; (1 + λ)B</Eq>
        </div>

        <div className="grid gap-4 lg:grid-cols-3">
          <div className="space-y-2">
            <div className="text-xs font-semibold uppercase tracking-wide">DEX A (buy X)</div>
            <div className="grid grid-cols-3 gap-2">
              <F id="ax" label="A reserve X" v={v} set={set} />
              <F id="ay" label="A reserve Y" v={v} set={set} />
              <F id="af" label="A fee %" v={v} set={set} />
            </div>
            <div className="text-xs font-semibold uppercase tracking-wide">DEX B (sell X)</div>
            <div className="grid grid-cols-3 gap-2">
              <F id="bx" label="B reserve X" v={v} set={set} />
              <F id="by" label="B reserve Y" v={v} set={set} />
              <F id="bf" label="B fee %" v={v} set={set} />
            </div>
          </div>
          <div className="space-y-2">
            <div className="text-xs font-semibold uppercase tracking-wide">Costs (in Y)</div>
            <div className="grid grid-cols-2 gap-2">
              <F id="gas" label="Gas" v={v} set={set} />
              <F id="builder" label="Builder / tip" v={v} set={set} />
              <F id="premium" label="Flash-loan premium %" v={v} set={set} />
              <F id="other" label="Other" v={v} set={set} />
            </div>
          </div>
          <div className="space-y-2">
            <div className="text-xs font-semibold uppercase tracking-wide">Gates</div>
            <div className="grid grid-cols-2 gap-2">
              <F id="minProfit" label="Minimum net profit" v={v} set={set} />
              <F id="maxInput" label="Maximum input" v={v} set={set} />
            </div>
          </div>
        </div>

        {c.ok ? (
          <>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Stat
                k="Spot spread (B over A)"
                v={`${(c.spot.spread * 100).toFixed(3)}%`}
                tone={c.spot.spread > 0 ? "good" : undefined}
              />
              <Stat k="Optimal input q*" v={fmt(c.r.optimal)} />
              <Stat k={c.r.capped ? "Size (capped)" : "Size"} v={fmt(c.r.size)} />
              <Stat k="Route output Y(q)" v={fmt(c.r.output)} />
              <Stat k="Gross profit" v={fmt(c.r.gross)} tone={c.r.gross > 0 ? "good" : undefined} />
              <Stat k="Financing λq" v={fmt(c.r.financingCost)} />
              <Stat k="Total costs" v={fmt(c.r.costs)} />
              <Stat
                k="Net profit Π_net"
                v={fmt(c.r.net)}
                tone={c.r.net > 0 ? "good" : c.r.net < 0 ? "bad" : undefined}
              />
              <Stat k="Profit ceiling Π_max" v={fmt(c.r.upperBound)} />
              <Stat k="Decision" v={c.r.send ? "send" : "skip"} tone={c.r.send ? "good" : "bad"} />
            </div>
            <p className={`text-xs ${c.r.send ? "text-emerald-700" : "text-red-600"}`}>
              {c.r.reason}.
            </p>
            <p className="text-xs text-muted-foreground">
              Grid check: best of 2,000 sizes up to the maximum input is q = {fmt(c.grid.q, 4)} for
              profit before fixed costs {fmt(c.grid.gross)}
              {c.r.optimal > 0 && !c.r.capped
                ? `, matching the analytic optimum to ${Math.abs(c.grid.q - c.r.optimal) < (num(v.maxInput) / 2000) * 1.01 ? "within one grid step" : "a wider gap than one step"}.`
                : "."}{" "}
              A spot spread is not an opportunity by itself: the gap must beat both fees, price
              impact and costs.
            </p>
          </>
        ) : (
          <p className="text-xs text-red-600">{c.error}</p>
        )}
      </CardContent>
    </Card>
  );
}
