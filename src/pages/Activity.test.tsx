import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { summarizeActivity, type UserTransaction } from "@/lib/activity";

import Activity from "./Activity";

const OWNER = "0x1111111111111111111111111111111111111111";
const mocks = vi.hoisted(() => ({ connected: true, data: {} as Record<string, unknown> }));
vi.mock("wagmi", () => ({ useAccount: () => ({ address: OWNER, isConnected: mocks.connected }) }));
vi.mock("@/hooks/useUserActivity", () => ({ useUserActivity: () => mocks.data }));
function row(action: UserTransaction["action"], hash: string): UserTransaction {
  return {
    hash: `0x${hash.repeat(64)}`,
    chainId: 8453,
    chainName: "Base",
    blockNumber: 1,
    timeStamp: 1,
    from: OWNER,
    to: OWNER,
    direction: "outbound",
    action,
    status: "completed",
    transfers: [],
    gasFeeWei: "100",
    gasFeePartial: false,
    nativeSymbol: "ETH",
    verificationIncomplete: false,
  };
}
function ready(transactions: UserTransaction[]) {
  return {
    transactions,
    stats: summarizeActivity(transactions),
    loading: false,
    error: null,
    warnings: [],
    scannedChains: 1,
    refresh: vi.fn(),
  };
}
describe("Activity", () => {
  beforeEach(() => {
    mocks.connected = true;
    mocks.data = ready([]);
  });
  it("separates approvals from successful swaps and offers action filtering", () => {
    mocks.data = ready([row("swap", "a"), row("approval", "b")]);
    render(<Activity />);
    expect(screen.getByText("Verified successful swaps")).toBeTruthy();
    expect(screen.getByText("Swap", { selector: "span" })).toBeTruthy();
    expect(screen.getByText("Approval", { selector: "span" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Filter activity by action"), {
      target: { value: "approval" },
    });
    expect(screen.queryByText("Swap", { selector: "span" })).toBeNull();
    expect(screen.getByText("Approval", { selector: "span" })).toBeTruthy();
  });
  it("shows unavailable fees instead of a fabricated zero", () => {
    mocks.data = ready([
      {
        ...row("approval", "a"),
        gasFeeWei: null,
        gasFeePartial: true,
        verificationIncomplete: true,
        status: "unknown",
      },
    ]);
    render(<Activity />);
    expect(screen.getByText("Unavailable (ETH)")).toBeTruthy();
    expect(screen.getByText("Gas: unavailable")).toBeTruthy();
    expect(screen.getByText("unknown")).toBeTruthy();
  });
  it("does not call the available-data window a complete transaction history", () => {
    render(<Activity />);
    expect(
      screen.getByText(/Approvals and failed transactions made elsewhere may be missing/)
    ).toBeTruthy();
    expect(screen.getByText("No activity found in the available data")).toBeTruthy();
  });
});
