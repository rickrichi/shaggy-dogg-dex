import { MemoryRouter } from "react-router-dom";

import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { Layout } from "./Layout";

vi.mock("@/components/WalletConnect", () => ({
  WalletConnect: () => <button>Connect wallet</button>,
}));

describe("opportunity navigation", () => {
  it("puts Market Data and Arbitrage directly in desktop navigation", () => {
    render(
      <MemoryRouter initialEntries={["/market-data"]}>
        <Layout>
          <p>Page content</p>
        </Layout>
      </MemoryRouter>
    );
    const nav = within(screen.getByRole("navigation", { name: "Main" }));
    expect(nav.getByRole("link", { name: "Market Data" })).toHaveAttribute("href", "/market-data");
    expect(nav.getByRole("link", { name: "Arbitrage" })).toHaveAttribute(
      "href",
      "/arbitrage/matrix"
    );
    expect(nav.getByRole("button", { name: "More" })).toBeVisible();
  });
});
