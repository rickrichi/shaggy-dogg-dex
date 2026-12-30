import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { BotTelemetryCard } from "./BotTelemetryCard";

import type { BotTelemetryOverview } from "@/lib/adminSchemas";

const state = vi.hoisted(() => ({
  data: undefined as BotTelemetryOverview | undefined,
  isLoading: false,
  isError: false,
  error: null as Error | null,
  saveMutate: vi.fn(),
  ackMutate: vi.fn(),
}));

vi.mock("@/hooks/useAdminData", () => ({
  useBotTelemetry: () => ({
    overview: {
      data: state.data,
      isLoading: state.isLoading,
      isError: state.isError,
      error: state.error,
    },
    saveRiskConfig: { mutate: state.saveMutate, isPending: false, isError: false, error: null },
    ackAlert: { mutate: state.ackMutate, isPending: false },
  }),
}));

const sample: BotTelemetryOverview = {
  bots: [
    {
      bot_id: "base-arb-01",
      bot_type: "arbitrage",
      status: "running",
      last_signal_at: "2026-12-30T00:00:00.000Z",
      last_heartbeat_at: "2026-12-30T00:00:00.000Z",
      signals_generated_today: 12,
      errors_today: 0,
      healthy: true,
    },
  ],
  signals: [],
  aggregates: [
    {
      symbol: "WETH/USDC",
      action: "buy",
      confidence: 0.85,
      strategy: "weighted",
      signal_count: 2,
      bots_contributing: 1,
      window_seconds: 300,
    },
  ],
  alerts: [
    {
      id: "alert-1",
      timestamp: "2026-12-30T00:00:00.000Z",
      severity: "warning",
      alert_type: "slippage_guard",
      message: "Spread narrowed below threshold",
      bot_id: "base-arb-01",
      symbol: "WETH/USDC",
      acknowledged: false,
      acknowledged_at: null,
    },
  ],
  risk_config: {
    trading_mode: "paper",
    signal_aggregation_strategy: "weighted",
    min_signal_confidence: 0.7,
    max_position_size_pct: 0.3,
    max_daily_loss_pct: 0.1,
    max_total_exposure_pct: 0.8,
    weight_arbitrage: 0.3,
    weight_stock_ml: 0.3,
    weight_stock_rl: 0.4,
    weight_custom: 0.25,
    updated_at: "2026-12-30T00:00:00.000Z",
  },
};

beforeEach(() => {
  state.data = sample;
  state.isLoading = false;
  state.isError = false;
  state.error = null;
  state.saveMutate.mockReset();
  state.ackMutate.mockReset();
});

describe("BotTelemetryCard", () => {
  it("renders bot health, aggregated signals, alerts, and lets admins ack alerts and save risk limits", () => {
    render(<BotTelemetryCard signedIn />);
    expect(screen.getByText("base-arb-01")).toBeVisible();
    expect(screen.getByText("Healthy")).toBeVisible();
    expect(screen.getByText("BUY")).toBeVisible();
    expect(screen.getByText("Spread narrowed below threshold")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Acknowledge" }));
    expect(state.ackMutate).toHaveBeenCalledExactlyOnceWith("alert-1");

    fireEvent.change(screen.getByLabelText("Strategy"), { target: { value: "voting" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Risk Limits" }));
    expect(state.saveMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        trading_mode: "paper",
        signal_aggregation_strategy: "voting",
      })
    );
  });
});
