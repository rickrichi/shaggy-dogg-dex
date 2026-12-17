import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { RecordedPayouts } from "./PlatformInsights";

describe("recorded token payouts", () => {
  it("links the real chain receipt and distinguishes paid tokens from transaction costs", () => {
    render(
      <RecordedPayouts
        payouts={[
          {
            chain: "base",
            tx: "0xpaid",
            t: "2026-12-17T00:00:00Z",
            quote: "USDC",
            amount: 0.187732,
            gasCostWei: "10000000000000",
          },
        ]}
      />
    );
    expect(screen.getByText("0.187732 USDC")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View payout receipt" })).toHaveAttribute(
      "href",
      "https://basescan.org/tx/0xpaid"
    );
    expect(screen.getByText(/already been sent/)).toBeInTheDocument();
    expect(screen.getByText(/gas .* ETH/)).toBeInTheDocument();
  });
  it("shows missing receipt cost as unresolved", () => {
    render(
      <RecordedPayouts
        payouts={[
          {
            chain: "ethereum",
            tx: "0xeth",
            t: "2026-12-17T00:00:00Z",
            quote: "USDT",
            amount: 1,
            gasCostWei: null,
          },
        ]}
      />
    );
    expect(screen.getByText("cost pending verification")).toBeInTheDocument();
    expect(screen.getByRole("link")).toHaveAttribute("href", "https://etherscan.io/tx/0xeth");
  });
});
