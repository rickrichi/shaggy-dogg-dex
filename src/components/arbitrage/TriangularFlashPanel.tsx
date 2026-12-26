import { AlertTriangle, Loader2, Lock, TrendingUp, Zap } from "lucide-react";
import { formatEther } from "viem";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

import type { ReactNode } from "react";
import type { FlashPreview } from "@/lib/amm/flash-preview";
import type { FlashSearchRow } from "@/lib/amm/flash-search";
import type { LoanPool } from "@/lib/amm/loan-pool";

export type TriangularFlashQuote = FlashPreview & {
  block: bigint;
  /** Who lends the WETH; Morpho charges no fee. */
  lender: LoanPool["lender"];
  ethUsd: number | null;
};

interface TriangularFlashPanelProps {
  /** The funding choice, shown first so it sits in the same place in both modes. */
  fundingChoice: ReactNode;
  maximum: number;
  onMaximumChange: (value: number) => void;
  minProfit: number;
  onMinProfitChange: (value: number) => void;
  quote: TriangularFlashQuote | undefined;
  isLoading: boolean;
  isError: boolean;
  isFetching: boolean;
  onRefresh: () => void;
  labelRoute: (row: Pick<FlashSearchRow, "tokens">) => string;
  /** Why the wallet cannot send right now, or null when it can. */
  walletProblem: string | null;
  isExecuting: boolean;
  onExecute: () => void;
}

const amount = (wei: bigint) => Number(formatEther(wei)).toFixed(6);
const signedUsd = (value: number) => `${value < 0 ? "-" : "+"}$${Math.abs(value).toFixed(2)}`;

