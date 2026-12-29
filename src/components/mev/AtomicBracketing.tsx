import { useQuery } from "@tanstack/react-query";
import { formatEther } from "viem";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export const BRACKETING_SUMMARY_PATH = "/api/mev/authority/atomic-bracketing/summary";
interface SettlementSummary {
  mode: string;
  privateSubmissionOnly?: boolean;
  operator?: string;
  contract?: string | null;
  relays?: string[];
  risk?: {
    halted: boolean;
    reason: string | null;
    realizedLossWei: string;
    dailyLossLimitWei: string;
    maxLossPerSaleWei: string;
    salesLanded: number;
  } | null;
  lastExecution?: {
    status?: string;
    txHash?: string;
    includedBlock?: string;
    wethReceived?: string;
  } | null;
}

interface Summary {
  lastBlock: string | null;
  lastBlockAt: string | null;
  bracketing: {
    mode: string;
    submissionEnabled: boolean;
    pendingAt: string | null;
    lastError: string | null;
    evaluated: number;
    feasible: number;
    recent: Array<{ tx: string; t: string; feasible: boolean; entryWei: string; netWei: string }>;
  };
  settlement?: SettlementSummary;
}
const eth = (wei: string) => {
  try {
    return Number(formatEther(BigInt(wei))).toFixed(6);
  } catch {
    return "—";
  }
};

export function AtomicBracketingCard({ now }: { now: number }) {
  const query = useQuery({
    queryKey: ["mev-atomic-bracketing"],
    queryFn: async (): Promise<Summary> => {
      const response = await fetch(BRACKETING_SUMMARY_PATH, {
        signal: AbortSignal.timeout(10_000),
        cache: "no-store",
      });
      if (response.status === 404)
        throw new Error("The atomic-bracketing plug-in is not enabled on the bot host.");
      if (!response.ok)
        throw new Error(`Bracketing summary unavailable (HTTP ${response.status}).`);
      const body = (await response.json()) as Summary;
      if (
        !body.bracketing ||
        body.bracketing.mode !== "shadow" ||
        body.bracketing.submissionEnabled !== false ||
        !Array.isArray(body.bracketing.recent)
      )
        throw new Error("Unexpected bracketing summary.");
      return body;
    },
    refetchInterval: 15_000,
    retry: false,
  });
  const summary = query.data,
    b = summary?.bracketing,
    settlement = summary?.settlement;
  const fresh = (at: string | null | undefined) =>
    !!at && Number.isFinite(Date.parse(at)) && now - Date.parse(at) < 120_000;
  const stale = !!summary && (!fresh(summary.lastBlockAt) || !fresh(b?.pendingAt));
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          Atomic order-flow bracketing <Badge variant="secondary">Shadow · Ethereum</Badge>
          {settlement?.mode === "live" && (
            <Badge variant={settlement.risk?.halted ? "destructive" : "default"}>
              Settlement Canary · {settlement.risk?.halted ? "Halted" : "Live Private Relay"}
            </Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          Models entry, pending swap and exit on standard Uniswap V2 WETH pairs. Estimates include
          gas and builder tip. No transactions are signed or submitted.
        </p>
        {query.isPending && <p>Waiting for the bot host…</p>}
        {query.error && <p role="status">{query.error.message}</p>}
        {stale && (
          <p role="status" className="text-amber-500">
            Pending feed or block data is stale.
          </p>
        )}
        {b?.lastError && (
          <p role="status" className="text-amber-500">
            {b.lastError}
          </p>
        )}
        {b && (
          <>
            <p>
              Block {summary.lastBlock ?? "—"} · {b.evaluated} modeled · {b.feasible} feasible
              estimates
            </p>
            <p className="text-muted-foreground">
              Model only: heuristic sizing, confirmed reserves and one pending swap. Other pending
              trades, token transfer behavior and bundle inclusion require execution simulation.
            </p>
            {b.recent.length === 0 ? (
              <p>No supported pending swaps modeled yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr>
                      <th className="py-2">Pending transaction</th>
                      <th>Entry WETH</th>
                      <th>Estimated net WETH</th>
                      <th>Model</th>
                    </tr>
                  </thead>
                  <tbody>
                    {b.recent.map((row) => (
                      <tr key={`${row.tx}-${row.t}`} className="border-t">
                        <td className="py-2 font-mono">
                          {row.tx.slice(0, 10)}…{row.tx.slice(-6)}
                        </td>
                        <td>{eth(row.entryWei)}</td>
                        <td>{eth(row.netWei)}</td>
                        <td>{row.feasible ? "Feasible" : "Below floor"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {settlement?.mode === "live" && (
              <div className="space-y-1 rounded-md border p-3 text-xs">
                <p className="font-medium">
                  OperatorSwapSettlement Canary ({settlement.contract?.slice(0, 10)}…
                  {settlement.contract?.slice(-6)})
                </p>
                <p className="text-muted-foreground">
                  Operator {settlement.operator?.slice(0, 8)}…{settlement.operator?.slice(-4)} ·
                  Relays: {(settlement.relays ?? []).join(", ")}
                </p>
                {settlement.risk && (
                  <p>
                    Sales landed: {settlement.risk.salesLanded} · Daily loss:{" "}
                    {eth(settlement.risk.realizedLossWei)} /{" "}
                    {eth(settlement.risk.dailyLossLimitWei)} ETH · Per-sale cap:{" "}
                    {eth(settlement.risk.maxLossPerSaleWei)} ETH
                  </p>
                )}
                {settlement.lastExecution?.txHash && (
                  <p className="font-mono text-muted-foreground">
                    Latest ({settlement.lastExecution.status ?? "submitted"}):{" "}
                    {settlement.lastExecution.txHash.slice(0, 12)}…
                    {settlement.lastExecution.txHash.slice(-6)}
                    {settlement.lastExecution.includedBlock
                      ? ` @ block ${settlement.lastExecution.includedBlock}`
                      : ""}
                  </p>
                )}
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
