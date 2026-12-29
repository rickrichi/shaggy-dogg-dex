import { useCallback, useEffect, useState } from "react";

import { ARB_API_URL, ARB_PRIVATE_API } from "@/config/crypto-arb";

export interface LiveAccount {
  configured: boolean;
  mode: "live" | "paper";
  endpointVerified?: boolean;
  endpoint?: string;
  inventoryVerified: boolean;
  tradingEnabled?: boolean;
  updatedAt: number;
  totalUsdEst: number;
  cash: number;
  buyingPower: number;
  free: Record<string, number>;
  total: Record<string, number>;
  breakdown?: Array<{ asset: string; free: number; reserved: number; usdValue: number | null }>;
  makerFee?: number;
  takerFee?: number;
  cryptoTier?: number;
  feeSource?: string;
  underlyingVenue?: string;
  error?: string;
  unpricedAssets?: string[];
}

export function useLiveAccounts() {
  const [accounts, setAccounts] = useState<Partial<Record<"alpaca" | "kraken", LiveAccount>>>({});
  const [connected, setConnected] = useState(false);
  const [now, setNow] = useState(Date.now);

  /** Reads both accounts now; resolves to the ones that answered. */
  const refresh = useCallback(async () => {
    // Accounts live only in the local crypto-arb backend; the public site has none to ask.
    if (!ARB_PRIVATE_API) return {};
    const results = await Promise.allSettled(
      (["alpaca", "kraken"] as const).map(async (venue) => {
        const response = await fetch(`${ARB_API_URL}/api/${venue}/account`, {
          signal: AbortSignal.timeout(15000),
        });
        if (!response.ok) throw new Error("Account refresh failed");
        return [venue, (await response.json()) as LiveAccount] as const;
      })
    );
    const answered: Partial<Record<"alpaca" | "kraken", LiveAccount>> = {};
    for (const result of results) {
      if (result.status === "fulfilled") answered[result.value[0]] = result.value[1];
    }
    setAccounts((previous) => ({ ...previous, ...answered }));
    return answered;
  }, []);

  useEffect(() => {
    if (!ARB_PRIVATE_API) return;
    const source = new EventSource(`${ARB_API_URL}/api/accounts/stream`);
    source.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data) as { accounts?: typeof accounts; mode?: string };
        if (data.mode === "live" && data.accounts) {
          setAccounts(data.accounts);
          setConnected(true);
        }
      } catch {
        setConnected(false);
      }
    };
    source.onerror = () => setConnected(false);
    const clock = window.setInterval(() => setNow(Date.now()), 1000);
    return () => {
      source.close();
      window.clearInterval(clock);
    };
  }, []);

  const account = (venue: "alpaca" | "kraken") => {
    const value = accounts[venue];
    if (!value) return null;
    const stale = !value.updatedAt || now - value.updatedAt > 30000;
    return {
      ...value,
      configured: value.configured && value.mode === "live" && !stale,
      error:
        value.mode === "paper"
          ? "Alpaca paper account: unavailable for live cross-venue trading"
          : stale
            ? "Balance update is stale; reconnecting"
            : value.error,
    };
  };

  return { alpacaAccount: account("alpaca"), krakenAccount: account("kraken"), connected, refresh };
}
