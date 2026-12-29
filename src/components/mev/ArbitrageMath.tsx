// src/components/mev/ArbitrageMath.tsx — the arbitrage equations on /mev, driven by the bots' live
// numbers: the success condition, net profit, optimal and maximum bid, an expected-value
// calculator loaded from a chosen engine's measured rates, and the master equity equation.
import { type ReactNode, useEffect, useMemo, useState } from "react";

import { formatEther } from "viem";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";

import {
  type ArbInsights,
  ETHLIKE,
  type FunnelCounts,
  funnelCounts,
  type FunnelRow,
  STABLE,
  usd,
  useEthUsd,
} from "./PlatformInsights";

/** Profit floors as configured on the bots (ARB_MIN_NET_WEI_BASE, _ETHEREUM, ARB_BACKRUN_MIN_NET_WEI). */
const FLOOR_ETH: Record<string, number> = {
  base: 0.0000005,
  ethereum: 0.000001,
  backrun: 0.000001,
};

export interface EconomicsInput {
  gross: number;
  costs: number;
  bid: number;
  failCost: number;
  pLand: number;
  pSuccess: number;
  minProfit: number;
}

/** Expected value of one submission: p_L p_S (G − C − b) − p_L (1 − p_S) C_f, and the bid bounds. */
export function arbEconomics(p: EconomicsInput) {
  const netOnSuccess = p.gross - p.costs - p.bid;
  const expected = p.pLand * p.pSuccess * netOnSuccess - p.pLand * (1 - p.pSuccess) * p.failCost;
  const maxBid = p.gross - p.costs - p.minProfit;
  return {
    netOnSuccess,
    expected,
    profitableLanding: p.pLand * p.pSuccess,
    breakEvenBid: p.gross - p.costs,
    maxBid,
    viable: p.bid <= maxBid,
  };
}

/** One engine's live term of the master equation: N·L_r·[S_r·Π̄ − (1 − S_r)·C̄_f]. */
export function engineTerm(ex: FunnelCounts, profitUsd: number, lossUsd: number) {
  const N = ex.attempts;
  const landedAny = ex.landed + ex.reverted;
  const Lr = N > 0 ? landedAny / N : 0;
  const Sr = landedAny > 0 ? ex.landed / landedAny : 0;
  const piBar = ex.landed > 0 ? profitUsd / ex.landed : 0;
  const cfBar = ex.reverted > 0 ? lossUsd / ex.reverted : 0;
  return { N, Lr, Sr, piBar, cfBar, term: N * Lr * (Sr * piBar - (1 - Sr) * cfBar) };
}

const Eq = ({ children }: { children: ReactNode }) => (
  <div className="overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-center font-serif text-[15px] italic text-slate-900">
    {children}
  </div>
);

function Field({
  id,
  label,
  value,
  onChange,
  live,
}: {
  id: string;
  label: string;
  value: number;
  onChange: (v: number) => void;
  live: boolean;
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="flex items-center gap-1 text-xs">
        {label}
        {live && <span className="text-[10px] font-semibold text-emerald-700">live</span>}
      </Label>
      <Input
        id={id}
        type="number"
        inputMode="decimal"
        step="any"
        value={Number.isFinite(value) ? Number(value.toFixed(6)) : ""}
        onChange={(e) => onChange(parseFloat(e.currentTarget.value) || 0)}
        className="h-8 font-mono"
      />
    </div>
  );
}

