import { useState } from "react";

import {
  AlertTriangle,
  ArrowLeftRight,
  Clock,
  ExternalLink,
  Loader2,
  RefreshCw,
  Wallet,
} from "lucide-react";
import { formatUnits } from "viem";
import { useAccount } from "wagmi";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getChainConfig } from "@/config/chains";
import { useUserActivity } from "@/hooks/useUserActivity";
import {
  ACTION_LABELS,
  type ActivityAction,
  formatActivityAmount,
  formatGas,
  type TransactionStatus,
} from "@/lib/activity";

const STATUS_STYLE: Record<TransactionStatus, string> = {
  completed: "bg-emerald-100 text-emerald-800",
  pending: "bg-amber-100 text-amber-900",
  failed: "bg-red-100 text-red-800",
  unknown: "bg-slate-100 text-slate-700",
};

export default function Activity() {
  const { address, isConnected } = useAccount();
  const { transactions, stats, loading, error, warnings, scannedChains, refresh } =
    useUserActivity();
  const [filter, setFilter] = useState<ActivityAction | "all">("all");
  const filtered = transactions.filter((tx) => filter === "all" || tx.action === filter);
  if (!isConnected || !address)
    return (
      <Card className="mx-auto max-w-4xl border-purple-200 bg-white/90">
        <CardContent className="space-y-3 p-8 text-center">
          <Wallet className="mx-auto size-9 text-purple-600" />
          <h1 className="text-xl font-bold text-slate-900">Connect a wallet to view activity</h1>
          <p className="text-sm text-slate-600">
            Review swaps, approvals, liquidity deposits, and transaction fees for your wallet.
          </p>
        </CardContent>
      </Card>
    );
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-slate-950">Wallet activity</h1>
          <p className="mt-2 max-w-2xl text-sm text-slate-600">
            Verified outcomes and actual network costs, one entry per transaction.
          </p>
        </div>
        <Button variant="outline" disabled={loading} onClick={() => void refresh()}>
          {loading ? (
            <Loader2 className="mr-2 size-4 animate-spin" />
          ) : (
            <RefreshCw className="mr-2 size-4" />
          )}
          Refresh activity
        </Button>
      </div>

      <div className="rounded-xl border border-indigo-100 bg-indigo-50/70 p-4 text-xs leading-relaxed text-indigo-950">
        Recent activity only: up to 100 transfers per direction and 40 verified transactions per
        network. Transfers and this browser’s saved liquidity transactions are combined. Approvals
        and failed transactions made elsewhere may be missing. Totals cover the entries shown; gas
        is charged only to this wallet’s initiated transactions.
      </div>

      {(error || warnings.length > 0) && (
        <div
          role="status"
          className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950"
        >
          <p className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="size-4 shrink-0" />
            Some activity may be unavailable
          </p>
          {error && <p className="mt-2">{error}</p>}
          <details className="mt-2">
            <summary className="cursor-pointer font-medium">
              Data coverage: {scannedChains} transfer-history networks loaded
            </summary>
            <ul className="mt-2 list-inside list-disc space-y-1 text-xs">
              {warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </details>
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Card className="border-purple-100 bg-white/90">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-slate-600">Transactions shown</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-3xl font-bold text-slate-950">{stats.totalTransactions}</p>
            <p className="mt-1 text-xs text-slate-500">{stats.activeChains} networks represented</p>
          </CardContent>
        </Card>
        <Card className="border-purple-100 bg-white/90">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-slate-600">
              Verified successful swaps
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-3xl font-bold text-purple-700">{stats.totalSwaps}</p>
            <p className="mt-1 text-xs text-slate-500">
              Approvals and transfers are counted separately
            </p>
          </CardContent>
        </Card>
        <Card className="border-purple-100 bg-white/90">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-slate-600">
              Network fees paid by you
            </CardTitle>
          </CardHeader>
          <CardContent>
            {stats.gasByCurrency.length ? (
              stats.gasByCurrency.map((fee) => (
                <p
                  key={fee.symbol}
                  title={
                    fee.partial
                      ? "Fee total is incomplete; only verified receipt charges are included."
                      : `${formatUnits(BigInt(fee.wei), 18)} ${fee.symbol}`
                  }
                  className="break-all text-lg font-bold text-slate-950"
                >
                  {transactions.some(
                    (tx) =>
                      tx.direction === "outbound" &&
                      tx.nativeSymbol === fee.symbol &&
                      tx.gasFeeWei !== null
                  ) ? (
                    <>
                      {fee.partial ? "≥ " : ""}
                      {formatGas(fee.wei)} {fee.symbol}
                      {fee.partial ? " (partial)" : ""}
                    </>
                  ) : (
                    <>Unavailable ({fee.symbol})</>
                  )}
                </p>
              ))
            ) : (
              <p className="text-lg font-bold text-slate-950">
                {stats.totalTransactions ? "No initiated transactions verified" : "—"}
              </p>
            )}
            <p className="mt-1 text-xs text-slate-500">
              Includes failed transactions with verified receipts
            </p>
          </CardContent>
        </Card>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-bold text-slate-900">Recent transactions</h2>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          Action
          <select
            aria-label="Filter activity by action"
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-slate-900"
            value={filter}
            onChange={(event) => setFilter(event.target.value as ActivityAction | "all")}
          >
            <option value="all">All actions</option>
            {Object.entries(ACTION_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {loading && (
        <p role="status" className="flex items-center gap-2 text-sm text-purple-700">
          <Loader2 className="size-4 animate-spin" />
          Verifying transactions and receipts…
        </p>
      )}
      {!loading && filtered.length === 0 && (
        <Card className="border-dashed border-slate-200 bg-white/70">
          <CardContent className="space-y-2 p-8 text-center">
            <ArrowLeftRight className="mx-auto size-8 text-purple-400" />
            <h3 className="font-semibold text-slate-900">
              {transactions.length
                ? "No matching actions"
                : "No activity found in the available data"}
            </h3>
            <p className="text-sm text-slate-600">
              Use Refresh activity to check again. Missing history does not imply the wallet has
              never transacted.
            </p>
          </CardContent>
        </Card>
      )}

      <div className="space-y-3">
        {filtered.map((tx) => (
          <Card key={`${tx.chainId}:${tx.hash}`} className="border-purple-100 bg-white/95">
            <CardContent className="p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-slate-900">{ACTION_LABELS[tx.action]}</span>
                  <Badge className={STATUS_STYLE[tx.status]}>{tx.status}</Badge>
                  <Badge variant="outline">{tx.chainName}</Badge>
                  {tx.direction === "inbound" && (
                    <span className="text-xs text-slate-500">
                      {tx.verificationIncomplete
                        ? "Initiator unverified"
                        : "Initiated by another wallet"}
                    </span>
                  )}
                </div>
                <a
                  aria-label={`View transaction ${tx.hash}`}
                  href={`${getChainConfig(tx.chainId).explorerUrl}/tx/${tx.hash}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex max-w-full items-center gap-1 font-mono text-xs text-purple-700 underline underline-offset-2"
                >
                  {tx.hash.slice(0, 10)}…{tx.hash.slice(-6)}
                  <ExternalLink className="size-3 shrink-0" />
                </a>
              </div>
              {tx.transfers.length > 0 && (
                <ul className="mt-3 space-y-1 text-sm text-slate-700">
                  {tx.transfers.slice(0, 4).map((transfer, index) => (
                    <li
                      key={index}
                      title={`${transfer.amount} ${transfer.symbol}`}
                      className="break-words"
                    >
                      <span
                        className={
                          transfer.from.toLowerCase() === address.toLowerCase()
                            ? "text-slate-600"
                            : "text-emerald-700"
                        }
                      >
                        {transfer.from.toLowerCase() === address.toLowerCase()
                          ? "Sent "
                          : "Received "}
                      </span>
                      <span className="font-medium">
                        {formatActivityAmount(transfer.amount, transfer.symbol)}
                      </span>
                    </li>
                  ))}
                  {tx.transfers.length > 4 && (
                    <li className="text-xs text-slate-500">
                      +{tx.transfers.length - 4} more transfers in explorer
                    </li>
                  )}
                </ul>
              )}
              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                <span className="inline-flex items-center gap-1">
                  <Clock className="size-3" />
                  {tx.timeStamp
                    ? new Date(tx.timeStamp * 1000).toLocaleString()
                    : "Timestamp unavailable"}
                </span>
                {tx.blockNumber > 0 && <span>Block {tx.blockNumber.toLocaleString()}</span>}
                {tx.direction === "outbound" && (
                  <span
                    title={
                      tx.gasFeeWei !== null
                        ? `${formatUnits(BigInt(tx.gasFeeWei), 18)} ${tx.nativeSymbol}`
                        : "Receipt not available"
                    }
                  >
                    Gas:{" "}
                    {tx.gasFeeWei !== null
                      ? `${(tx.gasFeePartial ? "≥ " : "") + formatGas(tx.gasFeeWei)} ${tx.nativeSymbol}${tx.gasFeePartial ? " (partial)" : ""}`
                      : "unavailable"}
                  </span>
                )}
                {tx.verificationIncomplete && (
                  <span className="font-medium text-amber-800">Verification incomplete</span>
                )}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
