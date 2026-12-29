import { useCallback, useEffect, useRef, useState } from "react";

import { ARB_LIVE_API_URL, ARB_PRIVATE_API } from "@/config/crypto-arb";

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

export function useLiveAccounts(enabled = true) {
  const [accounts, setAccounts] = useState<Partial<Record<"alpaca" | "kraken", LiveAccount>>>({});
  const [connected, setConnected] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const epoch = useRef(0);

  /** Reads both accounts now; resolves to the ones that answered. */
  const refresh = useCallback(async () => {
    if (!enabled) return {};
    const generation = epoch.current;
    if (!ARB_PRIVATE_API) {
      try {
        const status = await fetch(`${ARB_LIVE_API_URL}/status`, {
          credentials: "same-origin",
          cache: "no-store",
          signal: AbortSignal.timeout(15_000),
        });
        if (generation !== epoch.current) return {};
        if (status.status === 401 || status.status === 403) {
          epoch.current++;
          setAccounts({});
          setConnected(false);
          setConnectionError("Sign in with your owner wallet to connect live accounts.");
          return {};
        }
        const data = (await status.json()) as { connected?: boolean };
        if (!status.ok || data.connected !== true) {
          setConnected(false);
          setConnectionError(
            "Your private live desk is offline. Start its website bridge on your PC."
          );
          return {};
        }
      } catch {
        if (generation === epoch.current) {
          setConnected(false);
          setConnectionError("The private account connection did not answer.");
        }
        return {};
      }
    }
    const results = await Promise.allSettled(
      (["alpaca", "kraken"] as const).map(async (venue) => {
        const response = await fetch(`${ARB_LIVE_API_URL}/api/${venue}/account`, {
          credentials: "same-origin",
          cache: "no-store",
          signal: AbortSignal.timeout(45000),
        });
        if (!response.ok)
          throw Object.assign(new Error("Account refresh failed"), { status: response.status });
        return [venue, (await response.json()) as LiveAccount] as const;
      })
    );
    const answered: Partial<Record<"alpaca" | "kraken", LiveAccount>> = {};
    if (generation !== epoch.current) return answered;
    if (
      results.some(
        (result) =>
          result.status === "rejected" &&
          [401, 403].includes((result.reason as { status?: number })?.status ?? 0)
      )
    ) {
      epoch.current++;
      setAccounts({});
      setConnected(false);
      setConnectionError("Sign in with your owner wallet to connect live accounts.");
      return answered;
    }
    for (const result of results) {
      if (result.status === "fulfilled") answered[result.value[0]] = result.value[1];
    }
    setAccounts((previous) => ({ ...previous, ...answered }));
    if (!ARB_PRIVATE_API) {
      setConnected(Object.keys(answered).length > 0);
      setConnectionError(
        Object.keys(answered).length ? null : "The private live desk did not return account data."
      );
    }
    return answered;
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    const clock = window.setInterval(() => setNow(Date.now()), 1000);
    if (!ARB_PRIVATE_API) {
      let stopped = false;
      let timer: number | undefined;
      const poll = async () => {
        const result = await refresh();
        if (!stopped)
          timer = window.setTimeout(
            () => {
              void poll();
            },
            Object.keys(result).length ? 5000 : 15000
          );
      };
      const focus = () => {
        void refresh();
      };
      void poll();
      window.addEventListener("focus", focus);
      return () => {
        stopped = true;
        epoch.current++;
        window.clearTimeout(timer);
        window.clearInterval(clock);
        window.removeEventListener("focus", focus);
      };
    }
    const source = new EventSource(`${ARB_LIVE_API_URL}/api/accounts/stream`);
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
    return () => {
      source.close();
      window.clearInterval(clock);
    };
  }, [refresh, enabled]);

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

  return {
    alpacaAccount: account("alpaca"),
    krakenAccount: account("kraken"),
    connected,
    connectionError,
    refresh,
  };
}
