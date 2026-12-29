import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { METAMASK_DESIGNATOR } from "@/lib/paymaster/accounts";
import {
  BASE_ENTRYPOINT_V07,
  BASE_ENTRYPOINT_V08,
  type PaymasterStatus,
  readPaymasterStatus,
  SPONSORED_REWARD_PAYMASTER_ON_BASE,
} from "@/lib/paymaster/client";

import { PaymasterPortfolioTransfer } from "./PaymasterPortfolioTransfer";

const account = "0x1111111111111111111111111111111111111111";
const other = "0x2222222222222222222222222222222222222222";
const wallet = vi.hoisted(() => ({
  deployContract: vi.fn(),
  writeContract: vi.fn(),
  getChainId: vi.fn(),
  request: vi.fn(),
  sendCalls: vi.fn(),
  waitForCallsStatus: vi.fn(),
}));
vi.mock("wagmi", () => {
  const client = {
    getBytecode: async () => METAMASK_DESIGNATOR,
    getTransactionReceipt: async () => ({ status: "success", logs: [] }),
  };
  return {
    useAccount: () => ({ address: account, chainId: 8453, isConnected: true }),
    usePublicClient: () => client,
    useWalletClient: () => ({ data: wallet }),
    useSwitchChain: () => ({}),
  };
});
vi.mock("@/hooks/usePortfolio", () => ({
  usePortfolio: () => ({
    tokens: [
      {
        chainId: 8453,
        address: other,
        symbol: "TEST",
        name: "Test token",
        balance: "1000000000000000000",
        decimals: 18,
      },
    ],
    refetch: vi.fn(),
  }),
}));
vi.mock("@/lib/paymaster/client", async (original) => ({
  ...(await original<typeof import("@/lib/paymaster/client")>()),
  readPaymasterStatus: vi.fn(),
}));

const status: PaymasterStatus = {
  pendingOwner: account,
  signer: account,
  rewardToken: account,
  reservedRewards: 0n,
  maxCostPerOp: 1n,
  cooldownSeconds: 0,
  paused: false,
  stake: 0n,
  staked: false,
  unstakeDelaySec: 0,
  withdrawTime: 0,
  address: SPONSORED_REWARD_PAYMASTER_ON_BASE,
  entryPoint: BASE_ENTRYPOINT_V08,
  owner: account,
  deposit: 10n ** 18n,
  availableRewards: 20n,
  rewardAmount: 12n,
  rewardDecimals: 0,
  rewardSymbol: "MRWD",
};
function showPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <PaymasterPortfolioTransfer />
    </QueryClientProvider>
  );
}
beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  wallet.getChainId.mockResolvedValue(8453);
  wallet.request.mockResolvedValue({ "0x2105": { paymasterService: { supported: true } } });
  wallet.sendCalls.mockResolvedValue({ id: "batch-123" });
  wallet.waitForCallsStatus.mockResolvedValue({
    status: "success",
    receipts: [{ transactionHash: `0x${"12".repeat(32)}` }],
  });
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        chainId: 8453,
        ready: true,
        walletManagedSponsorship: true,
        walletEligible: true,
        signerAddress: account,
        paymaster: SPONSORED_REWARD_PAYMASTER_ON_BASE,
      }),
    })
  );
});
afterEach(() => {
  cleanup();

  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("hides migration for a non-owner", async () => {
  vi.mocked(readPaymasterStatus).mockResolvedValue({ ...status, owner: other });
  showPanel();
  await screen.findByText("+12 MRWD / op");
  await screen.findAllByText(/MetaMask Smart Account/);
  expect(screen.queryByRole("button", { name: /Upgrade & Migrate/ })).toBeNull();
});

it("rechecks ownership before asking the wallet to transact", async () => {
  vi.mocked(readPaymasterStatus)
    .mockResolvedValueOnce(status)
    .mockResolvedValue({ ...status, owner: other });
  showPanel();
  fireEvent.click(await screen.findByRole("button", { name: /Upgrade & Migrate/ }));
  await screen.findByText(/paymaster changed/i);
  expect(wallet.writeContract).not.toHaveBeenCalled();
  expect(wallet.deployContract).not.toHaveBeenCalled();
});

it("keeps late status reads from replacing another paymaster's failed reward read", async () => {
  let finish!: (result: PaymasterStatus) => void;
  vi.mocked(readPaymasterStatus)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    )
    .mockRejectedValue(new Error("RPC unavailable"));
  showPanel();
  await screen.findByText("Loading reward…");
  localStorage.setItem("shaggy-sponsored-reward-paymaster-base-8453", other);
  act(() => {
    window.dispatchEvent(new Event("paymaster-address-changed"));
  });
  await screen.findByText("Reward unavailable");
  await act(async () => {
    finish(status);
  });
  await waitFor(() => expect(readPaymasterStatus).toHaveBeenCalledTimes(2));
  expect(screen.queryByText(/\+\d+ MRWD \/ op/)).toBeNull();
});

it("shows request errors separately from a wallet that explicitly lacks sponsorship", async () => {
  vi.mocked(readPaymasterStatus).mockResolvedValue({ ...status, entryPoint: BASE_ENTRYPOINT_V07 });
  wallet.request.mockRejectedValue(
    Object.assign(new Error("Account not authorized"), { code: 4100 })
  );
  showPanel();
  await screen.findByText(/sponsorship check failed.*4100/i);
  expect(screen.getByRole("button", { name: "Send with sponsored gas" })).toBeDisabled();
  wallet.request.mockResolvedValue({ "0x2105": { atomic: { status: "supported" } } });
  fireEvent.click(screen.getByRole("button", { name: "Check wallet sponsorship support" }));
  await screen.findByText(/responded without advertising Base paymaster-service support/);
  expect(wallet.sendCalls).not.toHaveBeenCalled();
});

it("uses wallet-managed sponsorship for a supported transfer and checks its receipt", async () => {
  vi.mocked(readPaymasterStatus).mockResolvedValue({ ...status, entryPoint: BASE_ENTRYPOINT_V07 });
  showPanel();
  await screen.findByText(/Your wallet reports Base sponsorship support/);
  fireEvent.change(screen.getByLabelText("Portfolio token (Base ERC-20)"), {
    target: { value: other },
  });
  fireEvent.change(screen.getByLabelText("Recipient address"), { target: { value: other } });
  fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: "0.1" } });
  const submit = screen.getByRole("button", { name: "Send with sponsored gas" });
  await waitFor(() => expect(submit).not.toBeDisabled());
  fireEvent.click(submit);
  await screen.findByText(/Operation confirmed on Base/);
  expect(wallet.sendCalls).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ forceAtomic: true, experimental_fallback: false })
  );
  await screen.findByText(/without a verified Lumsian reward/);
});
