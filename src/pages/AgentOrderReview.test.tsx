import { MemoryRouter, Route, Routes } from "react-router-dom";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type AgentOrderPlan } from "@/lib/agents-api";

import AgentOrderReview from "./AgentOrderReview";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  sign: vi.fn(),
  signTyped: vi.fn(),
  send: vi.fn(),
  wait: vi.fn(),
  submit: vi.fn(),
}));
vi.mock("@/lib/agents-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agents-api")>()),
  agentRequest: mocks.request,
}));
vi.mock("@/lib/limit/cow", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/limit/cow")>()),
  submitLimitOrder: mocks.submit,
}));
vi.mock("@/components/WalletConnect", () => ({
  WalletConnect: () => <span>Wallet connected</span>,
}));
vi.mock("wagmi", () => ({
  useAccount: () => ({ address: "0x1111111111111111111111111111111111111111", chainId: 8453 }),
  useSwitchChain: () => ({ switchChainAsync: vi.fn() }),
  useSignMessage: () => ({ signMessageAsync: mocks.sign }),
  useSignTypedData: () => ({ signTypedDataAsync: mocks.signTyped }),
  useSendTransaction: () => ({ sendTransactionAsync: mocks.send }),
  usePublicClient: () => ({ waitForTransactionReceipt: mocks.wait }),
}));

const wallet = "0x1111111111111111111111111111111111111111";
const uid = `0x${"c".repeat(112)}`;
const usdc = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const weth = "0x4200000000000000000000000000000000000006";
const plan: AgentOrderPlan = {
  id: "a-unique-order-plan-1234",
  kind: "limit_order",
  wallet,
  chainId: 8453,
  expiresAt: "2030-01-01T00:00:00Z",
  status: "prepared",
  summary: {
    sellToken: { address: weth, symbol: "WETH", decimals: 18 },
    buyToken: { address: usdc, symbol: "USDC", decimals: 6 },
    sellAmount: "1000000000000000000",
    minimumBuyAmount: "2000500000",
    limitPrice: "2000.5",
    marketAmountOut: "1454000000",
    validTo: 1900000000,
    partnerFeeBps: 25,
    spender: "0xC92E8bdf79f0507f65a392b0ab4667716BFE0110",
    settlement: "0x9008D19f58AAbD9eD0D60971565AA8510560ab41",
  },
  order: {
    sellToken: weth,
    buyToken: usdc,
    receiver: wallet,
    sellAmount: "1000000000000000000",
    buyAmount: "2000500000",
    validTo: 1900000000,
    appData: `0x${"0".repeat(64)}`,
    feeAmount: "0",
    kind: "sell",
    partiallyFillable: false,
    sellTokenBalance: "erc20",
    buyTokenBalance: "erc20",
  },
  calls: [],
  simulation: { ok: true },
  transactionHashes: [],
};
const show = () =>
  render(
    <MemoryRouter initialEntries={[`/agents/review-order/${plan.id}`]}>
      <Routes>
        <Route path="/agents/review-order/:planId" element={<AgentOrderReview />} />
      </Routes>
    </MemoryRouter>
  );

beforeEach(() => {
  sessionStorage.clear();
  mocks.sign.mockResolvedValue(`0x${"1".repeat(130)}`);
  mocks.signTyped.mockResolvedValue(`0x${"2".repeat(130)}`);
  mocks.submit.mockResolvedValue(uid);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("agent limit-order review", () => {
  it("shows the order terms before anything is signed", async () => {
    mocks.request.mockResolvedValueOnce(plan);
    show();
    expect(await screen.findByText("Review your limit order")).toBeInTheDocument();
    expect(screen.getByText("1 WETH")).toBeInTheDocument();
    expect(screen.getByText("2000.5 USDC")).toBeInTheDocument();
    expect(screen.getByText(/2000\.5 USDC per WETH/)).toBeInTheDocument();
    expect(screen.getByText(/Sign the limit order \(signature, no gas\)/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Validate and sign order" })).toBeDisabled();
    expect(mocks.signTyped).not.toHaveBeenCalled();
  });

  it("rejects a plan that is not a limit order", async () => {
    mocks.request.mockResolvedValueOnce({ ...plan, kind: "swap" });
    show();
    expect(await screen.findByRole("alert")).toHaveTextContent("not a limit order");
  });

  it("validates, signs the exact order, submits it to CoW and records it", async () => {
    mocks.request.mockImplementation(async (path: string) => {
      if (path.endsWith("/challenge")) return { message: "challenge", nonce: "n" };
      if (path.endsWith("/validate")) return plan;
      if (path.endsWith("/order")) return { ...plan, status: "submitted", orderUid: uid };
      return plan;
    });
    show();
    fireEvent.click(await screen.findByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Validate and sign order" }));
    await waitFor(() =>
      expect(screen.getByText(/View the order on CoW Explorer/)).toBeInTheDocument()
    );
    const typed = mocks.signTyped.mock.calls[0]![0] as {
      primaryType: string;
      message: Record<string, unknown>;
      domain: { chainId: number };
    };
    expect(typed).toMatchObject({ primaryType: "Order", domain: { chainId: 8453 } });
    expect(typed.message).toMatchObject({
      sellAmount: 10n ** 18n,
      buyAmount: 2000500000n,
      receiver: wallet,
    });
    expect(mocks.submit).toHaveBeenCalledWith(
      8453,
      expect.objectContaining({ buyAmount: 2000500000n }),
      wallet,
      `0x${"2".repeat(130)}`
    );
    expect(mocks.request).toHaveBeenCalledWith(
      `/plans/${plan.id}/order`,
      expect.objectContaining({ orderUid: uid })
    );
    expect(mocks.send).not.toHaveBeenCalled();
  });
});
