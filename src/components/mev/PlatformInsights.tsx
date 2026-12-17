// src/components/mev/PlatformInsights.tsx — /mev panels: revenue (DEX fees + bot P&L), Base send
// speed, why Ethereum backruns lose, and operator gas balances. Bot data comes from the arb
// summary's `insights` and per-chain `operatorGas`; DEX fee income is read from chain data
// (src/lib/revenue/dex-fees.ts).
import { useQuery } from "@tanstack/react-query";
import { createPublicClient, fallback, formatEther, formatUnits, http } from "viem";
import { base as baseChain, mainnet as mainnetChain } from "viem/chains";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { fetchPrices } from "@/lib/api/prices";
import { createBaseReadTransport, goldenFleasRelayTransport } from "@/lib/base-rpc";
import { type FeePayment, FEES_LIVE_SINCE, fetchFeePayments } from "@/lib/revenue/dex-fees";

// ── Bot summary shapes (aave-mev src/arb/insights.ts, operatorGas.ts) ───────────────────────────

export interface DailyPnl {
  day: string;
  landed: number;
  reverted: number;
  profitByQuote: Record<string, number>;
  lossWei: string;
  successCostWei?: string;
  unpricedGas?: number;
}
export interface BaseSend {
  t: string;
  tx: string;
  pair: string;
  quote: string;
  expectedProfitQuote: number;
  pricedBlock: string;
  scanMs: number | null;
  networkMs: number | null;
  status: string | null;
  landedBlock: string | null;
  blocksLate: number | null;
  txIndex: number | null;
  revertReason: string | null;
  realizedNetWei: string | null;
}
interface SplitCounts {
  outbidButLost: number;
  floorLimited: number;
  outpriced: number;
}
export interface ArbInsights {
  updatedAt: string;
  complete: boolean;
  pnl: Record<string, DailyPnl[]>;
  payouts?: Array<{
    chain: string;
    tx: string;
    t: string;
    quote: string;
    amount: number;
    gasCostWei: string | null;
  }>;
  baseSends: BaseSend[];
  lossSplit: SplitCounts & { total: number; byBuilder: Record<string, SplitCounts> };
  builderRouting: {
    since: string | null;
    scopedAccepted: number;
    fallbacks: number;
    lastFallbackError: string | null;
    receipts: Record<string, number>;
  };
  /** Per bot: unique opportunities sent, accepted, landed, succeeded, reverted (aave-mev 107df03+). */
  uniqueOpportunities?: Record<string, OpportunityCounts>;
}
export interface OpportunityCounts {
  sent: number;
  accepted: number;
  landed: number;
  succeeded: number;
  reverted: number;
}
export interface OperatorGasStatus {
  address: string;
  minWei: string;
  warnWei: string;
  level: "ok" | "low" | "critical" | string;
  balanceWei: string;
  checkedAt: string;
}

