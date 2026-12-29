import {
  encodeAbiParameters,
  encodeEventTopics,
  type Hex,
  parseAbi,
  type PublicClient,
  type WalletClient,
} from "viem";
import { describe, expect, it, vi } from "vitest";

import { METAMASK_DESIGNATOR } from "./accounts";
import { BASE_ENTRYPOINT_V07 } from "./client";
import {
  confirmWalletSponsoredBatch,
  inspectWalletSponsorship,
  submitWalletSponsoredBatch,
  walletSponsorshipProblem,
} from "./wallet-sponsorship";

const sender = "0x9dC0a2E92cC1f08050D2c5F560A45229CcF47C98";
const pm = "0x9cD40EBa4B0793C43FdF8C5A3272073820f77CB4";
const hash = `0x${"12".repeat(32)}` as Hex;
const batch = { id: "batch-1", sender, paymaster: pm } as const;
const call = { to: pm, value: 0n, data: "0x" } as const;
function fixture(supported = true) {
  const sendCalls = vi.fn(async () => ({ id: batch.id }));
  const wallet = {
    getChainId: vi.fn(async () => 8453),
    request: vi.fn(async () => ({ "0x2105": { paymasterService: { supported } } })),
    sendCalls,
    waitForCallsStatus: vi.fn(async () => ({
      status: "success",
      receipts: [{ transactionHash: hash }],
    })),
  };
  return { wallet: wallet as unknown as WalletClient, sendCalls };
}
describe("wallet-managed Lumsian sponsorship", () => {
  it("requires wallet capability and a compatible account/EntryPoint", () => {
    expect(
      walletSponsorshipProblem(
        METAMASK_DESIGNATOR,
        { status: "supported", chainId: 8453, capabilities: {}, error: null },
        BASE_ENTRYPOINT_V07
      )
    ).toBeNull();
    expect(
      walletSponsorshipProblem(
        METAMASK_DESIGNATOR,
        { status: "unsupported", chainId: 8453, capabilities: {}, error: null },
        BASE_ENTRYPOINT_V07
      )
    ).toContain("No paid fallback");
    expect(
      walletSponsorshipProblem(
        "0x",
        { status: "supported", chainId: 8453, capabilities: {}, error: null },
        BASE_ENTRYPOINT_V07
      )
    ).not.toBeNull();
  });
  it("does not request a transaction without sponsorship support", async () => {
    const f = fixture(false);
    await expect(
      submitWalletSponsoredBatch(f.wallet, sender, pm, [call], "https://dex.lumsian.com")
    ).rejects.toThrow("not supported");
    expect(f.sendCalls).not.toHaveBeenCalled();
  });
  it("requires atomic sponsorship with paid fallback disabled", async () => {
    const f = fixture();
    await submitWalletSponsoredBatch(f.wallet, sender, pm, [call], "https://dex.lumsian.com");
    expect(f.sendCalls).toHaveBeenCalledWith(
      expect.objectContaining({
        forceAtomic: true,
        experimental_fallback: false,
        capabilities: {
          paymasterService: {
            url: "https://dex.lumsian.com/api/paymaster/service",
            context: { paymaster: pm },
            optional: false,
          },
        },
      })
    );
    await expect(
      submitWalletSponsoredBatch(
        f.wallet,
        sender,
        pm,
        [{ ...call, value: 1n }],
        "https://dex.lumsian.com"
      )
    ).rejects.toThrow("zero native value");
  });
  it("does not claim rewards from an ordinary transaction receipt", async () => {
    const f = fixture();
    const client = { getTransactionReceipt: vi.fn(async () => ({ status: "success", logs: [] })) };
    const result = await confirmWalletSponsoredBatch(
      f.wallet,
      client as unknown as Pick<PublicClient, "getTransactionReceipt">,
      batch
    );
    expect(result.sponsored).toBe(false);
    expect(result.transactionHash).toBe(hash);
  });
  it("verifies the paymaster and reward recipient from Base logs", async () => {
    const abi = parseAbi([
      "event RewardPaid(bytes32 indexed userOpHash, address indexed smartAccount, uint256 amount)",
    ]);
    const f = fixture();
    const log = {
      address: pm,
      topics: encodeEventTopics({
        abi,
        eventName: "RewardPaid",
        args: { userOpHash: hash, smartAccount: sender },
      }),
      data: encodeAbiParameters([{ type: "uint256" }], [100n]),
    };
    const client = {
      getTransactionReceipt: vi.fn(async () => ({ status: "success", logs: [log] })),
    };
    const result = await confirmWalletSponsoredBatch(
      f.wallet,
      client as unknown as Pick<PublicClient, "getTransactionReceipt">,
      batch
    );
    expect(result.sponsored).toBe(true);
    expect(result.reward).toBe(100n);
  });
});

it("preserves raw Base capability responses and requests the correct chain", async () => {
  const f = fixture();
  const check = await inspectWalletSponsorship(f.wallet, sender);
  expect(check.status).toBe("supported");
  expect(check.capabilities).toEqual({ "0x2105": { paymasterService: { supported: true } } });
  expect(f.wallet.request).toHaveBeenCalledWith({
    method: "wallet_getCapabilities",
    params: [sender, ["0x2105"]],
  });
});

it.each([-32601, 4001, 4100])(
  "distinguishes capability request errors (%s) from unsupported wallets",
  async (code) => {
    const f = fixture();
    vi.mocked(f.wallet.request).mockRejectedValueOnce(
      Object.assign(new Error("Wallet request failed"), { code })
    );
    const check = await inspectWalletSponsorship(f.wallet, sender);
    expect(check).toMatchObject({
      status: "error",
      error: { code, message: "Wallet request failed" },
    });
    expect(walletSponsorshipProblem(METAMASK_DESIGNATOR, check, BASE_ENTRYPOINT_V07)).toContain(
      `failed (${code})`
    );
    expect(f.sendCalls).not.toHaveBeenCalled();
  }
);

it("blocks checks on another chain before requesting capabilities", async () => {
  const f = fixture();
  vi.mocked(f.wallet.getChainId).mockResolvedValue(1);
  expect(await inspectWalletSponsorship(f.wallet, sender)).toMatchObject({
    status: "wrong-chain",
    chainId: 1,
  });
  expect(f.wallet.request).not.toHaveBeenCalled();
  await expect(
    submitWalletSponsoredBatch(f.wallet, sender, pm, [call], "https://dex.lumsian.com")
  ).rejects.toThrow("not supported");
  expect(f.sendCalls).not.toHaveBeenCalled();
});

it("treats atomic batching without paymasterService as unsupported", async () => {
  const f = fixture();
  vi.mocked(f.wallet.request).mockResolvedValue({
    "0x2105": { atomic: { status: "supported" } },
  } as never);
  expect(await inspectWalletSponsorship(f.wallet, sender)).toMatchObject({ status: "unsupported" });
});

it("requires an explicit true capability on Base rather than another chain", async () => {
  const f = fixture();
  vi.mocked(f.wallet.request).mockResolvedValue({
    "0x1": { paymasterService: { supported: true } },
  } as never);
  expect(await inspectWalletSponsorship(f.wallet, sender)).toMatchObject({ status: "unsupported" });
});

it("rejects malformed capability responses and surfaces the request failure", async () => {
  const f = fixture();
  vi.mocked(f.wallet.request).mockResolvedValue(null as never);
  expect(await inspectWalletSponsorship(f.wallet, sender)).toMatchObject({ status: "error" });
});
