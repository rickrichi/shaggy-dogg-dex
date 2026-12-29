import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

import type { ProfitabilityReport, SizeComparison } from "@/lib/amm/profitability-forensics";

const usd = (value: number | null) =>
  value === null
    ? "Unknown"
    : new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
        minimumFractionDigits: 2,
        maximumFractionDigits: 4,
      }).format(value);
export function ProfitabilityForensicsPanel({
  reports,
  onCompareSizes,
}: {
  reports: readonly ProfitabilityReport[];
  onCompareSizes: (report: ProfitabilityReport) => Promise<SizeComparison[]>;
}) {
  const report = reports[0];
  const [comparison, setComparison] = useState<{
    report: ProfitabilityReport;
    rows: SizeComparison[];
  } | null>(null);
  const [comparing, setComparing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const download = () => {
    const blob = new Blob(
      [
        JSON.stringify(
          { version: 1, exportedAt: new Date().toISOString(), reports, sizeComparison: comparison },
          null,
          2
        ),
      ],
      { type: "application/json" }
    );
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `base-profitability-forensics-${Date.now()}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  };
  return (
    <Card className="border-slate-200 bg-white shadow-sm" data-testid="profitability-forensics">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle>Profitability Forensics</CardTitle>
            <CardDescription>
              Quoted estimates, execution simulations and realized profit are separate observations.
            </CardDescription>
          </div>
          <Button variant="outline" onClick={download} disabled={!report}>
            Export diagnostics JSON
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4 text-sm text-slate-700">
        {!report ? (
          <p>
            Waiting for a fresh block, USD oracle values and a complete route quote. Diagnostics
            include held routes.
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong>
                {report.route} · {report.inputWeth} WETH
              </strong>
              <span className="font-mono text-xs">Quote block #{report.block.number}</span>
            </div>
            <p>
              {report.coverage.candidatesScreened} candidates screened;{" "}
              {report.coverage.fullyQuotedCandidates.length} shortlisted;{" "}
              {report.coverage.feeTierPathsAttempted} fee-tier paths attempted (
              {report.coverage.usablePaths} usable). The terminal shows the winning route. Search
              covers one direction at the configured size.
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b">
                    <th className="py-2">Leg</th>
                    <th>Input → output</th>
                    <th>Pool fee tier</th>
                    <th>Pool</th>
                  </tr>
                </thead>
                <tbody>
                  {report.legs.map((leg, i) => (
                    <tr key={i} className="border-b">
                      <td className="py-2">{i + 1}</td>
                      <td className="font-mono">
                        {leg.amountIn} → {leg.amountOut}
                      </td>
                      <td>{leg.feeTier / 10_000}%</td>
                      <td>
                        {leg.pool ? (
                          <a
                            className="text-blue-700 underline"
                            href={`https://basescan.org/address/${leg.pool}`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {leg.pool.slice(0, 8)}…{leg.pool.slice(-4)}
                          </a>
                        ) : (
                          "Unavailable"
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
              <div>
                <dt>Swap delta after pool fees and price impact</dt>
                <dd className="font-mono font-semibold">
                  {usd(report.grossProfitAfterPoolFeesUsd)}
                </dd>
              </div>
              <div>
                <dt>Buffered L2 gas estimate</dt>
                <dd className="font-mono">{usd(report.gas.l2ScreeningUsd)}</dd>
              </div>
              <div>
                <dt>Estimated net after known costs</dt>
                <dd className="font-mono font-semibold">
                  {usd(report.estimatedNetAfterKnownCostsUsd)}
                </dd>
              </div>
              <div>
                <dt>Estimated net after all network fees</dt>
                <dd>
                  {report.gas.complete
                    ? usd(report.estimatedNetAfterAllCostsUsd)
                    : "Unknown · L1 data and operator fees await full call estimation"}
                </dd>
              </div>
              <div>
                <dt>Full transaction network fee estimate</dt>
                <dd>{usd(report.gas.fullCallTotalUsd)}</dd>
              </div>
              <div>
                <dt>Independent accounting check</dt>
                <dd>
                  {report.accountingConsistent === null
                    ? "Engine estimate unavailable"
                    : report.accountingConsistent
                      ? `Matches engine (difference ${usd(report.accountingDifferenceUsd)})`
                      : "Mismatch — dispatch held"}
                </dd>
              </div>
              <div>
                <dt>Simulated net after estimated fees</dt>
                <dd>
                  {usd(report.executionSimulation.simulatedNetAfterEstimatedFeesUsd)} · not realized
                </dd>
              </div>
              <div>
                <dt>Execution simulation / realized profit</dt>
                <dd>
                  {report.executionSimulation.status === "NOT_RUN"
                    ? "Not run"
                    : report.executionSimulation.status === "PASSED"
                      ? "Passed"
                      : "Reverted"}{" "}
                  / Not measured
                </dd>
              </div>
            </dl>
            <p className="rounded border border-slate-200 bg-slate-50 p-3 text-xs">
              USD valuation: Aave oracle at this block, ETH {usd(report.valuation.ethUsd)}, USDC{" "}
              {usd(report.valuation.usdcUsd)}. Pool fees and price impact are included in swap
              output; no extra pool fee is subtracted. Slippage is an output tolerance. Separate
              pool-fee and price-impact USD costs are unknown.
            </p>
            <p className="text-xs">{report.decisionReason}</p>
            <Button
              variant="outline"
              disabled={comparing}
              onClick={async () => {
                setComparing(true);
                setError(null);
                try {
                  setComparison({ report, rows: await onCompareSizes(report) });
                } catch {
                  setError(
                    "Size comparison unavailable at the recorded block. No transaction was requested."
                  );
                } finally {
                  setComparing(false);
                }
              }}
            >
              {comparing ? "Comparing quotes…" : "Compare smaller sizes (read only)"}
            </Button>
            {error && (
              <p role="status" className="text-amber-800">
                {error}
              </p>
            )}
          </>
        )}
        {comparison && (
          <div className="space-y-2">
            <p className="text-xs">
              Same path and block #{comparison.report.block.number}; only smaller sizes up to{" "}
              {comparison.report.inputWeth} WETH. L1/operator fees are unknown, so these estimates
              do not establish an executable optimum. Trading size is unchanged.
            </p>
            <table className="w-full text-left text-xs">
              <thead>
                <tr>
                  <th>Input WETH</th>
                  <th>Output WETH</th>
                  <th>Net after known costs</th>
                </tr>
              </thead>
              <tbody>
                {comparison.rows.map((row) => (
                  <tr key={row.inputWeth}>
                    <td>{row.inputWeth}</td>
                    <td>{row.outputWeth ?? "No usable quote"}</td>
                    <td>{usd(row.estimatedNetAfterKnownCostsUsd)}</td>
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
