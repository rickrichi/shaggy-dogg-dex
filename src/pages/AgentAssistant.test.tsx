import { MemoryRouter } from "react-router-dom";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import AgentAssistant from "./AgentAssistant";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/lib/agents-api", () => ({
  agentRequest: mocks.request,
  // The streamed assistant call is asserted like any other request to /assistant.
  agentAssistant: (body: unknown, token: string) => mocks.request("/assistant", body, token),
}));
vi.mock("wagmi", () => ({ useAccount: () => ({ address: undefined }) }));
afterEach(cleanup);

describe("AI conversation", () => {
  it("keeps AI submission disabled when a model is not configured", async () => {
    mocks.request.mockResolvedValue({ assistant: { configured: false } });
    render(
      <MemoryRouter>
        <AgentAssistant />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole("button", { name: "AI conversation" }));
    await screen.findByText(/AI conversation is not configured/);
    expect(
      (screen.getByRole("button", { name: "Send message" }) as HTMLButtonElement).disabled
    ).toBe(true);
  });
  it("sends conversation content separately from its authorization credential", async () => {
    mocks.request.mockImplementation(async (path: string) =>
      path === "/capabilities"
        ? { assistant: { configured: true } }
        : { message: "Choose a wallet to inspect its balances.", results: [] }
    );
    render(
      <MemoryRouter>
        <AgentAssistant />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole("button", { name: "AI conversation" }));
    fireEvent.change(screen.getByLabelText("Connection credential"), {
      target: { value: "lag_restricted-credential" },
    });
    fireEvent.change(screen.getByLabelText("Your message"), {
      target: { value: "Show my portfolio" },
    });
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Send message" }) as HTMLButtonElement).disabled
      ).toBe(false)
    );
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await screen.findByText("Choose a wallet to inspect its balances.");
    expect(mocks.request).toHaveBeenCalledWith(
      "/assistant",
      { messages: [{ role: "user", content: "Show my portfolio" }] },
      "lag_restricted-credential"
    );
  });
  it("lets the user pick Claude, ChatGPT or Gemini and labels the reply", async () => {
    mocks.request.mockReset();
    mocks.request.mockImplementation(async (path: string) =>
      path === "/capabilities"
        ? {
            assistant: {
              configured: true,
              providers: [
                { id: "claude", label: "Claude", model: "claude-opus-5-5" },
                { id: "chatgpt", label: "ChatGPT", model: "openai-model" },
                { id: "gemini", label: "Gemini", model: "gemini-model" },
              ],
            },
          }
        : { message: "USDC uses 6 decimals.", results: [], provider: "gemini" }
    );
    render(
      <MemoryRouter>
        <AgentAssistant />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole("button", { name: "AI conversation" }));
    const picker = (await screen.findByLabelText("AI model")) as HTMLSelectElement;
    expect([...picker.options].map((o) => o.textContent)).toEqual([
      "Claude · claude-opus-5-5",
      "ChatGPT · openai-model",
      "Gemini · gemini-model",
    ]);
    fireEvent.change(picker, { target: { value: "gemini" } });
    fireEvent.change(screen.getByLabelText("Connection credential"), {
      target: { value: "lag_restricted-credential" },
    });
    fireEvent.change(screen.getByLabelText("Your message"), {
      target: { value: "USDC decimals?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await screen.findByText("USDC uses 6 decimals.");
    expect(screen.getByText("Gemini")).toBeTruthy();
    expect(mocks.request).toHaveBeenLastCalledWith(
      "/assistant",
      { messages: [{ role: "user", content: "USDC decimals?" }], provider: "gemini" },
      "lag_restricted-credential"
    );
  });
});
