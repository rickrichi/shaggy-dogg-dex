import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  LiquidationCalculator,
  LiquidationCaptureCard,
  pipelineStages,
} from "./LiquidationCapture";

import type { MevSummary, OpportunityRow } from "./MevBot";

const row = (lifecycle: NonNullable<OpportunityRow["lifecycle"]>): OpportunityRow => ({
  t: "2026-12-09T10:00:00Z",
  block: "1",
  user: "0x1",
  hf: 0.99,
  pair: "WETH/USDC",
  funding: "morpho",
  profitEth: 0.1,
  gasEth: 0.01,
  netEth: 0.09,
  decision: "send",
  lifecycle,
});

// Shaped like the live liquidator summary on 2026-12-09.
const summary = (over: Partial<MevSummary> = {}): MevSummary => ({
  version: 1,
  mode: "live",
  chain: "ethereum",
  startedAt: null,
  updatedAt: "2026-12-09T10:00:00Z",
  lastBlock: "1",
  lastBlockAt: "2026-12-09T10:00:00Z",
  borrowersIndexed: 50_000,
  hotAccounts: 120,
  blocksProcessed: 9_000,
  blocksSkipped: 0,
  totals: {
    opportunities: 2344,
    viable: 1258,
    simFailed: 6765,
    simulationFailureReasons: { replay: 2871, rate_limited: 657, revert: 3486, timeout: 0 },
    submissions: 166,
    competitorLiquidations: 2453,
    competitorSeenByUs: 2394,
    errors: 0,
    rateLimited: 0,
  },
  best: null,
  sumProfitEth: 0,
  recentOpportunities: [row("simulated"), row("submitted"), row("landed"), row("realized")],
  recentCompetitors: [],
  decisions: { send: 1258, "profit does not cover gas": 1083, "net under minimum": 3 },
  ...over,
});

describe("liquidation capture pipeline", () => {
  it("maps the live counts onto the resolution flow without double counting", () => {
    const stages = pipelineStages(summary());
    const count = (title: string) => stages.find((s) => s.title === title)?.count;
    expect(count("HF below 1: candidates")).toBe(2344 + 6765);
    expect(count("Simulation failed")).toBe(6765);
    expect(count("Priced, rejected on economics")).toBe(1086);
    expect(count("Net profit positive: worth sending")).toBe(1258);
    expect(count("Executed through the authorized path")).toBe(166);
    expect(count("Repayment verified and profit audited")).toBe(2);
    expect(stages.find((s) => s.title === "Simulation failed")?.detail).toBe(
      "invariants did not hold: revert 3,486 · replay 2,871 · rate limited 657"
    );
    expect(stages.find((s) => s.title === "Priced, rejected on economics")?.detail).toBe(
      "top reasons: profit does not cover gas 1,083 · net under minimum 3"
    );
  });

  it("says so in shadow mode and when there is no recent sample", () => {
    const stages = pipelineStages(summary({ mode: "shadow", recentOpportunities: [] }));
    expect(stages.find((s) => s.step === "7")?.detail).toMatch(/shadow mode/);
    expect(stages.find((s) => s.step === "8")).toMatchObject({ count: null });
  });

  it("renders the card", () => {
    render(<LiquidationCaptureCard summary={summary()} />);
    expect(screen.getByText("Liquidation capture")).toBeTruthy();
    expect(screen.getByText("9,109")).toBeTruthy();
  });
});

describe("liquidation calculator", () => {
  it("defaults to the reference fixture and the manual's cost example", () => {
    render(<LiquidationCalculator />);
    expect(screen.getByText("0.97561")).toBeTruthy();
    expect(screen.getByText("candidate")).toBeTruthy();
    expect(screen.getByText("EMERGENCY_REPAY_OR_ADD_COLLATERAL")).toBeTruthy();
    expect(screen.getByText("$15,333.33")).toBeTruthy();
    expect(screen.getByText("$23,000.00")).toBeTruthy();
    expect(screen.getAllByText("$10,500.00")).toHaveLength(2);
    expect(screen.getByText("$360.00")).toBeTruthy();
    expect(screen.getByText("approve")).toBeTruthy();
    expect(screen.getByText("passes offline risk gates; not execution authorization")).toBeTruthy();
    expect(screen.getByText("$110.00")).toBeTruthy();
  });

  it("applies the monitor gate, haircut and risk gate as inputs change", () => {
    render(<LiquidationCalculator />);
    fireEvent.change(screen.getByLabelText(/Realization haircut/), { target: { value: "2" } });
    expect(screen.getByText("$10,290.00")).toBeTruthy();
    expect(screen.getByText("$150.00")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Gas G/), { target: { value: "300" } });
    expect(screen.getByText("reject")).toBeTruthy();
    expect(screen.getByText("profit below threshold")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Repay cap/), { target: { value: "5000" } });
    expect(screen.getByText("repay exceeds configured cap")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Snapshot age/), { target: { value: "5" } });
    expect(screen.getByText("stale or future snapshot")).toBeTruthy();
    expect(screen.getByText("Not a candidate, so nothing is simulated.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Snapshot age/), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText(/^Debt amount/), { target: { value: "50000" } });
    expect(screen.getByText("1.60000")).toBeTruthy();
    expect(screen.getByText("HF >= 1")).toBeTruthy();
  });

  it("adds collateral rows to the per-asset health factor", () => {
    render(<LiquidationCalculator />);
    fireEvent.click(screen.getByText("+ collateral"));
    const amounts = screen.getAllByLabelText(/^Amount/);
    const prices = screen.getAllByLabelText(/^Price/);
    fireEvent.change(amounts[1]!, { target: { value: "2500" } });
    fireEvent.change(prices[1]!, { target: { value: "1" } });
    // (100,000 + 2,500) × 0.8 / 82,000
    expect(screen.getByText("1.00000")).toBeTruthy();
    expect(screen.getByText("HF >= 1")).toBeTruthy();
  });
});
