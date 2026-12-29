import { METAMASK_7702_DELEGATOR_ON_BASE, SIMPLE_7702_ACCOUNT_ON_BASE } from "./client";

/** The code an EIP-7702 delegation leaves on a wallet: 0xef0100 followed by the implementation. */
const designator = (implementation: string) => `0xef0100${implementation.slice(2).toLowerCase()}`;

export const METAMASK_DESIGNATOR = designator(METAMASK_7702_DELEGATOR_ON_BASE);
const SIMPLE_7702_DESIGNATOR = designator(SIMPLE_7702_ACCOUNT_ON_BASE);

export const SPONSORSHIP_UNAVAILABLE =
  "Website-signed sponsored operations are unavailable for this account.";

/** Restrictions on the legacy website-signed flow; wallet-managed sponsorship is checked separately. */
export const SPONSORSHIP_UNAVAILABLE_REASONS = `${SPONSORSHIP_UNAVAILABLE} MetaMask refuses to sign the operation its Smart Account needs when a website asks, the site cannot turn other browser wallets into a smart account, and Simple 7702 accounts use an EntryPoint the MRWD reward paymaster does not support.`;

/**
 * Why a wallet cannot complete a sponsored operation through the site, or null when it can.
 *
 * These restrictions apply to the legacy website-signed UserOperation flow. The supported
 * wallet-managed path uses EIP-5792 / ERC-7677 without requesting the restricted signature.
 * See wallet-sponsorship.ts for its live capability and EntryPoint checks.
 */
export function sponsoredAccountProblem(code: string | null | undefined): string | null {
  const walletCode = code?.toLowerCase();
  if (!walletCode || walletCode === "0x") {
    return `${SPONSORSHIP_UNAVAILABLE} Sponsorship needs a smart account, and the site cannot turn a browser wallet into one.`;
  }
  if (walletCode === METAMASK_DESIGNATOR) {
    return `${SPONSORSHIP_UNAVAILABLE} MetaMask refuses to sign the operation its Smart Account needs when a website asks, so a sponsored operation cannot complete.`;
  }
  if (walletCode === SIMPLE_7702_DESIGNATOR) {
    return `${SPONSORSHIP_UNAVAILABLE} This wallet is a Simple 7702 smart account, which uses ERC-4337 EntryPoint v0.8, and the MRWD reward paymaster runs on v0.7.`;
  }
  return `${SPONSORSHIP_UNAVAILABLE} This wallet is delegated to a smart account implementation the reward paymaster does not support.`;
}
