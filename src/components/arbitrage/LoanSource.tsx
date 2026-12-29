import { useEffect, useRef, useState } from "react";

import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { type Address, parseAbi, type PublicClient } from "viem";

import { Button } from "@/components/ui/button";
import { type LoanPool, routerLoanPool } from "@/lib/amm/loan-pool";

const ADMIN_ABI = parseAbi(["function admin() view returns (address)"]);

interface LoanSourceProps {
  chain: {
    readonly id: number;
    readonly name: string;
    readonly aavePool: Address;
    readonly morphoPool: Address;
    readonly client: Pick<PublicClient, "getCode" | "readContract">;
  };
  router: Address;
  account: Address | undefined;
  /** Asks the wallet to point the router at `pool`; resolves once that is confirmed. */
  onSwitch: (pool: LoanPool) => Promise<void>;
}

/** Which pool the flash router borrows from, and, for its admin, the switch between the two. */
export function LoanSource({ chain, router, account, onSwitch }: LoanSourceProps) {
  const [switching, setSwitching] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const q = useQuery({
    queryKey: ["loan-source", chain.id, router],
    refetchInterval: 60_000,
    queryFn: async () => {
      const [pool, admin, code] = await Promise.all([
        routerLoanPool(chain.client, router, chain),
        chain.client
          .readContract({ address: router, abi: ADMIN_ABI, functionName: "admin" })
          .catch(() => null),
        chain.client.getCode({ address: chain.morphoPool }).catch(() => undefined),
      ]);
      return { pool, admin, freeReady: !!code && code !== "0x" };
    },
  });
  if (!q.data) return null;
  const { pool, admin, freeReady } = q.data;
  const free = pool.lender === "Morpho";
  const isAdmin = !!account && admin?.toLowerCase() === account.toLowerCase();
  const next: LoanPool = free
    ? { address: chain.aavePool, lender: "Aave" }
    : { address: chain.morphoPool, lender: "Morpho" };
  const change = async () => {
    setSwitching(true);
    try {
      await onSwitch(next);
      await q.refetch();
    } finally {
      if (mounted.current) setSwitching(false);
    }
  };
  return (
    <div className="space-y-2 text-[11px] leading-relaxed text-gray-700" data-testid="loan-source">
      <p>
        <strong>
          Loans come from {free ? "Morpho: no fee." : "Aave: it charges its flash fee."}
        </strong>{" "}
        {free
          ? "Aave can lend more on some chains."
          : freeReady
            ? "Morpho lends the same coins without a fee."
            : null}
      </p>
      {isAdmin && (free || freeReady) ? (
        <Button
          type="button"
          variant={free ? "outline" : "default"}
          size="sm"
          disabled={switching}
          onClick={() => void change()}
          className="h-auto min-h-9 w-full whitespace-normal py-2"
        >
          {switching ? (
            <>
              <Loader2 className="mr-2 size-3.5 animate-spin" />
              Approve the change in your wallet...
            </>
          ) : free ? (
            "Use Aave loans instead"
          ) : (
            "Switch this router to free loans"
          )}
        </Button>
      ) : null}
    </div>
  );
}
