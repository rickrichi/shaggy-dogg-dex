import { MemoryRouter, useNavigate } from "react-router-dom";

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import Liquidity from "./Liquidity";

const mocks = vi.hoisted(() => ({
  account: {
    address: "0x00000000000000000000000000000000c0ffee01" as string | undefined,
    chainId: 1 as number | undefined,
    isConnected: true,
    chain: { name: "Ethereum" } as { name: string } | undefined,
  },
}));

vi.mock("wagmi", () => ({
  useAccount: () => mocks.account,
  useBalance: () => ({ data: undefined, refetch: vi.fn() }),
  usePublicClient: () => undefined,
  useReadContract: () => ({ data: undefined, refetch: vi.fn() }),
  useSwitchChain: () => ({ switchChain: vi.fn(), isPending: false }),
  useWriteContract: () => ({ writeContractAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/components/liquidity/V2ToV3MigrationWizard", () => ({
  V2ToV3MigrationWizard: ({
    intent,
    externalPairId,
  }: {
    intent: string;
    externalPairId?: string;
  }) => (
    <div data-testid="supply-assistant" data-intent={intent} data-pair={externalPairId}>
      migration wizard
    </div>
  ),
}));
vi.mock("@/components/liquidity/V3LiquidityManager", () => ({
  V3LiquidityManager: ({ selectedPositionId }: { selectedPositionId?: string }) => (
    <div data-testid="position-manager" data-selected={selectedPositionId}>
      v3 manager
    </div>
  ),
}));
vi.mock("@/components/liquidity/LpLockCard", () => ({ LpLockCard: () => <div>lp lock</div> }));

const open = (search = "") => {
  window.history.replaceState(null, "", `/liquidity${search}`);
  return render(
    <MemoryRouter>
      <Liquidity />
    </MemoryRouter>
  );
};
const onNetwork = (chainId: number, name: string) => {
  mocks.account = { ...mocks.account, chainId, chain: { name } };
};
const tab = (name: RegExp) => screen.getByRole("tab", { name }).getAttribute("aria-selected");

describe("Liquidity page by network", () => {
  beforeEach(() => onNetwork(1, "Ethereum"));

  it("opens on classic V2 on Ethereum and does not tell the user to leave", () => {
    open();
    expect(tab(/Uniswap V2/)).toBe("true");
    expect(screen.queryByText("Switch network")).toBeNull();
    expect(screen.queryByText(/Switch to Base Mainnet/)).toBeNull();
    // The LP lock below is Base-only, and says so with what works here.
    expect(screen.getByText("Base only")).toBeTruthy();
    expect(screen.getByText(/Classic V2 add and remove liquidity works here/)).toBeTruthy();
  });

  it("labels the migration and V3 views Base-only on Ethereum when a link opens them", () => {
    open("?version=migrate");
    expect(tab(/^Migrate$/)).toBe("true");
    expect(screen.getByText("Base only")).toBeTruthy();
    expect(screen.getByText("migration wizard")).toBeTruthy();
  });

  it("opens Add liquidity by default on Base without legacy migration steps", () => {
    onNetwork(8453, "Base");
    open();
    expect(tab(/^Add liquidity$/)).toBe("true");
    expect(screen.getByTestId("supply-assistant").getAttribute("data-intent")).toBe("add");
    expect(screen.queryByText("Base only")).toBeNull();
  });

  it("asks a wallet on an unsupported network to switch for classic V2", () => {
    onNetwork(137, "Polygon");
    open("?version=v2");
    expect(screen.getByText("Switch network")).toBeTruthy();
    expect(screen.getByText(/works on Base and Ethereum/)).toBeTruthy();
  });

  it("wires valid aria-controls tabpanels for every rendered tab", () => {
    onNetwork(8453, "Base");
    open("?version=v2");
    const tabs = screen.getAllByRole("tab");
    expect(tabs.length).toBeGreaterThanOrEqual(5);
    for (const t of tabs) {
      const targetId = t.getAttribute("aria-controls");
      expect(targetId).toBeTruthy();
      expect(document.getElementById(targetId!)).not.toBeNull();
    }
  });
  it.each(["v3", "3", "positions"])(
    "preserves the %s position link and selected NFT",
    (version) => {
      onNetwork(8453, "Base");
      open(`?v=${version}&position=7013659`);
      expect(tab(/^My positions$/)).toBe("true");
      expect(screen.getByTestId("position-manager").getAttribute("data-selected")).toBe("7013659");
      expect(screen.queryByTestId("supply-assistant")).toBeNull();
    }
  );

  it("keeps pair selection and migration intent from an existing link", () => {
    onNetwork(8453, "Base");
    open("?version=migrate&pair=fba-weth");
    expect(screen.getByTestId("supply-assistant").getAttribute("data-intent")).toBe("migrate");
    expect(screen.getByTestId("supply-assistant").getAttribute("data-pair")).toBe("fba-weth");
  });

  it("updates the selected view on browser-style back and forward navigation", () => {
    onNetwork(8453, "Base");
    const Controls = () => {
      const navigate = useNavigate();
      return (
        <>
          <button onClick={() => navigate(-1)}>Back</button>
          <button onClick={() => navigate(1)}>Forward</button>
        </>
      );
    };
    render(
      <MemoryRouter
        initialEntries={[
          "/liquidity?version=add&pair=dsnak-weth",
          "/liquidity?version=positions&position=7013659",
        ]}
        initialIndex={1}
      >
        <Controls />
        <Liquidity />
      </MemoryRouter>
    );
    expect(tab(/^My positions$/)).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(tab(/^Add liquidity$/)).toBe("true");
    expect(screen.getByTestId("supply-assistant").getAttribute("data-pair")).toBe("dsnak-weth");
    expect(screen.getAllByTestId("supply-assistant")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Forward" }));
    expect(tab(/^My positions$/)).toBe("true");
    expect(screen.queryByTestId("supply-assistant")).toBeNull();
  });
});
