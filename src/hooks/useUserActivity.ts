import { useCallback, useEffect, useRef, useState } from "react";

import { useAccount } from "wagmi";

import { type ActivitySnapshot, loadUserActivity, summarizeActivity } from "@/lib/activity";
import { JOURNEY_EVENT } from "@/lib/liquidity-journey";

export type { AlchemyTransferCategory, TransactionStatus, UserTransaction } from "@/lib/activity";

const EMPTY: ActivitySnapshot = { transactions: [], warnings: [], scannedChains: 0 };

export function useUserActivity() {
  const { address, isConnected } = useAccount();
  const owner = isConnected ? (address?.toLowerCase() ?? "") : "";
  const scope = useRef(owner);
  scope.current = owner;
  const request = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const [state, setState] = useState<{
    owner: string;
    snapshot: ActivitySnapshot;
    loading: boolean;
    error: string | null;
  }>({
    owner: "",
    snapshot: EMPTY,
    loading: false,
    error: null,
  });
  const refresh = useCallback(async () => {
    controller.current?.abort();
    const generation = ++request.current;
    if (!owner) {
      setState({ owner, snapshot: EMPTY, loading: false, error: null });
      return;
    }
    const abort = new AbortController();
    controller.current = abort;
    const current = () =>
      !abort.signal.aborted && request.current === generation && scope.current === owner;
    setState((previous) => ({
      owner,
      snapshot: previous.owner === owner ? previous.snapshot : EMPTY,
      loading: true,
      error: null,
    }));
    try {
      const snapshot = await loadUserActivity(owner, { signal: abort.signal });
      if (current()) setState({ owner, snapshot, loading: false, error: null });
    } catch (error: unknown) {
      if (current())
        setState({
          owner,
          snapshot: EMPTY,
          loading: false,
          error: error instanceof Error ? error.message : "Activity could not be loaded.",
        });
    }
  }, [owner]);

  useEffect(() => {
    void refresh();
    const updated = () => {
      void refresh();
    };
    window.addEventListener(JOURNEY_EVENT, updated);
    window.addEventListener("storage", updated);
    return () => {
      controller.current?.abort();
      ++request.current;
      window.removeEventListener(JOURNEY_EVENT, updated);
      window.removeEventListener("storage", updated);
    };
  }, [refresh]);

  const visible =
    state.owner === owner
      ? state
      : { owner, snapshot: EMPTY, loading: Boolean(owner), error: null };
  const pending = visible.snapshot.transactions.some((tx) => tx.status === "pending");
  useEffect(() => {
    if (!pending) return;
    const interval = window.setInterval(() => {
      void refresh();
    }, 15_000);
    return () => window.clearInterval(interval);
  }, [pending, refresh]);

  const stats = summarizeActivity(visible.snapshot.transactions);
  return {
    transactions: visible.snapshot.transactions,
    stats,
    warnings: visible.snapshot.warnings,
    scannedChains: visible.snapshot.scannedChains,
    loading: visible.loading,
    error: visible.error,
    refresh,
  };
}
