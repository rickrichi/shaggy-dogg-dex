import {
  type Address,
  type Hex,
  parseAbi,
  parseEventLogs,
  type PublicClient,
  type WalletClient,
} from "viem";
import { base } from "viem/chains";

import { METAMASK_DESIGNATOR } from "./accounts";
import { BASE_ENTRYPOINT_V07 } from "./client";

export interface SponsoredCall {
  to: Address;
  value: bigint;
  data: Hex;
}
export interface PendingSponsoredBatch {
  id: string;
  sender: Address;
  paymaster: Address;
}
const rewardAbi = parseAbi([
  "event RewardPaid(bytes32 indexed userOpHash, address indexed smartAccount, uint256 amount)",
]);

export interface WalletSponsorshipCheck {
  status: "supported" | "unsupported" | "wrong-chain" | "error";
  chainId: number | null;
  capabilities: unknown;
  error: { code: number | null; message: string } | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

function capabilityError(cause: unknown): WalletSponsorshipCheck["error"] {
  let current = cause;
  let code: number | null = null;
  let message = "Wallet capability request failed";
  for (let depth = 0; depth < 6 && isRecord(current); depth++) {
    if (typeof current.code === "number") code = current.code;
    if (typeof current.message === "string") message = current.message;
    current = current.cause;
  }
  return {
    code,
    message: message.replace(/https?:\/\/[^\s]+/g, "[service endpoint]").slice(0, 600),
  };
}

// Preserve the raw per-chain EIP-5792 result. A failed request is never treated as a
// negative capability response, and a check never asks for signatures or sends calls.
export async function inspectWalletSponsorship(
  wallet: WalletClient,
  sender: Address
): Promise<WalletSponsorshipCheck> {
  let chainId: number | null = null;
  try {
    chainId = await wallet.getChainId();
    if (chainId !== base.id)
      return { status: "wrong-chain", chainId, capabilities: null, error: null };
    const capabilities: unknown = await wallet.request({
      method: "wallet_getCapabilities",
      params: [sender, ["0x2105"]],
    });
    if (!isRecord(capabilities)) throw new Error("Wallet returned an invalid capability response");
    const baseCapabilities = capabilities["0x2105"];
    if (baseCapabilities !== undefined && !isRecord(baseCapabilities))
      throw new Error("Wallet returned invalid Base capabilities");
    const paymaster = isRecord(baseCapabilities) ? baseCapabilities.paymasterService : undefined;
    const supported = isRecord(paymaster) && paymaster.supported === true;
    return { status: supported ? "supported" : "unsupported", chainId, capabilities, error: null };
  } catch (cause) {
    return { status: "error", chainId, capabilities: null, error: capabilityError(cause) };
  }
}

export function walletSponsorshipProblem(
  code: string | null,
  check: WalletSponsorshipCheck | null,
  entryPoint?: string
): string | null {
  if (code === null || check === null) return "Checking wallet sponsorship support…";
  if (code.toLowerCase() !== METAMASK_DESIGNATOR)
    return "This program requires an existing MetaMask EIP-7702 Smart Account. Complete the upgrade in your wallet before checking sponsorship again.";
  if (entryPoint === undefined) return "Checking the attached paymaster’s EntryPoint…";
  if (entryPoint.toLowerCase() !== BASE_ENTRYPOINT_V07.toLowerCase())
    return "This account requires the Base EntryPoint v0.7 paymaster. Verify the attached paymaster.";
  if (check.status === "wrong-chain")
    return "Switch your wallet to Base Mainnet to check sponsorship support.";
  if (check.status === "error")
    return `Wallet sponsorship check failed${check.error?.code !== null && check.error?.code !== undefined ? ` (${check.error.code})` : ""}: ${check.error?.message ?? "request failed"}. Retry the check. No paid fallback will be submitted.`;
  if (check.status !== "supported")
    return "Your wallet responded without advertising Base paymaster-service support. Wallet batching alone does not enable sponsorship. No paid fallback will be submitted.";
  return null;
}

export async function submitWalletSponsoredBatch(
  wallet: WalletClient,
  sender: Address,
  paymaster: Address,
  calls: SponsoredCall[],
  origin: string
): Promise<PendingSponsoredBatch> {
  const check = await inspectWalletSponsorship(wallet, sender);
  if (check.status === "error")
    throw new Error(`Wallet sponsorship check failed: ${check.error?.message}`);
  if (check.status !== "supported")
    throw new Error("Wallet-managed sponsorship is not supported on Base.");
  if (!calls.length || calls.some((call) => call.value !== 0n))
    throw new Error("Only eligible ERC-20 operations with zero native value can be sponsored.");
  const url = new URL("/api/paymaster/service", origin);
  if (url.protocol !== "https:" && url.hostname !== "127.0.0.1" && url.hostname !== "localhost")
    throw new Error("Use the secure Lumsian sponsorship page.");
  const batch = await wallet.sendCalls({
    account: sender,
    chain: base,
    calls,
    forceAtomic: true,
    experimental_fallback: false,
    capabilities: { paymasterService: { url: url.href, context: { paymaster }, optional: false } },
  });
  return { id: batch.id, sender, paymaster };
}

// The wallet may choose a different paymaster. Confirm the reward from Base receipts instead of
// treating an accepted wallet request as proof of Lumsian sponsorship or payment.
export async function confirmWalletSponsoredBatch(
  wallet: WalletClient,
  client: Pick<PublicClient, "getTransactionReceipt">,
  batch: PendingSponsoredBatch
) {
  const result = await wallet.waitForCallsStatus({
    id: batch.id,
    timeout: 60_000,
    throwOnFailure: true,
  });
  if (result.status !== "success" || !result.receipts?.length)
    throw new Error(
      "Operation confirmation is unavailable. Check the submitted batch before retrying."
    );
  const hashes = [...new Set(result.receipts.map((r) => r.transactionHash))];
  let reward = 0n;
  for (const hash of hashes) {
    const receipt = await client.getTransactionReceipt({ hash });
    if (receipt.status !== "success")
      throw new Error("Operation reverted. Check its receipt before submitting another operation.");
    const logs = parseEventLogs({
      abi: rewardAbi,
      eventName: "RewardPaid",
      logs: receipt.logs.filter(
        (log) => log.address.toLowerCase() === batch.paymaster.toLowerCase()
      ),
    });
    reward += logs
      .filter((log) => log.args.smartAccount.toLowerCase() === batch.sender.toLowerCase())
      .reduce((sum, log) => sum + log.args.amount, 0n);
  }
  const transactionHash = hashes.at(-1);
  if (!transactionHash) throw new Error("Missing transaction receipt.");
  return { transactionHash, reward, sponsored: reward > 0n };
}