export const STABLE = new Set(["USDC", "USDT", "DAI", "USDBC", "USDS", "EURC"]);
export const ETHLIKE = new Set(["ETH", "WETH"]);
const BASE_WETH = "0x4200000000000000000000000000000000000006";
export const usd = (n: number) =>
  `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const eth = (wei: bigint, dp = 6) => `${Number(formatEther(wei)).toFixed(dp)} ETH`;
const dayMs = 86_400_000;

export function useEthUsd() {
  return useQuery({
    queryKey: ["eth-usd-base"],
    staleTime: 60_000,
    queryFn: async () => {
      const r = await fetchPrices({ chainId: 8453, addresses: [BASE_WETH] });
      return r.data.prices[0]?.priceUsd ?? null;
    },
  });
}

// ── 1. Revenue ─────────────────────────────────────────────────────────────────────────────────

function windowOf(iso: string, now: number): Array<"today" | "7d" | "all"> {
  const t = Date.parse(iso);
  const startOfDay = Date.UTC(
    new Date(now).getUTCFullYear(),
    new Date(now).getUTCMonth(),
    new Date(now).getUTCDate()
  );
  return [
    ...(t >= startOfDay ? (["today"] as const) : []),
    ...(t >= now - 7 * dayMs ? (["7d"] as const) : []),
    "all" as const,
  ];
}

export function RecordedPayouts({ payouts }: { payouts: ArbInsights["payouts"] }) {
  if (!payouts?.length) return null;
  return (
    <div className="rounded-md border p-3">
      <h4 className="font-semibold">Recorded token payouts</h4>
      <p className="text-xs text-muted-foreground">
        Amounts paid out before transaction costs. These payouts have already been sent; there is no
        separate claim balance.
      </p>
      <ul className="mt-2 space-y-1 font-mono text-xs">
        {payouts.map((p) => (
          <li key={p.chain + p.tx} className="flex flex-wrap gap-x-3">
            <span>{p.chain === "base" ? "Base" : "Ethereum"}</span>
            <strong>
              {p.amount.toLocaleString(undefined, { maximumFractionDigits: 18 })} {p.quote}
            </strong>
            <a
              className="underline"
              href={`https://${p.chain === "base" ? "basescan.org" : "etherscan.io"}/tx/${p.tx}`}
              target="_blank"
              rel="noreferrer"
            >
              View payout receipt
            </a>
            <span className="text-muted-foreground">
              {p.gasCostWei === null
                ? "cost pending verification"
                : `gas ${Number(formatEther(BigInt(p.gasCostWei))).toPrecision(4)} ETH`}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function RevenueCard({
  insights,
  now,
}: {
  insights?: ArbInsights | undefined;
  now: number;
}) {
  const ethUsd = useEthUsd().data ?? null;
  const fees = useQuery({
    queryKey: ["dex-fee-income"],
    refetchInterval: 5 * 60_000,
    retry: 1,
    queryFn: async () => {
      // Read-only clients: the site's RPC relay first, then the allow-listed public endpoints.
      const base = createPublicClient({ chain: baseChain, transport: createBaseReadTransport() });
      const mainnet = createPublicClient({
        chain: mainnetChain,
        transport: fallback([
          ...goldenFleasRelayTransport("ethereum"),
          http("https://ethereum.publicnode.com", { timeout: 8_000 }),
        ]),
      });
      const [b, e] = await Promise.allSettled([
        fetchFeePayments(8453, base),
        fetchFeePayments(1, mainnet),
      ]);
      return {
        payments: [
          ...(b.status === "fulfilled" ? b.value : []),
          ...(e.status === "fulfilled" ? e.value : []),
        ],
        failed: [b, e].filter((x) => x.status === "rejected").length,
      };
    },
  });

  const payUsd = (p: FeePayment) => {
    const amount = Number(formatUnits(p.amount, p.decimals));
    const sym = p.symbol.toUpperCase();
    if (STABLE.has(sym)) return amount;
    if (ETHLIKE.has(sym)) return ethUsd === null ? null : amount * ethUsd;
    return null;
  };
  interface Row {
    usd: number;
    unpriced: number;
  }
  const empty = (): Record<"today" | "7d" | "all", Row> => ({
    today: { usd: 0, unpriced: 0 },
    "7d": { usd: 0, unpriced: 0 },
    all: { usd: 0, unpriced: 0 },
  });
  const dex = { "/swap": empty(), "/v4": empty() };
  for (const p of fees.data?.payments ?? []) {
    const v = payUsd(p);
    for (const w of windowOf(p.timestamp, now)) {
      if (v === null) dex[p.source][w].unpriced++;
      else dex[p.source][w].usd += v;
    }
  }

  const bots: Array<[string, Record<"today" | "7d" | "all", Row & { lossUsd: number }>]> = [];
  for (const [bot, days] of Object.entries(insights?.pnl ?? {})) {
    const acc = {
      today: { usd: 0, unpriced: 0, lossUsd: 0 },
      "7d": { usd: 0, unpriced: 0, lossUsd: 0 },
      all: { usd: 0, unpriced: 0, lossUsd: 0 },
    };
    for (const d of days) {
      const loss = Number(formatEther(BigInt(d.lossWei))) * (ethUsd ?? 0);
      let profit = 0;
      let unpriced = 0;
      for (const [q, v] of Object.entries(d.profitByQuote)) {
        const sym = q.toUpperCase();
        if (STABLE.has(sym)) profit += v;
        else if (ETHLIKE.has(sym) && ethUsd !== null) profit += v * ethUsd;
        else unpriced++;
      }
      for (const w of windowOf(`${d.day}T12:00:00Z`, now)) {
        acc[w].usd += profit;
        acc[w].lossUsd += loss;
        acc[w].unpriced += unpriced;
      }
    }
    bots.push([bot, acc]);
  }
  const cell = (r: Row) => `${usd(r.usd)}${r.unpriced ? ` +${r.unpriced} unpriced` : ""}`;
  const net = (r: Row & { lossUsd: number }) => r.usd - r.lossUsd;
  const total = (w: "today" | "7d" | "all") =>
    dex["/swap"][w].usd + dex["/v4"][w].usd + bots.reduce((s, [, a]) => s + net(a[w]), 0);

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          Is the platform making money?
          {ethUsd !== null && <Badge variant="outline">ETH {usd(ethUsd)}</Badge>}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-left">
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th className="py-1 pr-3">Source</th>
                <th className="py-1 pr-3">Today (UTC)</th>
                <th className="py-1 pr-3">Last 7 days</th>
                <th className="py-1">All time</th>
              </tr>
            </thead>
            <tbody className="font-mono text-xs">
              <tr className="border-t">
                <td className="py-1 pr-3 font-sans">/swap fee (0.25%, Base)</td>
                <td>{cell(dex["/swap"].today)}</td>
                <td>{cell(dex["/swap"]["7d"])}</td>
                <td>{cell(dex["/swap"].all)}</td>
              </tr>
              <tr className="border-t">
                <td className="py-1 pr-3 font-sans">/v4 fee (0.25%)</td>
                <td>{cell(dex["/v4"].today)}</td>
                <td>{cell(dex["/v4"]["7d"])}</td>
                <td>{cell(dex["/v4"].all)}</td>
              </tr>
              <tr className="border-t">
                <td className="py-1 pr-3 font-sans">Limit orders (CoW partner fee)</td>
                <td colSpan={3} className="font-sans text-muted-foreground">
                  Paid weekly in WETH by CoW; not tracked until the first payout.
                </td>
              </tr>
              {bots.map(([bot, a]) => (
                <tr key={bot} className="border-t">
                  <td className="py-1 pr-3 font-sans">
                    {bot === "backrun" ? "Ethereum backrun bot" : `${bot} arbitrage bot`} (payouts −
                    transaction costs)
                  </td>
                  {(["today", "7d", "all"] as const).map((w) => (
                    <td key={w} className={net(a[w]) < 0 ? "text-red-600" : ""}>
                      {usd(net(a[w]))}
                    </td>
                  ))}
                </tr>
              ))}
              <tr className="border-t-2 font-semibold">
                <td className="py-1 pr-3 font-sans">Total</td>
                {(["today", "7d", "all"] as const).map((w) => (
                  <td key={w} className={total(w) < 0 ? "text-red-600" : "text-emerald-700"}>
                    {usd(total(w))}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
        <RecordedPayouts payouts={insights?.payouts} />
        <p className="text-xs text-muted-foreground">
          DEX fees are read from chain data since {FEES_LIVE_SINCE.slice(0, 10)} (payments to the
          fee wallet from the /swap fee contract and from Uniswap v4 in other wallets&apos; swaps).
          {fees.isPending && " Loading fee payments…"}
          {fees.isError && " Fee payments could not be loaded right now."}
          {!!fees.data?.failed && " One chain's explorer did not answer; its fees are missing."} Bot
          token payouts and transaction costs are converted at the current ETH price; tokens without
          a price are counted as unpriced.
          {insights && !insights.complete && " Bot history is still loading."}
          {Object.values(insights?.pnl ?? {}).some((days) =>
            days.some((d) => (d.unpricedGas ?? 0) > 0)
          ) && " P&L is provisional: some historical transaction costs still need verification."}
        </p>
      </CardContent>
    </Card>
  );
}

// ── 2. Base speed ──────────────────────────────────────────────────────────────────────────────

export function BaseSpeedCard({ sends }: { sends: BaseSend[] }) {
  const recent = sends.slice(0, 12);
  const late = recent.filter((s) => s.blocksLate !== null).map((s) => s.blocksLate!);
  const avgLate = late.length ? late.reduce((a, b) => a + b, 0) / late.length : null;
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          Base: how fast sends get into a block
          {avgLate !== null && (
            <Badge variant={avgLate > 2 ? "destructive" : "outline"}>
              avg {avgLate.toFixed(1)} blocks late (~{(avgLate * 0.2).toFixed(1)} s)
            </Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        <p className="text-xs text-muted-foreground">
          Base makes a block every 0.2 s. A trade is priced on one block; the later it lands, the
          more likely the price gap has closed and the contract reverts it.
        </p>
        {recent.length === 0 ? (
          <p className="text-muted-foreground">No Base sends recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left font-mono text-xs">
              <thead className="font-sans text-muted-foreground">
                <tr>
                  <th className="py-1 pr-2">Time (UTC)</th>
                  <th className="pr-2">Pair</th>
                  <th className="pr-2">Decide</th>
                  <th className="pr-2">Send</th>
                  <th className="pr-2">Landed</th>
                  <th className="pr-2">Position</th>
                  <th className="pr-2">Result</th>
                  <th>Why</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((s) => (
                  <tr key={s.tx} className="border-t">
                    <td className="py-1 pr-2">
                      <a
                        href={`https://basescan.org/tx/${s.tx}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-indigo-700 hover:underline"
                      >
                        {s.t.slice(5, 16).replace("T", " ")}
                      </a>
                    </td>
                    <td className="pr-2">{s.pair}</td>
                    <td className="pr-2">{s.scanMs === null ? "—" : `${s.scanMs} ms`}</td>
                    <td className="pr-2">{s.networkMs === null ? "—" : `${s.networkMs} ms`}</td>
                    <td className={`pr-2 ${(s.blocksLate ?? 0) > 2 ? "text-red-600" : ""}`}>
                      {s.blocksLate === null ? "—" : `+${s.blocksLate} blk`}
                    </td>
                    <td className="pr-2">{s.txIndex ?? "—"}</td>
                    <td
                      className={`pr-2 ${s.status === "landed" ? "text-emerald-700" : s.status === "reverted" ? "text-red-600" : ""}`}
                    >
                      {s.status ?? "pending"}
                    </td>
                    <td className="max-w-[220px] truncate" title={s.revertReason ?? ""}>
                      {s.revertReason ?? ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ── 3. Why Ethereum loses ──────────────────────────────────────────────────────────────────────

export function EthereumLossCard({ insights }: { insights: ArbInsights }) {
  const s = insights.lossSplit;
  const r = insights.builderRouting;
  const pct = (n: number) => (s.total ? `${Math.round((n / s.total) * 100)}%` : "—");
  const builders = Object.entries(s.byBuilder)
    .map(([name, c]) => ({ name, ...c, total: c.outbidButLost + c.floorLimited + c.outpriced }))
    .sort((a, b) => b.total - a.total)
    .slice(0, 6);
  const notIncluded = r.receipts["not included"] ?? 0;
  const included = Object.entries(r.receipts)
    .filter(([k]) => k !== "not included")
    .reduce((n, [, v]) => n + v, 0);
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          Ethereum: why backruns lose
          <Badge variant="outline">{s.total} verified same-route payment comparisons</Badge>
          {!insights.complete && <Badge variant="secondary">history loading</Badge>}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="grid gap-2 sm:grid-cols-3">
          <div className="rounded-lg border p-2">
            <div className="text-xs text-muted-foreground">Our recorded bid ≥ observed payment</div>
            <div className="text-lg font-semibold">
              {s.outbidButLost} <span className="text-xs">{pct(s.outbidButLost)}</span>
            </div>
            <div className="text-xs text-muted-foreground">
              Payment alone does not establish delivery, timing or why the bundle missed.
            </div>
          </div>
          <div className="rounded-lg border p-2">
            <div className="text-xs text-muted-foreground">
              Observed payment within modeled budget
            </div>
            <div className="text-lg font-semibold">
              {s.floorLimited} <span className="text-xs">{pct(s.floorLimited)}</span>
            </div>
            <div className="text-xs text-muted-foreground">
              A model comparison, not proof that a larger bid would have landed.
            </div>
          </div>
          <div className="rounded-lg border p-2">
            <div className="text-xs text-muted-foreground">
              Observed payment above modeled budget
            </div>
            <div className="text-lg font-semibold">
              {s.outpriced} <span className="text-xs">{pct(s.outpriced)}</span>
            </div>
            <div className="text-xs text-muted-foreground">
              Different costs, refund terms or execution conditions may explain the difference.
            </div>
          </div>
        </div>
        {builders.length > 0 && (
          <div className="max-w-full overflow-x-auto">
            <table className="w-full text-left font-mono text-xs">
              <thead className="font-sans text-muted-foreground">
                <tr>
                  <th className="py-1 pr-2">Block builder</th>
                  <th className="pr-2">Bid ≥ payment</th>
                  <th className="pr-2">Within budget</th>
                  <th>Above budget</th>
                </tr>
              </thead>
              <tbody>
                {builders.map((b) => (
                  <tr key={b.name} className="border-t">
                    <td className="py-1 pr-2">{b.name}</td>
                    <td className="pr-2">{b.outbidButLost}</td>
                    <td className="pr-2">{b.floorLimited}</td>
                    <td>{b.outpriced}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="rounded-lg border p-2 text-xs">
          <div className="font-semibold">Historical builder-scoped submissions</div>
          {r.since ? (
            <p>
              Since {r.since.slice(0, 16).replace("T", " ")} UTC: {r.scopedAccepted} accepted with
              the builder list, {r.fallbacks} resent without it
              {r.lastFallbackError ? ` (last: ${r.lastFallbackError})` : ""}. Outcomes:{" "}
              <span className={included > 0 ? "text-emerald-700" : "text-red-600"}>
                {included} included
              </span>
              , {notIncluded} not included.
            </p>
          ) : (
            <p className="text-muted-foreground">
              No builder-scoped submissions recorded. Current submissions may inherit the
              prerequisite’s builder permissions.
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

// ── 4. Operator gas ────────────────────────────────────────────────────────────────────────────

export function OperatorGasCard({
  chains,
}: {
  chains: Array<{ chain: string; operatorGas?: OperatorGasStatus }>;
}) {
  const rows = chains.filter((c) => c.operatorGas);
  if (rows.length === 0) return null;
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Bot gas wallets</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        {rows.map(({ chain, operatorGas: g }) => {
          const bal = BigInt(g!.balanceWei);
          const warn = BigInt(g!.warnWei);
          const min = BigInt(g!.minWei);
          const fill = Math.min(100, Number((bal * 100n) / (warn * 2n || 1n)));
          return (
            <div key={chain} className="space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium capitalize">{chain}</span>
                <span className="font-mono text-xs">
                  {eth(bal)}{" "}
                  <Badge
                    variant={
                      g!.level === "ok"
                        ? "outline"
                        : g!.level === "low"
                          ? "secondary"
                          : "destructive"
                    }
                  >
                    {g!.level}
                  </Badge>
                </span>
              </div>
              <div className="h-2 w-full rounded bg-slate-200">
                <div
                  className={`h-2 rounded ${bal < min ? "bg-red-500" : bal < warn ? "bg-amber-500" : "bg-emerald-500"}`}
                  style={{ width: `${fill}%` }}
                />
              </div>
              <div className="text-xs text-muted-foreground">
                Warn below {eth(warn, 4)}, minimum {eth(min, 4)} ·{" "}
                <span className="font-mono">{g!.address.slice(0, 10)}…</span>
              </div>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

// ── Equity funnel: E = L × B_r × S_r × A ─────────────────────────────────────────────────────────

export interface FunnelCounts {
  attempts: number;
  accepted: number;
  landed: number;
  reverted: number;
  notIncluded: number;
  realizedLossWei: string;
}

export interface FunnelRow {
  bot: string;
  label: string;
  /** Per-send counts (every bundle or transaction). */
  execution?: FunnelCounts | undefined;
  /** Per-opportunity counts; preferred when present. */
  unique?: OpportunityCounts | undefined;
}

/**
 * The counts the funnel math uses: one per unique opportunity when the bot reports them, otherwise
 * per send. `landed` here means landed without reverting (a success), as in the per-send funnel.
 * Revert gas stays the per-send total: every reverted transaction paid it.
 */
export function funnelCounts(row: FunnelRow): FunnelCounts | undefined {
  const u = row.unique;
  if (!u) return row.execution;
  return {
    attempts: u.sent,
    accepted: u.accepted,
    landed: u.succeeded,
    reverted: u.reverted,
    notIncluded: Math.max(0, u.accepted - u.landed),
    realizedLossWei: row.execution?.realizedLossWei ?? "0",
  };
}

/** One bot's funnel: E = L × B_r × S_r × A, and the real net after reverted trades' gas. */
export function funnelMath(
  ex: FunnelCounts,
  profitUsd: number,
  ethUsd: number | null
): {
  L: number;
  Br: number;
  Sr: number;
  A: number;
  E: number;
  revertCostUsd: number | null;
  net: number | null;
} {
  const L = ex.attempts;
  const Br = L > 0 ? ex.accepted / L : 0;
  const Sr = ex.accepted > 0 ? ex.landed / ex.accepted : 0;
  const A = ex.landed > 0 ? profitUsd / ex.landed : 0;
  const E = L * Br * Sr * A;
  const revertCostUsd =
    ethUsd === null ? null : Number(formatEther(BigInt(ex.realizedLossWei || "0"))) * ethUsd;
  return { L, Br, Sr, A, E, revertCostUsd, net: revertCostUsd === null ? null : E - revertCostUsd };
}

export function EquityFunnelCard({
  rows,
  insights,
}: {
  rows: FunnelRow[];
  insights?: ArbInsights | undefined;
}) {
  const ethUsd = useEthUsd().data ?? null;
  const profitUsd = (bot: string) => {
    let usdSum = 0;
    for (const d of insights?.pnl[bot] ?? []) {
      if (ethUsd !== null) usdSum -= Number(formatEther(BigInt(d.successCostWei ?? "0"))) * ethUsd;
      for (const [q, v] of Object.entries(d.profitByQuote)) {
        const sym = q.toUpperCase();
        if (STABLE.has(sym)) usdSum += v;
        else if (ETHLIKE.has(sym) && ethUsd !== null) usdSum += v * ethUsd;
      }
    }
    return usdSum;
  };
  const computed = rows
    .map((r) => ({ ...r, counts: funnelCounts(r) }))
    .filter((r) => r.counts)
    .map((r) => ({ ...r, m: funnelMath(r.counts!, profitUsd(r.bot), ethUsd) }));
  const perOpportunity = computed.some((r) => r.unique);
  const totalE = computed.reduce((s, r) => s + r.m.E, 0);
  const totalNet = computed.every((r) => r.m.net !== null)
    ? computed.reduce((s, r) => s + (r.m.net ?? 0), 0)
    : null;
  const pct = (x: number) => `${(x * 100).toFixed(x > 0 && x < 0.001 ? 3 : 1)}%`;
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          Equity funnel
          <Badge variant="outline" className="font-mono">
            E = L × B_r × S_r × A
          </Badge>
          <Badge variant={perOpportunity ? "default" : "secondary"}>
            {perOpportunity ? "per unique opportunity" : "per send"}
          </Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] text-left font-mono text-xs">
            <thead className="font-sans text-muted-foreground">
              <tr>
                <th className="py-1 pr-2">Bot</th>
                <th className="pr-2" title="Unique opportunities sent (raw sends in brackets)">
                  L · opportunities
                </th>
                <th className="pr-2" title="Share the relay or sequencer accepted">
                  B_r · bid accepted
                </th>
                <th className="pr-2" title="Share of accepted that landed without reverting">
                  S_r · succeeded
                </th>
                <th className="pr-2" title="Average profit per successful trade">
                  A · avg profit
                </th>
                <th className="pr-2">E</th>
                <th className="pr-2" title="Gas paid by reverted trades">
                  Revert cost
                </th>
                <th>Net equity</th>
              </tr>
            </thead>
            <tbody>
              {computed.map(({ bot, label, counts: ex, execution, unique, m }) => (
                <tr key={bot} className="border-t">
                  <td className="py-1 pr-2 font-sans">{label}</td>
                  <td className="pr-2">
                    {m.L.toLocaleString()}
                    {unique && execution && (
                      <span className="text-muted-foreground">
                        {" "}
                        ({execution.attempts.toLocaleString()} sends)
                      </span>
                    )}
                  </td>
                  <td className="pr-2">
                    {pct(m.Br)} <span className="text-muted-foreground">({ex!.accepted})</span>
                  </td>
                  <td className="pr-2">
                    {pct(m.Sr)} <span className="text-muted-foreground">({ex!.landed})</span>
                  </td>
                  <td className="pr-2">{usd(m.A)}</td>
                  <td className="pr-2">{usd(m.E)}</td>
                  <td className="pr-2">{m.revertCostUsd === null ? "—" : usd(m.revertCostUsd)}</td>
                  <td className={m.net !== null && m.net < 0 ? "text-red-600" : "text-emerald-700"}>
                    {m.net === null ? "—" : usd(m.net)}
                  </td>
                </tr>
              ))}
              <tr className="border-t-2 font-semibold">
                <td className="py-1 pr-2 font-sans" colSpan={5}>
                  All bots
                </td>
                <td className="pr-2">{usd(totalE)}</td>
                <td />
                <td
                  className={
                    totalNet !== null && totalNet < 0 ? "text-red-600" : "text-emerald-700"
                  }
                >
                  {totalNet === null ? "—" : usd(totalNet)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted-foreground">
          L = unique opportunities sent (a route on one block, or one user transaction for the
          backrun, however many bundles it took) · B_r = accepted ÷ sent · S_r = landed without
          reverting ÷ accepted · A = realized profit ÷ successful opportunities, i.e. (P_s − P_b) as
          the contract paid it after the builder bid. E = L·B_r·S_r·A, which equals total realized
          profit. Net equity = E − gas of reverted trades (on Base a revert still pays gas; on
          Ethereum a bundle that is not included costs nothing). Gas of successful trades is not yet
          subtracted. E₀ (starting equity) is taken as 0, so the table shows equity generated since
          each bot started.
        </p>
      </CardContent>
    </Card>
  );
}
