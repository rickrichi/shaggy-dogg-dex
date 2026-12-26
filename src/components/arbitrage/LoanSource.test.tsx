import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { type Address } from "viem";
import { describe, expect, it, vi } from "vitest";

import { LoanSource } from "./LoanSource";

const AAVE = "0x00000000000000000000000000000000000000aA" as Address;
const MORPHO = "0x00000000000000000000000000000000000000bb" as Address;
const ROUTER = "0x67def53adffdbbce8d6f5c9761f91fb2258a5292" as Address;
const ME = "0x9dC0a2E92cC1f08050D2c5F560A45229CcF47C98" as Address;

function show({
  pool = AAVE,
  admin = ME,
  code = "0x60",
  account = ME as Address | undefined,
} = {}) {
  const state = { pool };
  const onSwitch = vi.fn(async (next: { address: Address }) => {
    state.pool = next.address;
  });
  const client = {
    getCode: async () => code,
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName === "admin" ? admin : state.pool,
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <LoanSource
        chain={{
          id: 8453,
          name: "Base",
          aavePool: AAVE,
          morphoPool: MORPHO,
          client: client as never,
        }}
        router={ROUTER}
        account={account}
        onSwitch={onSwitch}
      />
    </QueryClientProvider>
  );
  return onSwitch;
}

describe("LoanSource", () => {
  it("lets the router's admin switch to free loans, and back", async () => {
    const onSwitch = show();
    fireEvent.click(
      await screen.findByRole("button", { name: "Switch this router to free loans" })
    );
    await waitFor(() => expect(screen.getByText("Loans come from Morpho: no fee.")).toBeVisible());
    expect(onSwitch).toHaveBeenLastCalledWith({ address: MORPHO, lender: "Morpho" });
    fireEvent.click(await screen.findByRole("button", { name: "Use Aave loans instead" }));
    await waitFor(() =>
      expect(onSwitch).toHaveBeenLastCalledWith({ address: AAVE, lender: "Aave" })
    );
  });

  it("offers no switch before the free pool exists, or to anyone but the admin", async () => {
    show({ code: "0x" });
    expect(await screen.findByText(/Loans come from Aave/)).toBeVisible();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers no switch to another wallet", async () => {
    show({ admin: ROUTER });
    expect(await screen.findByText(/Morpho lends the same coins/)).toBeVisible();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
