import { ARB_PRIVATE_API } from "@/config/crypto-arb";

import type { LiveAccount } from "@/hooks/useLiveAccounts";

const STATUS_URL = "https://api.kraken.com/0/public/SystemStatus";
/** Kraken's own words for the modes in which it does not take every order. */
const LIMITED: Record<string, string> = {
  maintenance: "down for maintenance",
  cancel_only: "only accepting cancellations",
  post_only: "only accepting post-only orders",
  limit_only: "only accepting limit orders",
};

type Accounts = Partial<Record<"alpaca" | "kraken", LiveAccount>>;

export interface KrakenCheck {
  tone: "ok" | "warn" | "error";
  message: string;
}

/** Kraken's public status, read straight from Kraken. Throws when it cannot be read. */
async function systemStatus(): Promise<string> {
  const response = await fetch(STATUS_URL, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`Kraken answered ${response.status}`);
  const body = (await response.json()) as { error?: string[]; result?: { status?: string } };
  if (body.error?.length || !body.result?.status) throw new Error("Kraken gave no status");
  return body.result.status;
}

/**
 * Checks Kraken's API and, where the local crypto-arb desk is available, the account behind the
 * read-only key. The public site has no access to any account, and says so.
 */
export async function verifyKraken(refreshAccounts: () => Promise<Accounts>): Promise<KrakenCheck> {
  const [status, accounts] = await Promise.allSettled([
    systemStatus(),
    ARB_PRIVATE_API ? refreshAccounts() : Promise.resolve<Accounts>({}),
  ]);
  if (status.status === "rejected") {
    return { tone: "error", message: "Kraken's API could not be reached. Try again in a moment." };
  }
  const online = status.value === "online";
  const api = `Kraken's API is ${online ? "online" : (LIMITED[status.value] ?? status.value)}.`;
  if (!ARB_PRIVATE_API) {
    return {
      tone: online ? "ok" : "warn",
      message: `${api} Your Kraken account is checked only in the desktop app, where your key is kept.`,
    };
  }
  const account = accounts.status === "fulfilled" ? accounts.value.kraken : undefined;
  if (!account) {
    return { tone: "error", message: `${api} The local arbitrage desk did not answer.` };
  }
  if (!account.configured || account.mode !== "live") {
    return { tone: "warn", message: `${api} ${account.error ?? "No Kraken key is set up yet."}` };
  }
  return { tone: online ? "ok" : "warn", message: `${api} Your account key works.` };
}
