import { MemoryRouter, Route, Routes } from "react-router-dom";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type AgentPlan } from "@/lib/agents-api";

import AgentReview from "./AgentReview";

const mocks = vi.hoisted(() => ({ request: vi.fn(), send: vi.fn(), sign: vi.fn(), wait: vi.fn() }));
vi.mock("@/lib/agents-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agents-api")>()),
  agentRequest: mocks.request,
}));
vi.mock("@/components/WalletConnect", () => ({
  WalletConnect: () => <span>Wallet connected</span>,
}));
vi.mock("wagmi", () => ({
  useAccount: () => ({ address: "0x1111111111111111111111111111111111111111", chainId: 8453 }),
  useSwitchChain: () => ({ switchChainAsync: vi.fn() }),
  useSignMessage: () => ({ signMessageAsync: mocks.sign }),
  useSendTransaction: () => ({ sendTransactionAsync: mocks.send }),
  usePublicClient: () => ({ waitForTransactionReceipt: mocks.wait }),
}));
const wallet = "0x1111111111111111111111111111111111111111";
const hash = `0x${"a".repeat(64)}`;
const plan: AgentPlan = {
  id: "a-unique-plan-id-1234",
  wallet,
  chainId: 8453,
  expiresAt: "2030-01-01T00:00:00Z",
  status: "prepared",
  summary: {
    sellToken: { address: "native", symbol: "ETH", decimals: 18 },
    buyToken: { address: wallet, symbol: "TEST", decimals: 18 },
    sellAmount: "100",
    quotedAmountOut: "200",
    minimumAmountOut: "190",
    venue: "Uniswap V3",
    slippageBps: 50,
  },
  calls: [{ to: wallet, data: "0x12", value: "100", kind: "swap" }],
  simulation: { ok: true },
  transactionHashes: [],
};
function show() {
  return render(
    <MemoryRouter initialEntries={[`/agents/review/${plan.id}`]}>
      <Routes>
        <Route path="/agents/review/:planId" element={<AgentReview />} />
      </Routes>
    </MemoryRouter>
  );
}
beforeEach(() => {
  mocks.send.mockResolvedValue(hash);
  mocks.sign.mockResolvedValue("0x1234");
  mocks.wait.mockResolvedValue({ status: "success" });
});
afterEach(cleanup);

describe("transaction review", () => {
  it("restores a pending receipt after reload and does not submit another transaction", async () => {
    sessionStorage.setItem(`lumsian.pending.${plan.id}.${wallet}`, hash);
    mocks.request.mockImplementation(async (path: string) => {
      if (path.endsWith("/challenge")) return { message: "Review only", nonce: "nonce" };
      if (path.endsWith("/receipt"))
        return { ...plan, status: "submitted", transactionHashes: [hash] };
      return plan;
    });
    show();
    await screen.findByText("Transactions in this plan");
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Verify submitted receipt" }));
    await screen.findByText("Receipts verified");
    expect(mocks.send).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(`lumsian.pending.${plan.id}.${wallet}`)).toBeNull();
  });
  it("does not broadcast when validation simulation fails", async () => {
    mocks.request.mockImplementation(async (path: string) =>
      path.endsWith("/challenge")
        ? { message: "Review only", nonce: "nonce" }
        : path.endsWith("/validate")
          ? { ...plan, simulation: { ok: false, reason: "Swap would revert" } }
          : plan
    );
    show();
    await screen.findByText("Transactions in this plan");
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Validate and sign swap" }));
    await screen.findByText("Swap would revert");
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it("allows an expired plan to record a previously submitted receipt without executing", async () => {
    sessionStorage.setItem(`lumsian.pending.${plan.id}.${wallet}`, hash);
    mocks.request.mockImplementation(async (path: string) => {
      if (path.endsWith("/challenge")) return { message: "Record receipt only", nonce: "nonce" };
      if (path.endsWith("/receipt"))
        return { ...plan, status: "submitted", transactionHashes: [hash] };
      return { ...plan, expiresAt: "2000-01-01T00:00:00Z" };
    });
    show();
    await screen.findByText("Transactions in this plan");
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Verify submitted receipt" }));
    await screen.findByText("Receipts verified");
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it("retries receipt verification without broadcasting the same call twice", async () => {
    let receiptAttempts = 0;
    mocks.request.mockImplementation(async (path: string) => {
      if (path.endsWith("/challenge")) return { message: "Review only", nonce: "nonce" };
      if (path.endsWith("/receipt")) {
        if (++receiptAttempts === 1) throw new Error("Receipt service unavailable");
        return { ...plan, status: "submitted", transactionHashes: [hash] };
      }
      return plan;
    });
    show();
    await screen.findByText("Transactions in this plan");
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Validate and sign swap" }));
    await screen.findByText("Receipt service unavailable");
    expect(mocks.send).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Verify submitted receipt" }));
    await waitFor(() => expect(screen.getByText("Receipts verified")).toBeTruthy());
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });
});