export function ArbitrageMathCard({
  rows,
  insights,
}: {
  rows: FunnelRow[];
  insights?: ArbInsights | undefined;
}) {
  const ethUsd = useEthUsd().data ?? null;

  // ── Live per-engine figures ───────────────────────────────────────────────────────────────────
  const engines = useMemo(() => {
    const profitUsd = (bot: string) => {
      let total = 0;
      for (const d of insights?.pnl[bot] ?? []) {
        if (ethUsd !== null) total -= Number(formatEther(BigInt(d.successCostWei ?? "0"))) * ethUsd;
        for (const [q, v] of Object.entries(d.profitByQuote)) {
          const sym = q.toUpperCase();
          if (STABLE.has(sym)) total += v;
          else if (ETHLIKE.has(sym) && ethUsd !== null) total += v * ethUsd;
        }
      }
      return total;
    };
    // Average expected gross of recent sends: only Base records it per send (USD-quoted pairs).
    const baseGross = (() => {
      const xs = (insights?.baseSends ?? [])
        .filter((s) => STABLE.has(s.quote.toUpperCase()) && s.expectedProfitQuote > 0)
        .map((s) => s.expectedProfitQuote);
      return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
    })();
    return rows
      .map((r) => ({ ...r, counts: funnelCounts(r) }))
      .filter((r) => r.counts)
      .map((r) => {
        const ex = r.counts!;
        const lossUsd =
          ethUsd === null ? 0 : Number(formatEther(BigInt(ex.realizedLossWei || "0"))) * ethUsd;
        const t = engineTerm(ex, profitUsd(r.bot), lossUsd);
        return {
          ...r,
          t,
          gross: r.bot === "base" ? baseGross : t.piBar > 0 ? t.piBar : null,
          floorUsd: ethUsd === null ? 0 : (FLOOR_ETH[r.bot] ?? 0) * ethUsd,
        };
      });
  }, [rows, insights, ethUsd]);

  // ── Calculator, loaded from the chosen engine ─────────────────────────────────────────────────
  const [engine, setEngine] = useState("base");
  const live = engines.find((e) => e.bot === engine) ?? engines[0];
  const liveInput = useMemo<EconomicsInput | null>(() => {
    if (!live) return null;
    // Base: a failed landing pays gas + L1 fee + tip, the same as a success, so C_f stands in for
    // C + b (tip included); Ethereum: bids are paid only on inclusion and failures cost nothing.
    const isBase = live.bot === "base";
    return {
      gross: live.gross ?? 0,
      costs: isBase ? live.t.cfBar : 0,
      bid: 0,
      failCost: live.t.cfBar,
      pLand: live.t.Lr,
      pSuccess: live.t.Sr,
      minProfit: live.floorUsd,
    };
  }, [live]);
  // Only the fields the user edits are held locally; every other field tracks the live value as
  // it updates (the ETH price and the bots' counts arrive after the first render).
  const [overrides, setOverrides] = useState<Partial<EconomicsInput>>({});
  useEffect(() => setOverrides({}), [engine]);
  const cur = liveInput ? { ...liveInput, ...overrides } : null;
  const edited = new Set(Object.keys(overrides) as Array<keyof EconomicsInput>);
  const set = (k: keyof EconomicsInput) => (v: number) => setOverrides((o) => ({ ...o, [k]: v }));
  const m = cur ? arbEconomics(cur) : null;
  const isLive = (k: keyof EconomicsInput) => !edited.has(k);

  // ── Master equation ───────────────────────────────────────────────────────────────────────────
  const [e0, setE0] = useState(0);
  const [co, setCo] = useState(0);
  const sum = engines.reduce((s, e) => s + e.t.term, 0);
  // Base + Ethereum together: bids → landings → successful arbitrage → equity.
  const totals = engines.reduce(
    (a, e) => ({
      bids: a.bids + (e.counts?.attempts ?? 0),
      accepted: a.accepted + (e.counts?.accepted ?? 0),
      landed: a.landed + (e.counts?.landed ?? 0) + (e.counts?.reverted ?? 0),
      successful: a.successful + (e.counts?.landed ?? 0),
      sends: a.sends + (e.execution?.attempts ?? 0),
    }),
    { bids: 0, accepted: 0, landed: 0, successful: 0, sends: 0 }
  );
  const eT = e0 + sum - co;
  const pct = (x: number) => `${(x * 100).toFixed(x > 0 && x < 0.001 ? 4 : 2)}%`;

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          The mathematics of a successful MEV arbitrage
          <Badge variant="outline">live from the bots</Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-5 text-sm">
        <div className="space-y-1">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Base + Ethereum: bids → landings → successful arbitrage → equity
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {(
              [
                ["Opportunities bid on", totals.bids.toLocaleString(), null],
                ["Bids accepted", totals.accepted.toLocaleString(), null],
                ["Landed on-chain", totals.landed.toLocaleString(), null],
                [
                  "Successful arbitrage",
                  totals.successful.toLocaleString(),
                  totals.successful > 0 ? "good" : null,
                ],
                ["Equity generated", usd(sum), sum < 0 ? "bad" : sum > 0 ? "good" : null],
              ] as const
            ).map(([k, v, tone], i) => (
              <div key={k} className="relative rounded-lg border p-2">
                <div className="text-xs text-muted-foreground">
                  {i > 0 && <span className="mr-1 text-slate-400">→</span>}
                  {k}
                </div>
                <div
                  className={`font-mono text-base font-semibold ${tone === "good" ? "text-emerald-700" : tone === "bad" ? "text-red-600" : ""}`}
                >
                  {v}
                </div>
              </div>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            Counted per unique opportunity: a route on one block, or one user transaction for the
            backrun, however many bundles or retries it took
            {totals.sends > totals.bids ? ` (${totals.sends.toLocaleString()} raw sends)` : ""}. A
            landed trade either succeeds (a successful arbitrage, adding its profit to equity) or
            reverts (on Base it still pays gas). Equity generated = Σ of the master equation&apos;s
            engine terms below, from all three engines since they started.
          </p>
        </div>
        <p className="text-slate-700">
          A trade succeeds only when it is <strong>included</strong>, it <strong>executes</strong>,
          and it ends with <strong>positive net profit</strong>, all at once.
        </p>
        <Eq>
          S = 1<sub>landed</sub> · 1<sub>executed</sub> · 1<sub>Π net &gt; 0</sub>
        </Eq>

        <section className="space-y-2">
          <h3 className="font-semibold">1. Net arbitrage profit</h3>
          <Eq>
            Π<sub>net</sub> = V<sub>out</sub> − V<sub>in</sub> − C<sub>gas</sub> − C<sub>bid</sub> −
            C<sub>other</sub>
          </Eq>
          <p className="text-xs text-muted-foreground">
            One currency, each cost counted once. The bots enforce this on-chain: the executor
            reverts any trade whose payout does not cover gas, bid and the profit floor. On Base, C
            <sub>gas</sub> includes the L1 data fee.
          </p>
        </section>

        <section className="space-y-2">
          <h3 className="font-semibold">2. Optimal bid</h3>
          <Eq>
            b* = argmax<sub>b</sub> [ p<sub>L</sub>(b) p<sub>S</sub>(b) (G − C − b) − p<sub>L</sub>
            (b) (1 − p<sub>S</sub>(b)) C<sub>f</sub> ]
          </Eq>
          <p className="text-xs text-muted-foreground">
            b is the builder payment on Ethereum and the priority tip on Base. Ethereum builders
            choose the bundles that pay the block most; Base orders each block by tip, and the Base
            bot now tips at the recent 90th-percentile level.
          </p>
        </section>

        <section className="space-y-2">
          <h3 className="font-semibold">3. Maximum profitable bid</h3>
          <Eq>
            b<sub>max</sub> = G − C − Π<sub>min</sub>
            <span className="mx-3 not-italic">and</span>b<sub>competitive</sub> ≤ b ≤ b
            <sub>max</sub>
          </Eq>
          <p className="text-xs text-muted-foreground">
            Π<sub>min</sub> is the bot&apos;s profit floor. A competitive bid above b<sub>max</sub>{" "}
            means the trade is not worth taking: the Base bot skips such trades.
          </p>
        </section>

        <section className="space-y-3">
          <h3 className="font-semibold">4. Expected value per submission</h3>
          <div className="flex flex-wrap gap-1.5">
            {engines.map((e) => (
              <Button
                key={e.bot}
                type="button"
                size="sm"
                variant={engine === e.bot ? "default" : "outline"}
                onClick={() => setEngine(e.bot)}
              >
                {e.label}
              </Button>
            ))}
            {edited.size > 0 && (
              <Button type="button" size="sm" variant="ghost" onClick={() => setOverrides({})}>
                Reset to live
              </Button>
            )}
          </div>
          {cur && m ? (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                <Field
                  id="am-g"
                  label="G gross ($)"
                  value={cur.gross}
                  onChange={set("gross")}
                  live={isLive("gross") && live?.gross !== null}
                />
                <Field
                  id="am-c"
                  label="C costs ($)"
                  value={cur.costs}
                  onChange={set("costs")}
                  live={isLive("costs")}
                />
                <Field
                  id="am-b"
                  label="b bid ($)"
                  value={cur.bid}
                  onChange={set("bid")}
                  live={false}
                />
                <Field
                  id="am-cf"
                  label="C_f failed landing ($)"
                  value={cur.failCost}
                  onChange={set("failCost")}
                  live={isLive("failCost")}
                />
                <Field
                  id="am-min"
                  label="Π_min floor ($)"
                  value={cur.minProfit}
                  onChange={set("minProfit")}
                  live={isLive("minProfit")}
                />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                {(
                  [
                    ["pLand", "p_L landing probability"],
                    ["pSuccess", "p_S success given landing"],
                  ] as const
                ).map(([k, label]) => (
                  <div key={k} className="space-y-2">
                    <Label className="flex items-center gap-1 text-xs">
                      {label}: <span className="font-mono font-semibold">{pct(cur[k])}</span>
                      {isLive(k) && (
                        <span className="text-[10px] font-semibold text-emerald-700">live</span>
                      )}
                    </Label>
                    <Slider
                      value={[cur[k] * 1000]}
                      min={0}
                      max={1000}
                      step={1}
                      onValueChange={(v) => set(k)((v[0] ?? 0) / 1000)}
                      aria-label={label}
                    />
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {(
                  [
                    ["Net profit on success", usd(m.netOnSuccess), m.netOnSuccess < 0],
                    ["Expected profit per submission", usd(m.expected), m.expected < 0],
                    ["Profitable landing probability", pct(m.profitableLanding), false],
                    ["Break-even bid (G − C)", usd(m.breakEvenBid), m.breakEvenBid < 0],
                    ["Max profitable bid b_max", usd(m.maxBid), m.maxBid < 0],
                  ] as const
                ).map(([k, v, neg]) => (
                  <div key={k} className="rounded-lg border p-2">
                    <div className="text-xs text-muted-foreground">{k}</div>
                    <div
                      className={`font-mono text-base font-semibold ${neg ? "text-red-600" : ""}`}
                    >
                      {v}
                    </div>
                  </div>
                ))}
              </div>
              <p className={`text-xs ${m.viable ? "text-emerald-700" : "text-red-600"}`}>
                {m.viable
                  ? "Bid within b_max: worth sending under these numbers."
                  : "Bid above b_max: not worth sending under these numbers."}
              </p>
              <p className="text-xs text-muted-foreground">
                Loaded from {live?.label}&apos;s measured rates since it started (fields marked
                live).{" "}
                {live?.bot === "base"
                  ? "G is the average expected profit of recent Base sends; C is the average gas, L1 fee and tip a Base trade pays, so b is 0 (the tip is inside C)."
                  : "Ethereum bundles pay the builder only when included, so a miss costs nothing (C_f 0). G is the average realized profit per success and stays 0 until a trade lands; enter a G to model one."}{" "}
                Edit any field to test a what-if.
              </p>
            </>
          ) : (
            <p className="text-muted-foreground">Waiting for the bots&apos; live numbers…</p>
          )}
        </section>

        <section className="space-y-2">
          <h3 className="font-semibold">5. The equity funnel</h3>
          <p className="text-xs">
            <strong>Detected opportunities</strong> → simulation and profit check →{" "}
            <strong>competitive bids submitted</strong> (Base arbitrage · Ethereum arbitrage ·
            Ethereum backrun) → inclusion → <strong>landed</strong> → execution →{" "}
            <strong>successful profitable trades</strong> → revenue minus all costs →{" "}
            <strong>net equity growth</strong>. Each engine&apos;s live counts are in the Equity
            funnel panel below.
          </p>
        </section>

        <section className="space-y-2">
          <h3 className="font-semibold">6. Master equity equation</h3>
          <Eq>
            E<sub>T</sub> = E<sub>0</sub> + Σ<sub>i=1</sub>
            <sup>3</sup> N<sub>i</sub> L<sub>r,i</sub> [ S<sub>r,i</sub> Π̄<sub>i</sub> − (1 − S
            <sub>r,i</sub>) C̄<sub>f,i</sub> ] − C<sub>o</sub>
          </Eq>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[620px] text-left font-mono text-xs">
              <thead className="font-sans text-muted-foreground">
                <tr>
                  <th className="py-1 pr-2">Engine i</th>
                  <th className="pr-2" title="Unique opportunities (raw sends in brackets)">
                    N
                  </th>
                  <th className="pr-2">L_r</th>
                  <th className="pr-2">S_r</th>
                  <th className="pr-2">Π̄</th>
                  <th className="pr-2">C̄_f</th>
                  <th>Term</th>
                </tr>
              </thead>
              <tbody>
                {engines.map(({ bot, label, t, unique, execution }) => (
                  <tr key={bot} className="border-t">
                    <td className="py-1 pr-2 font-sans">{label}</td>
                    <td className="pr-2">
                      {t.N.toLocaleString()}
                      {unique && execution && (
                        <span className="text-muted-foreground">
                          {" "}
                          ({execution.attempts.toLocaleString()} sends)
                        </span>
                      )}
                    </td>
                    <td className="pr-2">{pct(t.Lr)}</td>
                    <td className="pr-2">{pct(t.Sr)}</td>
                    <td className="pr-2">{usd(t.piBar)}</td>
                    <td className="pr-2">{usd(t.cfBar)}</td>
                    <td className={t.term < 0 ? "text-red-600" : "text-emerald-700"}>
                      {usd(t.term)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Field
              id="am-e0"
              label="E₀ starting equity ($)"
              value={e0}
              onChange={setE0}
              live={false}
            />
            <Field
              id="am-co"
              label="C_o operating costs ($)"
              value={co}
              onChange={setCo}
              live={false}
            />
            <div className="rounded-lg border p-2">
              <div className="text-xs text-muted-foreground">E_T equity now</div>
              <div
                className={`font-mono text-base font-semibold ${eT < 0 ? "text-red-600" : "text-emerald-700"}`}
              >
                {usd(eT)}
              </div>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            N = unique opportunities sent; L_r = landed (succeeded or reverted) ÷ N; S_r = succeeded
            ÷ landed; Π̄ = realized profit per success; C̄_f = gas per reverted trade. An Ethereum
            bundle that is not included never lands and costs nothing. Converted at the live ETH
            price
            {ethUsd === null ? " (loading)" : ""}; gas of successful trades is not yet subtracted.
          </p>
        </section>

        <section className="space-y-2">
          <h3 className="font-semibold">7. What the bots optimize</h3>
          <Eq>
            max<sub>θ</sub> 𝔼[ E<sub>T</sub> − E<sub>0</sub> ]
            <span className="mx-3 not-italic">with</span>θ = (bid, tip, trade size, latency, route,
            submission policy)
          </Eq>
          <p className="text-xs text-slate-700">
            <strong>
              More submissions → competitive bids → higher profitable landing probability → realized
              net profit → equity growth.
            </strong>{" "}
            On the bots today: Ethereum floors are at 0.000001 ETH so nearly every profitable trade
            is sent, backrun bids go up to 99.2% of the surplus, Base tips at the competitive level,
            and the bots never pause. Higher bids and more submissions help only while each adds
            positive expected equity.
          </p>
        </section>
      </CardContent>
    </Card>
  );
}
