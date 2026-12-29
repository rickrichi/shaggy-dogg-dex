import { describe, expect, it } from "vitest";

import { type AgentPlan, reviewBlocker } from "./agents-api";

const wallet = "0x1111111111111111111111111111111111111111";
const plan: AgentPlan = {
  id: "a-unique-plan-id-1234",
  wallet,
  chainId: 8453,
  expiresAt: "2030-01-01T00:00:00Z",
  status: "prepared",
  summary: {
    sellToken: { address: "native", symbol: "ETH", decimals: 18 },
    buyToken: { address: wallet, symbol: "TEST", decimals: 18 },
    sellAmount: "1",
    quotedAmountOut: "2",
    minimumAmountOut: "1",
    venue: "Uniswap V3",
    slippageBps: 50,
  },
  calls: [{ to: wallet, data: "0x", value: "1", kind: "swap" }],
  simulation: { ok: true },
  transactionHashes: [],
};

describe("wallet review access", () => {
  it("requires the bound wallet and chain even when simulation succeeded", () => {
    expect(reviewBlocker(plan, undefined, 8453)).toMatch(/Connect/);
    expect(reviewBlocker(plan, "0x2222222222222222222222222222222222222222", 8453)).toMatch(
      /another wallet/
    );
    expect(reviewBlocker(plan, wallet, 1)).toMatch(/Switch/);
    expect(reviewBlocker(plan, wallet, 8453)).toBeNull();
  });
  it("blocks expired, invalid-expiry, and completed plans", () => {
    expect(reviewBlocker({ ...plan, expiresAt: "2000-01-01" }, wallet, 8453)).toMatch(/expired/);
    expect(reviewBlocker({ ...plan, expiresAt: "invalid" }, wallet, 8453)).toMatch(/expired/);
    expect(reviewBlocker({ ...plan, transactionHashes: ["0x1234"] }, wallet, 8453)).toMatch(
      /submitted/
    );
  });
});