/** The Triangular tab when a flash loan pays for the trade instead of the wallet. */
export function TriangularFlashPanel({
  fundingChoice,
  maximum,
  onMaximumChange,
  minProfit,
  onMinProfitChange,
  quote,
  isLoading,
  isError,
  isFetching,
  onRefresh,
  labelRoute,
  walletProblem,
  isExecuting,
  onExecute,
}: TriangularFlashPanelProps) {
  // A failed refresh keeps the last result in the cache; it must not look current.
  const route = !isError && quote?.kind === "route" ? quote : null;
  const usd = (wei: bigint) => (quote?.ethUsd ? Number(formatEther(wei)) * quote.ethUsd : null);
  const edgeUsd = route ? usd(route.edge) : null;
  const lender = quote?.lender ?? "Aave";
  const targetValid = Number.isFinite(minProfit) && minProfit >= 0;
  const verdict = !targetValid
    ? "Enter a minimum net profit of zero or more."
    : isError
      ? "A fresh quote is unavailable. Nothing can be sent."
      : !quote
        ? isLoading
          ? "Searching every route..."
          : "Enter a maximum to borrow."
        : quote.kind === "held"
          ? quote.reason
          : route && route.edge <= 0n
            ? `The best route pays back less than ${lender} is owed, so execution is held. A bigger loan would not change that.`
            : edgeUsd === null
              ? "The ETH price is unavailable, so the profit target cannot be checked."
              : edgeUsd < minProfit
                ? `The best route clears ${signedUsd(edgeUsd)} before gas, below your $${minProfit.toFixed(2)} target.`
                : null;
  // A faded "Execute" reads as broken, so the held button says what it is waiting for.
  const heldLabel = !targetValid
    ? "Enter a Minimum Profit"
    : isError
      ? "Live Quote Unavailable"
      : !quote
        ? isLoading
          ? "Searching for a Route..."
          : "Enter a Maximum Borrow"
        : !route || route.edge <= 0n
          ? "No Profitable Route Right Now"
          : edgeUsd === null
            ? "ETH Price Unavailable"
            : edgeUsd < minProfit
              ? `Waiting for a $${minProfit.toFixed(2)} Profit`
              : walletProblem
                ? "Wallet Not Ready"
                : null;

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      <div className="lg:col-span-7">
        <Card className="border-purple-100 shadow-sm">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-xl text-gray-900">
              <TrendingUp className="size-5 text-purple-600" />
              Triangular Cycle: {route ? labelRoute(route.cycle) : "searching Base"}
            </CardTitle>
            <CardDescription>
              {lender} lends the WETH, the cycle runs on Uniswap V3, Aero and Aerodrome, and the
              loan is repaid in the same transaction. If it cannot repay and clear your profit
              target, the whole trade is undone. Your wallet pays only gas.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {fundingChoice}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="triTabMaxBorrow">Maximum Borrow (WETH)</Label>
                <Input
                  id="triTabMaxBorrow"
                  type="number"
                  min={0}
                  step="1"
                  value={Number.isFinite(maximum) ? maximum : ""}
                  disabled={isExecuting}
                  onChange={(e) => onMaximumChange(parseFloat(e.target.value))}
                />
                <p className="text-[11px] text-slate-500">
                  A ceiling, not the trade size: the search picks the most profitable loan up to it.
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="triTabProfitTarget">Minimum Net Profit (USD)</Label>
                <Input
                  id="triTabProfitTarget"
                  type="number"
                  min={0}
                  step="0.01"
                  value={Number.isFinite(minProfit) ? minProfit : ""}
                  disabled={isExecuting}
                  onChange={(e) =>
                    onMinProfitChange(e.target.value === "" ? NaN : Number(e.target.value))
                  }
                />
                <p className="text-[11px] text-slate-500">
                  Required after pool fees, the loan&apos;s fee and gas, and enforced by the
                  contract.
                </p>
              </div>
            </div>
            <p className="text-xs text-slate-500" role="status">
              {isError
                ? "Fresh live quote unavailable. No executable estimate is shown."
                : quote
                  ? `Live quote at Base block #${quote.block}; refreshes every 20 seconds. Pool fees and price impact are included.`
                  : isLoading
                    ? "Loading a live quote..."
                    : "No quote yet."}
            </p>
            <Button variant="outline" disabled={isExecuting || isFetching} onClick={onRefresh}>
              {isFetching ? "Refreshing..." : "Refresh live quote"}
            </Button>
            <Alert className="border-rose-200 bg-rose-50 text-rose-900">
              <AlertTriangle className="size-4 text-rose-600" />
              <AlertTitle className="text-xs font-bold uppercase tracking-wider">
                Profit-Checked Flash Loan
              </AlertTitle>
              <AlertDescription className="text-xs">
                The route is priced again and tested before your wallet is asked to sign. A
                transaction that fails on-chain can still cost its gas.
              </AlertDescription>
            </Alert>
          </CardContent>
        </Card>
      </div>

      <div className="lg:col-span-5">
        <Card className="flex h-full flex-col justify-between border-purple-100 bg-gradient-to-br from-white to-purple-50/40 shadow-sm">
          <CardHeader>
            <CardTitle className="text-lg text-gray-900">Yield Breakdown & Execution</CardTitle>
            <CardDescription>
              Live output after pool fees and price impact; gas is checked before signing
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {route && (
              <dl className="space-y-2 rounded-xl border border-purple-100 bg-white p-4 text-xs text-gray-500">
                <div className="flex justify-between">
                  <dt>Borrowed from {lender}:</dt>
                  <dd className="font-mono font-bold text-gray-900">
                    {amount(route.principal)} WETH
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Cycle returns:</dt>
                  <dd className="font-mono text-purple-700">
                    {amount(route.cycle.amountOut)} WETH
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>
                    {lender} fee ({(route.premiumBps / 100).toFixed(2)}%):
                  </dt>
                  <dd className="font-mono text-slate-700">-{amount(route.premium)} WETH</dd>
                </div>
                <div className="flex items-center justify-between border-t pt-2 text-sm">
                  <dt className="font-bold text-gray-900">Left before gas:</dt>
                  <dd
                    className={`font-mono text-lg font-black ${route.edge > 0n ? "text-emerald-600" : "text-rose-600"}`}
                  >
                    {edgeUsd === null
                      ? `${route.edge > 0n ? "+" : ""}${amount(route.edge)} WETH`
                      : signedUsd(edgeUsd)}
                  </dd>
                </div>
              </dl>
            )}
            <p className="text-xs text-slate-600">
              {verdict ?? walletProblem ?? "Ready. Gas is checked before your wallet is asked."}
            </p>
            {!isError && quote?.search && (
              <div className="space-y-2 rounded-lg border border-purple-100 bg-white p-3 text-xs">
                <p className="font-semibold">Live route search</p>
                <p>
                  {quote.search.routesScreened} routes screened · {quote.search.fullPathsVerified}{" "}
                  complete paths verified.
                </p>
                {quote.search.rpcUnavailable > 0 && (
                  <p className="text-amber-700">
                    RPC errors left {quote.search.rpcUnavailable} quotes unavailable; search
                    coverage is incomplete.
                  </p>
                )}
                <div className="overflow-x-auto">
                  <table className="w-full text-left">
                    <thead>
                      <tr>
                        <th>Cycle</th>
                        <th>Loan WETH</th>
                        <th>{lender === "Morpho" ? "After loan" : "After Aave fee"}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {quote.search.rows.slice(0, 5).map((row, i) => {
                        const value = usd(row.edge);
                        return (
                          <tr key={i}>
                            <td>{labelRoute(row)}</td>
                            <td>{Number(formatEther(row.principal)).toFixed(4)}</td>
                            <td>
                              {value === null ? `${amount(row.edge)} WETH` : signedUsd(value)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            <Button
              onClick={onExecute}
              disabled={isExecuting || heldLabel !== null}
              className="h-auto min-h-11 w-full whitespace-normal bg-gradient-to-r from-purple-600 to-rose-600 py-2.5 text-center font-bold text-white shadow-md hover:from-purple-700 hover:to-rose-700"
              size="lg"
            >
              {isExecuting ? (
                <>
                  <Loader2 className="mr-2 size-4 animate-spin" />
                  Checking route and fees...
                </>
              ) : heldLabel ? (
                <>
                  <Lock className="mr-2 size-4" />
                  {heldLabel}
                </>
              ) : (
                <>
                  <Zap className="mr-2 size-4" />
                  Execute Flash-Funded Triangle
                </>
              )}
            </Button>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
