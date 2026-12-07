import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { AgentRequirements } from "./AgentRequirements";

afterEach(cleanup);

describe("AgentRequirements", () => {
  it("lists what a visitor needs and the models this site offers", () => {
    render(
      <AgentRequirements
        providers={[
          { id: "claude", label: "Claude", model: "claude-opus-5-5" },
          { id: "gemini", label: "Gemini", model: "gemini-model" },
        ]}
      />
    );
    expect(screen.getByRole("heading", { name: "What you need" })).toBeTruthy();
    expect(screen.getByText("A Lumsian Console account.")).toBeTruthy();
    expect(screen.getByText("An agent connection credential.")).toBeTruthy();
    expect(screen.getByText("A Base wallet, only to trade.")).toBeTruthy();
    expect(screen.getByText(/Available here: Claude, Gemini\./)).toBeTruthy();
    expect(
      screen.getByRole("link", { name: /Console → Agent connections/ }).getAttribute("href")
    ).toBe("https://console.lumsian.com/agents");
  });
  it("says so when no model is enabled or the service is unreachable", () => {
    const { rerender } = render(<AgentRequirements providers={[]} />);
    expect(screen.getByText(/No AI model is enabled on this site yet/)).toBeTruthy();
    rerender(<AgentRequirements providers={null} />);
    expect(screen.getByText(/could not be reached/)).toBeTruthy();
  });
});
