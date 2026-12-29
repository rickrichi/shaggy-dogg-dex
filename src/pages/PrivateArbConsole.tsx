import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  ArrowRight,
  Check,
  ExternalLink,
  Loader2,
  LockKeyhole,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { formatEther, formatUnits } from "viem";
import { createSiweMessage } from "viem/siwe";
import { useAccount, useSignMessage } from "wagmi";

import { Button } from "@/components/ui/button";
import { ADMIN_SESSION_KEY } from "@/hooks/useAdminData";
import { fetchAdminNonce, signInAdmin, signOutAdmin } from "@/lib/adminApi";
import {
  fetchScannerSession,
  fetchScannerSummary,
  isScannerAuthError,
  SCANNER_OWNER,
  SCANNER_QUERY_KEY,
  SCANNER_SESSION_KEY,
} from "@/lib/arbScannerApi";

import type { ScannerRoute, ScannerSnapshot, ScannerTrade } from "@/lib/arbScannerApi";

const shortAddress = (value: string) => `${value.slice(0, 6)}…${value.slice(-4)}`;
const dollar = (raw: string | null | undefined) => {
  if (raw == null) return "—";
  const amount = Number(formatUnits(BigInt(raw), 6));
  return `${amount < 0 ? "−" : ""}$${Math.abs(amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
};
const time = (value: string | null) => (value ? new Date(value).toLocaleTimeString() : "—");
const routeName = (route: ScannerRoute | ScannerTrade) =>
  route.path?.length ? route.path.join(" → ") : route.pair;
const routeVenues = (route: ScannerRoute | ScannerTrade) =>
  route.venues?.length ? route.venues : [route.buyVenue, route.sellVenue];
const loanAmount = (route: ScannerRoute | ScannerTrade) => {
  if (!route.loanAsset || route.loanAmount == null || route.loanDecimals == null) return null;
  return `${formatUnits(BigInt(route.loanAmount), route.loanDecimals)} ${route.loanAsset}`;
};
const bidShare = (bps: number) =>
  `${(bps / 100).toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;
const dateTime = (value: string | null) =>
  value
    ? new Date(value).toLocaleString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    : "—";
const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : "The scanner service did not answer.";
const heartbeatAge = (receivedAt: string | null | undefined, now: number) => {
  if (!receivedAt) return "an unknown interval";
  const seconds = Math.max(0, Math.floor((now - Date.parse(receivedAt)) / 1000));
  return seconds < 60
    ? `${seconds} sec`
    : seconds < 3600
      ? `${Math.floor(seconds / 60)} min`
      : `${Math.floor(seconds / 3600)} hr`;
};

function Metric({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="p-5">
      <dt className="text-xs font-medium text-slate-500">{label}</dt>
      <dd className="mt-2 font-mono text-2xl font-semibold tracking-tight text-slate-950">
        {value}
      </dd>
      <p className="mt-1 text-xs text-slate-500">{detail}</p>
    </div>
  );
}

function ExecutionOutcomes({ snapshot }: { snapshot: ScannerSnapshot }) {
  const { sent, confirmed, reverted } = snapshot.counters;
  const unsettled = Math.max(0, sent - confirmed - reverted);
  const outcomes = [
    {
      label: "Submitted",
      count: sent,
      detail: "All sends this run",
      color: "border-slate-800 bg-slate-950 text-white",
      secondary: "text-slate-300",
    },
    {
      label: "Confirmed",
      count: confirmed,
      detail: "Successful receipts",
      color: "border-emerald-500 bg-emerald-50 text-emerald-950",
      secondary: "text-emerald-800",
    },
    {
      label: "Reverted",
      count: reverted,
      detail: "Failed receipts",
      color: "border-rose-500 bg-rose-50 text-rose-950",
      secondary: "text-rose-800",
    },
    {
      label: "Not yet settled",
      count: unsettled,
      detail: "Awaiting or unresolved",
      color: "border-amber-500 bg-amber-50 text-amber-950",
      secondary: "text-amber-800",
    },
  ];
  return (
    <section aria-labelledby="execution-outcomes-heading" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="execution-outcomes-heading" className="font-semibold text-slate-950">
          Execution outcomes
        </h2>
        <p className="text-xs text-slate-500">
          Scanner run totals · not limited to the recent ledger
        </p>
      </div>
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-[1.1fr_1fr_1fr_1fr]">
        {outcomes.map((outcome) => (
          <div key={outcome.label} className={`rounded-lg border-t-4 p-4 ${outcome.color}`}>
            <dt className="text-sm font-semibold">{outcome.label}</dt>
            <dd className="my-2 font-mono text-4xl font-semibold tracking-tight">
              {outcome.count.toLocaleString()}
            </dd>
            <p className={`text-xs ${outcome.secondary}`}>{outcome.detail}</p>
          </div>
        ))}
      </dl>
    </section>
  );
}

const statusLabels: Record<ScannerTrade["status"], string> = {
  submitted: "Submitted",
  success: "Confirmed",
  reverted: "Reverted",
  unresolved: "Unresolved",
};
const statusColors: Record<ScannerTrade["status"], string> = {
  submitted: "bg-amber-50 text-amber-800",
  success: "bg-emerald-50 text-emerald-800",
  reverted: "bg-rose-50 text-rose-800",
  unresolved: "border border-dashed border-violet-300 bg-violet-50 text-violet-900",
};

function TradeLedger({ trades }: { trades: ScannerTrade[] }) {
  return (
    <section
      className="overflow-hidden rounded-xl border border-slate-200 bg-white"
      aria-labelledby="execution-heading"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-4">
        <div>
          <h2 id="execution-heading" className="font-semibold text-slate-950">
            Execution ledger
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            The scanner’s real submissions and receipts, in one place.
          </p>
        </div>
        <span className="font-mono text-xs text-slate-500">{trades.length} recent</span>
      </div>
      {trades.length === 0 ? (
        <div className="px-5 py-9 text-center">
          <Activity className="mx-auto size-6 text-slate-400" />
          <p className="mt-3 text-sm font-medium text-slate-700">No transactions reported</p>
          <p className="mt-1 text-xs text-slate-500">
            A quote becomes a submission only when the existing scanner sends it.
          </p>
        </div>
      ) : (
        <>
          <p
            className="border-b border-slate-200 bg-slate-50 px-5 py-3 text-xs font-medium text-slate-600 lg:hidden"
            id="ledger-scroll-hint"
          >
            Scroll horizontally for expected net, payouts, fees and transaction details.
          </p>
          <div
            className="overflow-x-auto focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-purple-600"
            role="region"
            aria-label="Scrollable execution details"
            aria-describedby="ledger-scroll-hint"
            tabIndex={0}
          >
            <table className="w-full min-w-[1050px] text-left text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500">
                <tr>
                  <th className="px-5 py-3 font-medium">Status / settlement</th>
                  <th className="px-4 py-3 font-medium">Route</th>
                  <th className="px-4 py-3 text-right font-medium">Borrow</th>
                  <th className="px-4 py-3 text-right font-medium">
                    Expected net <span className="block font-normal">(estimate)</span>
                  </th>
                  <th className="px-4 py-3 text-right font-medium">Reported payout</th>
                  <th className="px-4 py-3 font-medium">Fee coverage</th>
                  <th className="px-5 py-3 font-medium">Transaction</th>
                </tr>
              </thead>
              <tbody>
                {[...trades]
                  .sort((a, b) => Date.parse(b.submittedAt) - Date.parse(a.submittedAt))
                  .map((trade) => (
                    <tr key={trade.hash} className="border-t border-slate-100 align-top">
                      <td className="px-5 py-4">
                        <span
                          className={`inline-flex rounded px-2 py-1 text-xs font-semibold ${statusColors[trade.status]}`}
                        >
                          {statusLabels[trade.status]}
                        </span>
                        <div className="mt-2 text-xs text-slate-600">
                          Submitted{" "}
                          <span className="block font-mono">{dateTime(trade.submittedAt)}</span>
                        </div>
                        {trade.settledAt && (
                          <div className="mt-2 text-xs text-slate-500">
                            Settled{" "}
                            <span className="block font-mono">{dateTime(trade.settledAt)}</span>
                          </div>
                        )}
                      </td>
                      <td className="p-4">
                        <div className="font-medium text-slate-800">{routeName(trade)}</div>
                        <div className="mt-1 text-xs text-slate-500">
                          {routeVenues(trade).join(" → ")}
                        </div>
                        {trade.estimatedBidUsdc != null && (
                          <div className="mt-2 text-xs text-slate-600">
                            Estimated bid{" "}
                            <span className="font-mono">{dollar(trade.estimatedBidUsdc)}</span>
                          </div>
                        )}
                      </td>
                      <td className="p-4 text-right font-mono text-xs">
                        {loanAmount(trade) && <div>{loanAmount(trade)}</div>}
                        <div className={loanAmount(trade) ? "mt-1 text-slate-500" : ""}>
                          {loanAmount(trade) ? "≈ " : ""}
                          {dollar(trade.borrowUsdc)}
                          {loanAmount(trade) ? " USD equivalent" : ""}
                        </div>
                      </td>
                      <td className="p-4 text-right font-mono text-xs">
                        {dollar(trade.expectedNetUsdc)}
                      </td>
                      <td className="p-4 text-right font-mono text-xs">
                        {dollar(trade.profitUsdc)}
                      </td>
                      <td className="p-4 text-xs text-slate-600">
                        <p className="font-medium">
                          {trade.executionFeeWei == null
                            ? trade.status === "unresolved"
                              ? "Receipt not found"
                              : trade.status === "submitted"
                                ? "Awaiting receipt"
                                : "Execution fee unavailable"
                            : trade.l1FeeWei == null
                              ? "L1 fee unavailable"
                              : "Execution + L1 recorded"}
                        </p>
                        {trade.executionFeeWei != null && (
                          <div className="mt-1 font-mono">
                            {formatEther(BigInt(trade.executionFeeWei))} ETH execution
                          </div>
                        )}
                        {trade.l1FeeWei != null && (
                          <div className="mt-1 font-mono">
                            {formatEther(BigInt(trade.l1FeeWei))} ETH L1
                          </div>
                        )}
                        {trade.gasCostUsdcEstimate != null && (
                          <div className="mt-2">
                            Gas estimate{" "}
                            <span className="font-mono">{dollar(trade.gasCostUsdcEstimate)}</span>
                          </div>
                        )}
                      </td>
                      <td className="px-5 py-4">
                        <a
                          className="inline-flex items-center gap-1 font-mono text-xs text-purple-700 underline-offset-4 hover:underline"
                          href={`https://basescan.org/tx/${trade.hash}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {shortAddress(trade.hash)}
                          <ExternalLink className="size-3" />
                        </a>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <p className="border-t border-slate-100 px-5 py-3 text-xs leading-relaxed text-slate-500">
        Reported payouts are loan-repayment surplus, not fully net wallet profit. USD gas values are
        estimates; missing L1 fees remain unknown.
      </p>
    </section>
  );
}

function ScannerDetails({ snapshot, current }: { snapshot: ScannerSnapshot; current: boolean }) {
  const route = snapshot.bestRoute;
  const negative = Boolean(route && BigInt(route.estimatedNetUsdc) < 0n);
  return (
    <>
      <ExecutionOutcomes snapshot={snapshot} />
      <TradeLedger trades={snapshot.trades} />
      <dl className="grid grid-cols-1 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white sm:grid-cols-2 sm:divide-x sm:divide-y-0">
        <Metric
          label="Reported payout"
          value={dollar(snapshot.counters.reportedProfitUsdc)}
          detail="Before wallet gas costs"
        />
        <Metric
          label="Estimated gas spent"
          value={dollar(snapshot.counters.estimatedGasSpentUsdc)}
          detail="L1 fee may be incomplete"
        />
      </dl>
      <div className="grid gap-5 lg:grid-cols-[1.45fr_1fr]">
        <section
          className={`rounded-xl border p-5 ${current ? "border-slate-200 bg-white" : "border-slate-200 bg-slate-50"}`}
          aria-labelledby="route-heading"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2
              id="route-heading"
              className={`font-semibold ${current ? "text-slate-950" : "text-slate-600"}`}
            >
              {current ? "Best reported route" : "Last known route"}
            </h2>
            <span className="rounded bg-purple-50 px-2 py-1 text-xs font-semibold text-purple-700">
              {current ? "Estimate" : "Last known · estimate"}
            </span>
          </div>
          {route ? (
            <>
              <div className="my-5 flex flex-wrap items-end justify-between gap-4">
                <span className="break-words font-mono text-xl font-semibold text-slate-800">
                  {routeName(route)}
                </span>
                <div>
                  <p className="text-xs font-medium text-slate-500">Estimated net</p>
                  <p
                    className={`mt-1 font-mono text-2xl font-semibold ${negative ? "text-rose-700" : current ? "text-slate-950" : "text-slate-600"}`}
                  >
                    {dollar(route.estimatedNetUsdc)}
                  </p>
                  {negative && (
                    <p className="mt-1 text-xs font-medium text-rose-700">Below break-even</p>
                  )}
                </div>
              </div>
              <div className="flex flex-col items-start gap-3 rounded-lg border border-slate-200 bg-white p-4 sm:flex-row sm:items-center">
                {routeVenues(route).map((venue, index, venues) => (
                  <div
                    key={`${venue}-${index}`}
                    className="flex min-w-0 flex-1 flex-col items-start gap-3 sm:flex-row sm:items-center"
                  >
                    {index > 0 && (
                      <ArrowRight
                        className="size-4 shrink-0 rotate-90 text-slate-400 sm:rotate-0"
                        aria-hidden="true"
                      />
                    )}
                    <div className="min-w-0">
                      <p className="text-xs uppercase tracking-wider text-slate-500">
                        {venues.length === 2 ? (index === 0 ? "Buy" : "Sell") : `Leg ${index + 1}`}
                      </p>
                      <p className="mt-1 break-words text-sm font-medium">{venue}</p>
                    </div>
                  </div>
                ))}
              </div>
              <dl
                className={`mt-5 grid grid-cols-1 gap-3 text-xs ${route.estimatedSlackUsdc != null ? "sm:grid-cols-2" : "sm:grid-cols-3"}`}
              >
                <div>
                  <dt className="text-slate-500">Gross</dt>
                  <dd className="mt-1 font-mono">{dollar(route.grossUsdc)}</dd>
                </div>
                {route.estimatedSlackUsdc != null && (
                  <div>
                    <dt className="text-slate-500">− Reserved route slack</dt>
                    <dd className="mt-1 font-mono">{dollar(route.estimatedSlackUsdc)}</dd>
                  </div>
                )}
                <div>
                  <dt className="text-slate-500">
                    {route.estimatedBidUsdc != null ? "− Estimated gas + bid" : "− Estimated gas"}
                  </dt>
                  <dd className="mt-1 font-mono">{dollar(route.estimatedGasUsdc)}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">= Estimated net</dt>
                  <dd
                    className={`mt-1 font-mono font-semibold ${negative ? "text-rose-700" : "text-slate-800"}`}
                  >
                    {dollar(route.estimatedNetUsdc)}
                  </dd>
                </div>
              </dl>
              {route.estimatedBidUsdc != null && (
                <p className="mt-4 text-xs text-slate-600">
                  Estimated bid <span className="font-mono">{dollar(route.estimatedBidUsdc)}</span>{" "}
                  <span className="text-slate-500">· included in the gas + bid estimate</span>
                </p>
              )}
              <p className="mt-4 text-xs text-slate-600">
                Borrow size{" "}
                <span className="font-mono">{loanAmount(route) ?? dollar(route.borrowUsdc)}</span>
                {loanAmount(route) && (
                  <span className="mt-1 block text-slate-500">
                    ≈ {dollar(route.borrowUsdc)} USD equivalent (estimate)
                  </span>
                )}
              </p>
            </>
          ) : (
            <p className="py-10 text-center text-sm text-slate-500">
              No route has been reported by this scanner run.
            </p>
          )}
          <p className="mt-5 border-t border-slate-200 pt-3 text-xs leading-relaxed text-slate-500">
            Quotes come from <code className="font-mono">{snapshot.source}</code>. An estimated
            margin is an opportunity, not an earned return.
          </p>
        </section>
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="font-semibold text-slate-950">Scanner configuration</h2>
          <p className="mt-1 text-xs text-slate-500">Reported settings · read only</p>
          <dl className="mt-5 space-y-3 text-xs">
            <div className="flex justify-between gap-4">
              <dt className="text-slate-500">Minimum margin</dt>
              <dd className="font-mono">{dollar(snapshot.limits.minProfitUsdc)}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-slate-500">
                {snapshot.limits.kind === "netLoss" ? "Net loss limit (estimate)" : "Gas threshold"}
              </dt>
              <dd className="font-mono">{dollar(snapshot.limits.maxGasSpendUsdc)}</dd>
            </div>
            {snapshot.limits.maxBidUsdc != null && (
              <div className="flex justify-between gap-4">
                <dt className="text-slate-500">Maximum bid (estimate)</dt>
                <dd className="font-mono">{dollar(snapshot.limits.maxBidUsdc)}</dd>
              </div>
            )}
            {snapshot.limits.initialBidShareBps != null && (
              <div className="flex justify-between gap-4">
                <dt className="text-slate-500">Initial bid share</dt>
                <dd className="font-mono">{bidShare(snapshot.limits.initialBidShareBps)}</dd>
              </div>
            )}
            <div className="flex justify-between gap-4">
              <dt className="text-slate-500">
                {snapshot.source === "arb-engine.mjs" ? "HTTP poll delay" : "Scan delay"}
              </dt>
              <dd className="font-mono">{snapshot.limits.intervalMs.toLocaleString()} ms</dd>
            </div>
            <div>
              <dt className="text-slate-500">
                {snapshot.source === "arb-engine.mjs"
                  ? "Maximum search size (USD estimate)"
                  : "Borrow sizes"}
              </dt>
              <dd className="mt-2 flex flex-wrap gap-1.5">
                {snapshot.limits.sizesUsdc.map((size, i) => (
                  <span
                    key={`${size}-${i}`}
                    className="rounded bg-slate-100 px-2 py-1 font-mono text-xs text-slate-700"
                  >
                    {dollar(size)}
                  </span>
                ))}
              </dd>
            </div>
          </dl>
          {snapshot.engine && (
            <dl className="mt-5 space-y-3 border-t border-slate-100 pt-4 text-xs">
              <div className="flex justify-between gap-4">
                <dt className="text-slate-500">Pools / loops</dt>
                <dd className="font-mono">
                  {snapshot.engine.pools.toLocaleString()} /{" "}
                  {snapshot.engine.loops.toLocaleString()}
                </dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-slate-500">Price updates</dt>
                <dd className="font-mono">{snapshot.engine.priceUpdates.toLocaleString()}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-slate-500">Current bid share</dt>
                <dd className="font-mono">{bidShare(snapshot.engine.currentBidShareBps)}</dd>
              </div>
            </dl>
          )}
          <div className="mt-5 border-t border-slate-100 pt-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Markets / venues
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {snapshot.markets.map((m) => (
                <span
                  key={m.symbol}
                  className="rounded border border-slate-200 px-2 py-1 font-mono text-xs text-slate-600"
                >
                  {m.symbol} <span className="text-purple-700">{m.venues}</span>
                </span>
              ))}
            </div>
          </div>
        </section>
      </div>
    </>
  );
}

export default function PrivateArbConsole() {
  const queryClient = useQueryClient();
  const { address, chainId } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [signingIn, setSigningIn] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [authFailure, setAuthFailure] = useState<401 | 403 | null>(null);
  const [now, setNow] = useState(Date.now);
  const walletKey = address?.toLowerCase() ?? "session";
  const ownerSession = useQuery({
    queryKey: [...SCANNER_SESSION_KEY, walletKey],
    queryFn: ({ signal }) => fetchScannerSession(signal),
    retry: false,
    staleTime: 0,
    refetchInterval: 15_000,
  });
  const session = ownerSession.data ?? null;
  const walletMismatch = Boolean(
    address && session && address.toLowerCase() !== session.address.toLowerCase()
  );
  const sessionActive = Boolean(
    session &&
      session.address.toLowerCase() === SCANNER_OWNER &&
      session.expiresAt > now &&
      !walletMismatch &&
      !signingOut
  );
  const summary = useQuery({
    queryKey: [...SCANNER_QUERY_KEY, "summary", walletKey, session?.address],
    queryFn: ({ signal }) => fetchScannerSummary(signal),
    enabled: sessionActive && authFailure === null,
    retry: false,
    refetchInterval: 5_000,
    staleTime: 0,
    gcTime: 0,
  });
  const authLost = isScannerAuthError(summary.error) || isScannerAuthError(ownerSession.error);
  const canView = sessionActive && !authLost && authFailure === null;

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    document.title = "Private arbitrage console | Shaggy Dogg DEX";
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex, nofollow, noarchive";
    document.head.append(meta);
    return () => meta.remove();
  }, []);
  useEffect(() => {
    if (!canView) {
      void queryClient.cancelQueries({ queryKey: [...SCANNER_QUERY_KEY, "summary"] });
      queryClient.removeQueries({ queryKey: [...SCANNER_QUERY_KEY, "summary"] });
    }
  }, [canView, queryClient]);
  useEffect(() => {
    const error = isScannerAuthError(summary.error)
      ? summary.error
      : isScannerAuthError(ownerSession.error)
        ? ownerSession.error
        : null;
    if (error) setAuthFailure(error.status as 401 | 403);
  }, [summary.error, ownerSession.error]);
  useEffect(
    () => () => {
      void queryClient.cancelQueries({ queryKey: SCANNER_QUERY_KEY });
      queryClient.removeQueries({ queryKey: SCANNER_QUERY_KEY });
    },
    [queryClient]
  );

  async function signIn() {
    if (!address) {
      setMessage("Connect your owner wallet using the wallet button above.");
      return;
    }
    if (address.toLowerCase() !== SCANNER_OWNER) {
      setMessage("Connect the owner wallet 0x9dC0…7C98 to sign in.");
      return;
    }
    setSigningIn(true);
    setMessage(null);
    try {
      const { nonce, enabled } = await fetchAdminNonce();
      if (!enabled) throw new Error("Owner sign-in is not configured on this deployment.");
      const signatureMessage = createSiweMessage({
        domain: window.location.host,
        address,
        statement:
          "Sign in to your private Shaggy Dogg arbitrage console. This signature does not authorize a trade or spend gas.",
        uri: window.location.origin,
        version: "1",
        chainId: chainId ?? 8453,
        nonce,
        issuedAt: new Date(),
        expirationTime: new Date(Date.now() + 5 * 60_000),
      });
      const signature = await signMessageAsync({ message: signatureMessage });
      await signInAdmin(signatureMessage, signature);
      setAuthFailure(null);
      queryClient.removeQueries({ queryKey: SCANNER_QUERY_KEY });
      await queryClient.invalidateQueries({ queryKey: ADMIN_SESSION_KEY });
      await ownerSession.refetch();
    } catch (error) {
      setMessage(
        /rejected|denied/i.test(errorMessage(error))
          ? "The wallet signature was declined."
          : errorMessage(error)
      );
    } finally {
      setSigningIn(false);
    }
  }
  async function signOut() {
    setSigningOut(true);
    setMessage(null);
    void queryClient.cancelQueries({ queryKey: SCANNER_QUERY_KEY });
    queryClient.removeQueries({ queryKey: SCANNER_QUERY_KEY });
    try {
      await signOutAdmin();
      await queryClient.invalidateQueries({ queryKey: ADMIN_SESSION_KEY });
      await ownerSession.refetch();
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setSigningOut(false);
    }
  }
  const denied =
    authFailure === 403 ||
    (isScannerAuthError(ownerSession.error) && ownerSession.error.status === 403) ||
    (isScannerAuthError(summary.error) && summary.error.status === 403) ||
    walletMismatch;
  const data = canView ? summary.data : null;
  const snapshot = data?.snapshot ?? null;
  const fresh = Boolean(
    data?.connected &&
      data.receivedAt &&
      now - Date.parse(data.receivedAt) <= 30_000 &&
      snapshot?.status !== "stopped"
  );
  const reportIsCurrent = fresh && snapshot?.status === "scanning" && !summary.isError;
  const connectionLabel = summary.isError
    ? "Telemetry unavailable"
    : !snapshot
      ? "Awaiting scanner"
      : snapshot.status === "stopped"
        ? "Scanner stopped"
        : snapshot.status === "starting"
          ? "Starting scanner"
          : snapshot.status === "reconnecting"
            ? "Scanner reconnecting"
            : fresh
              ? "Scanner connected"
              : "Heartbeat stale";

  return (
    <main className="mx-auto min-h-[calc(100vh-80px)] max-w-7xl space-y-6 px-4 py-8 text-slate-800 sm:px-6 lg:px-8">
      <header className="flex flex-wrap items-start justify-between gap-5 border-b border-slate-200 pb-6">
        <div>
          <div className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-[0.2em] text-purple-700">
            <LockKeyhole className="size-3.5" />
            Owner access · Base mainnet
          </div>
          <h1 className="text-3xl font-semibold tracking-tight text-slate-950 sm:text-4xl">
            Private arbitrage console
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-500">
            Your scanner. Your execution history. A direct view of the trader you already run.
          </p>
        </div>
        {canView && (
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                void ownerSession.refetch();
                void summary.refetch();
              }}
              disabled={summary.isFetching}
            >
              <RefreshCw className={`mr-2 size-3.5 ${summary.isFetching ? "animate-spin" : ""}`} />
              Refresh
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void signOut()} disabled={signingOut}>
              <LogOut className="mr-2 size-3.5" />
              Sign out
            </Button>
          </div>
        )}
      </header>
      {!canView ? (
        <section className="mx-auto my-12 max-w-xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-200 bg-slate-50 px-7 py-5">
            <span className="inline-flex items-center gap-2 rounded border border-purple-200 bg-purple-50 px-2 py-1 text-xs font-bold uppercase tracking-wider text-purple-800">
              <ShieldCheck className="size-3.5" />
              Signed owner session required
            </span>
          </div>
          <div className="p-7 sm:p-9">
            {ownerSession.isPending ? (
              <div className="flex items-center gap-3 py-8 text-sm text-slate-600">
                <Loader2 className="size-5 animate-spin text-purple-600" />
                Checking your private session…
              </div>
            ) : (
              <>
                <h2 className="text-2xl font-semibold tracking-tight text-slate-950">
                  {denied
                    ? "This console belongs to the owner"
                    : "A private seat at your trading desk"}
                </h2>
                <p className="mt-3 text-sm leading-6 text-slate-600">
                  {denied
                    ? "This wallet or session cannot access the scanner. Sign in with your ShaggyDogg owner wallet."
                    : "Sign in with your owner wallet to see scanner activity. No trade, balance, or route data is loaded before access is verified."}
                </p>
                <div className="my-6 flex items-center gap-3 rounded-lg border border-slate-200 p-3">
                  <Wallet className="size-4 text-purple-600" />
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-widest text-slate-500">
                      Owner wallet
                    </p>
                    <p className="mt-1 font-mono text-sm text-slate-800">0x9dC0…7C98</p>
                  </div>
                  <LockKeyhole className="ml-auto size-4 text-slate-400" />
                </div>
                {ownerSession.isError && !isScannerAuthError(ownerSession.error) && (
                  <p
                    role="alert"
                    className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"
                  >
                    Unable to check access. {errorMessage(ownerSession.error)}
                  </p>
                )}
                {message && (
                  <p role="alert" className="mb-4 text-sm text-rose-700">
                    {message}
                  </p>
                )}
                <Button
                  className="w-full bg-purple-700 font-semibold hover:bg-purple-800"
                  onClick={() => void signIn()}
                  disabled={signingIn || signingOut}
                >
                  {signingIn ? (
                    <Loader2 className="mr-2 size-4 animate-spin" />
                  ) : (
                    <Wallet className="mr-2 size-4" />
                  )}
                  {signingIn ? "Waiting for wallet signature…" : "Sign in with owner wallet"}
                </Button>
                <p className="mt-3 text-center text-xs leading-relaxed text-slate-500">
                  A sign-in signature only. No transaction, no gas, no change to your scanner.
                </p>
                <button
                  className="mt-5 text-xs font-medium text-purple-700 underline-offset-4 hover:underline"
                  onClick={() => void ownerSession.refetch()}
                >
                  Check session again
                </button>
              </>
            )}
          </div>
        </section>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 text-xs">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className="inline-flex items-center gap-2 font-semibold text-slate-800">
                <Check className="size-3.5 text-emerald-600" />
                {shortAddress(session!.address)}
              </span>
              <span
                className={`inline-flex items-center gap-1.5 font-semibold ${reportIsCurrent ? "text-emerald-700" : "text-amber-800"}`}
              >
                <span
                  className={`size-1.5 rounded-full ${reportIsCurrent ? "bg-emerald-500" : "bg-amber-500"}`}
                />
                {connectionLabel}
              </span>
              {snapshot && (
                <span
                  className={`rounded px-2 py-0.5 font-mono text-xs font-bold uppercase ${reportIsCurrent && snapshot.mode === "live" ? "bg-rose-50 text-rose-700" : "bg-slate-100 text-slate-700"}`}
                >
                  {reportIsCurrent ? snapshot.mode : `Last mode: ${snapshot.mode}`}
                </span>
              )}
            </div>
            <span className="font-mono text-xs text-slate-500">
              Last heartbeat {time(data?.receivedAt ?? null)}
            </span>
          </div>
          {snapshot && !reportIsCurrent && !summary.isError && (
            <section
              role="status"
              className="rounded-lg border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-950"
            >
              <p className="font-semibold">
                {snapshot.status === "stopped"
                  ? "Scanner stopped."
                  : snapshot.status === "starting"
                    ? "The scanner is starting; current routes are not ready."
                    : snapshot.status === "reconnecting"
                      ? "The scanner is reconnecting; quotes are last known."
                      : `No heartbeat for ${heartbeatAge(data?.receivedAt, now)}.`}
              </p>
              <p className="mt-1 text-xs leading-relaxed text-amber-900">
                Showing the last report from {dateTime(data?.receivedAt ?? null)}. Treat the figures
                below as history until scanning resumes.
              </p>
            </section>
          )}
          {message && (
            <p role="alert" className="text-sm text-rose-700">
              {message}
            </p>
          )}
          {summary.isPending ? (
            <div className="flex items-center justify-center gap-3 py-20 text-sm text-slate-600">
              <Loader2 className="size-5 animate-spin text-purple-600" />
              Loading your scanner…
            </div>
          ) : summary.isError ? (
            <section role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-6">
              <h2 className="font-semibold text-amber-950">Scanner telemetry unavailable</h2>
              <p className="mt-2 text-sm text-amber-900">{errorMessage(summary.error)}</p>
              <Button className="mt-4" variant="outline" onClick={() => void summary.refetch()}>
                Retry connection
              </Button>
            </section>
          ) : snapshot ? (
            <>
              <div className="flex flex-wrap justify-between gap-2 text-xs text-slate-500">
                <span>
                  Source <code className="font-mono text-slate-700">{snapshot.source}</code> ·
                  Started {new Date(snapshot.startedAt).toLocaleString()}
                </span>
                <span className="font-mono">
                  Last scan {time(snapshot.lastScanAt)} · Block {snapshot.lastBlock ?? "—"}
                  {` · ${snapshot.counters.scans.toLocaleString()} scans · ${snapshot.counters.opportunities.toLocaleString()} ${snapshot.counters.opportunities === 1 ? "opportunity" : "opportunities"}`}
                </span>
              </div>
              <ScannerDetails snapshot={snapshot} current={reportIsCurrent} />
              <p className="break-all text-xs text-slate-500">
                Router{" "}
                <a
                  className="font-mono text-purple-700 hover:underline"
                  href={`https://basescan.org/address/${snapshot.router}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {snapshot.router}
                </a>
              </p>
            </>
          ) : (
            <section className="rounded-xl border border-dashed border-slate-300 bg-white px-6 py-16 text-center">
              <Activity className="mx-auto size-8 text-purple-500" />
              <h2 className="mt-4 text-xl font-semibold text-slate-900">
                Waiting for scanner heartbeat
              </h2>
              <p className="mx-auto mt-3 max-w-lg text-sm leading-6 text-slate-600">
                Your private session is ready. Configure the authenticated telemetry bridge on the
                existing <code className="font-mono">arb-scanner.mjs</code> process to bring its
                scans and receipts into this view.
              </p>
              <p className="mt-4 text-xs text-slate-500">
                Opening this console never starts a second scanner or changes live trading.
              </p>
            </section>
          )}
        </>
      )}
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-4 text-xs text-slate-500">
        <span className="inline-flex items-center gap-1.5">
          <LockKeyhole className="size-3" />
          Wallet-authenticated · private API · no public trading feed
        </span>
        <Link className="font-medium text-purple-700 hover:underline" to="/arbitrage/matrix">
          Back to arbitrage studio
        </Link>
      </footer>
    </main>
  );
}
