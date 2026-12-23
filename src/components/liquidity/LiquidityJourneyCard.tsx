import { Link } from "react-router-dom";

import { CheckCircle2, Download, ExternalLink, Loader2 } from "lucide-react";
import { formatUnits } from "viem";

import { Button } from "@/components/ui/button";
import { WETH_BASE } from "@/lib/amm/uniswap-v3";
import {
  buildLiquidityReceiptExport,
  hasUnresolvedTransactions,
  journeyFees,
  type LiquidityJourney,
  type SupplyStep,
  supplyStepLabels,
} from "@/lib/liquidity-journey";
import { formatTokenAmount } from "@/lib/token-amount";

const STATUS = {
  ready: "Not started",
  signature: "Confirm in wallet",
  submitted: "Awaiting confirmation",
  confirmed: "Confirmed",
  skipped: "Already satisfied",
  failed: "Needs review",
  cancelled: "Cancelled",
  ambiguous: "Check wallet activity",
};

export function LiquidityJourneyCard({
  journey,
  verified,
  rechecking,
  storageError,
  onCheck,
  onNew,
  onResolve,
}: {
  journey: LiquidityJourney;
  verified: boolean;
  rechecking: boolean;
  storageError: boolean;
  onCheck: () => void;
  onNew: () => void;
  onResolve: (step: SupplyStep) => void;
}) {
  const fee = journeyFees(journey);

  const mint = journey.mint;
  const hasFee = journey.attempts.some(
    (a) => a.status !== "submitted" && a.status !== "replaced" && a.feeWei !== undefined
  );

  const names = supplyStepLabels(journey.tokenSymbol);

  const mintConfirmed = journey.steps.find((s) => s.id === "mint")?.status === "confirmed";

  const exactFee = formatUnits(fee.total, 18);

  const download = () => {
    const { filename, markdown } = buildLiquidityReceiptExport(journey, verified);

    const url = URL.createObjectURL(new Blob([markdown], { type: "text/markdown;charset=utf-8" }));

    const anchor = document.createElement("a");
    anchor.href = url;

    anchor.download = filename;

    anchor.style.display = "none";
    document.body.appendChild(anchor);
    anchor.click();
    window.setTimeout(() => {
      anchor.remove();
      URL.revokeObjectURL(url);
    }, 30_000);
  };

  return (
    <section
      aria-label="Liquidity transaction journey"
      className="space-y-4 rounded-xl border border-indigo-200 bg-white p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-bold uppercase tracking-wide text-indigo-700">
            Your transaction journey
          </p>

          <h3 className="mt-1 font-bold text-slate-950">
            {journey.tokenSymbol} / WETH <span className="font-normal text-slate-600">on Base</span>
          </h3>
        </div>

        <Button size="sm" variant="outline" onClick={onCheck} disabled={rechecking}>
          {rechecking && <Loader2 className="mr-1 size-3 animate-spin" />}Recheck receipts
        </Button>
      </div>

      {storageError && (
        <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
          Browser storage is unavailable. Keep this page open and download your receipt; recovery
          after closing is unavailable.
        </p>
      )}

      <ol className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {journey.steps.map((step, i) => (
          <li
            key={step.id}
            className={`min-w-0 rounded-lg border p-3 ${step.status === "confirmed" || step.status === "skipped" ? "border-emerald-200 bg-emerald-50/60" : "border-slate-200 bg-slate-50"}`}
          >
            <p className="text-xs font-bold text-slate-900">
              {i + 1}. {names[step.id]}
            </p>

            <p className="mt-1 text-xs text-slate-700">{STATUS[step.status]}</p>

            {step.hash && (
              <a
                href={`https://basescan.org/tx/${step.hash}`}
                target="_blank"
                rel="noreferrer"
                className="mt-2 inline-flex items-center text-xs font-semibold text-indigo-700 underline"
              >
                Transaction
                <ExternalLink className="ml-1 size-3" />
              </a>
            )}

            {step.error && <p className="mt-2 break-words text-xs text-red-800">{step.error}</p>}

            {step.status === "ambiguous" && (
              <div className="mt-2 space-y-2">
                <a
                  className="block text-xs font-semibold text-indigo-700 underline"
                  href={`https://basescan.org/address/${journey.owner}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  Check wallet on explorer
                </a>

                <Button
                  size="sm"
                  variant="outline"
                  className="h-auto whitespace-normal text-left text-xs"
                  onClick={() => onResolve(step.id)}
                >
                  I checked: no transaction was sent
                </Button>
              </div>
            )}
          </li>
        ))}
      </ol>

      <div aria-live="polite">
        {mint && (
          <div className="space-y-3 rounded-xl border border-emerald-300 bg-emerald-50 p-4">
            <h3 className="flex items-start gap-2 text-lg font-bold text-emerald-950">
              <CheckCircle2 className="mt-0.5 size-5 shrink-0" />
              Liquidity added successfully — position #{mint.tokenId}
            </h3>

            <p className="text-xs text-emerald-900">
              {verified
                ? "Mint and recorded transaction receipts verified on Base."
                : rechecking
                  ? "Rechecking your saved on-chain receipt…"
                  : "Saved receipt. Live verification is currently incomplete; use Recheck receipts or the explorer."}
            </p>

            <dl className="grid gap-3 sm:grid-cols-3">
              {[
                {
                  symbol: journey.tokenSymbol,
                  raw:
                    mint.token0.toLowerCase() === WETH_BASE.toLowerCase()
                      ? mint.amount1
                      : mint.amount0,
                  decimals: journey.tokenDecimals,
                },

                {
                  symbol: "WETH",
                  raw:
                    mint.token0.toLowerCase() === WETH_BASE.toLowerCase()
                      ? mint.amount0
                      : mint.amount1,
                  decimals: 18,
                },
              ].map((a) => (
                <div key={a.symbol}>
                  <dt className="text-xs text-emerald-900">Actual {a.symbol} deposited</dt>
                  <dd
                    tabIndex={0}
                    title={formatUnits(BigInt(a.raw), a.decimals)}
                    className="mt-1 break-all font-mono text-sm font-bold text-emerald-950"
                  >
                    {formatTokenAmount(BigInt(a.raw), a.decimals)}
                  </dd>
                </div>
              ))}

              <div>
                <dt className="text-xs text-emerald-900">
                  {fee.complete ? "Total recorded gas" : "Known gas (partial)"}
                </dt>
                <dd
                  tabIndex={0}
                  title={hasFee ? `${exactFee} ETH` : "Unavailable"}
                  className="mt-1 break-all font-mono text-sm font-bold text-emerald-950"
                >
                  {hasFee ? `${formatTokenAmount(fee.total, 18)} ETH` : "Unavailable"}
                </dd>
              </div>
            </dl>

            <div className="flex flex-wrap gap-2">
              <Button asChild size="sm" className="bg-emerald-800 text-white hover:bg-emerald-900">
                <Link to={`/liquidity?version=positions&position=${mint.tokenId}`}>
                  View position
                </Link>
              </Button>

              <Button size="sm" variant="outline" onClick={download}>
                <Download className="mr-1 size-3" />
                Download receipt
              </Button>

              <Button size="sm" variant="ghost" onClick={onNew} disabled={rechecking || !verified}>
                Start another deposit
              </Button>
            </div>
          </div>
        )}

        {!mint && mintConfirmed && (
          <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
            The mint transaction succeeded, but position details could not be verified. Check the
            transaction before making another deposit.
          </p>
        )}

        {!mint && !mintConfirmed && !hasUnresolvedTransactions(journey) && (
          <Button
            size="sm"
            variant="outline"
            className="mb-3"
            disabled={rechecking}
            onClick={onNew}
          >
            Edit deposit
          </Button>
        )}

        {!mint && !mintConfirmed && (
          <p className="text-xs text-slate-600">
            Progress is saved in this browser. Reopening checks receipts only; resuming requires
            your confirmation.{" "}
            {fee.total > 0n && (
              <span title={`${exactFee} ETH`}>
                Recorded gas so far: {formatTokenAmount(fee.total, 18)} ETH
                {fee.complete ? "" : " (partial)"}.
              </span>
            )}
          </p>
        )}
      </div>
    </section>
  );
}
