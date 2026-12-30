import { Link } from "react-router-dom";

import { AlertTriangle, ArrowUpRight, Loader2, Network } from "lucide-react";

import { Button } from "@/components/ui/button";

import { type ChainRegistry, snapshotDate } from "./registry";

export function RegistryStatus({
  pending,
  error,
  retry,
}: {
  pending: boolean;
  error: Error | null;
  retry: () => void;
}) {
  return (
    <div
      role={error ? "alert" : "status"}
      className="rounded-xl border border-purple-100 bg-white/90 p-8 text-center"
    >
      {pending ? (
        <Loader2 className="mx-auto mb-3 size-7 animate-spin text-purple-600" />
      ) : (
        <AlertTriangle className="mx-auto mb-3 size-7 text-amber-600" />
      )}
      <h1 className="text-xl font-bold text-slate-950">
        {pending ? "Loading chain directory…" : "Chain directory unavailable"}
      </h1>
      {error && (
        <>
          <p className="mt-2 text-sm text-slate-600">{error.message}</p>
          <Button className="mt-4" variant="outline" onClick={retry}>
            Try again
          </Button>
        </>
      )}
    </div>
  );
}

export function ChainPageHeader({ dashboard = false }: { dashboard?: boolean }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <p className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-purple-700">
          <Network className="size-4" />
          Network explorer
        </p>
        <h1 className="text-3xl font-bold tracking-tight text-slate-950 sm:text-4xl">
          {dashboard ? "A view across chains" : "Find your next network"}
        </h1>
        <p className="mt-3 max-w-2xl text-sm leading-relaxed text-slate-600">
          {dashboard
            ? "Compare reachable network coverage and mainnet value locked in the snapshot."
            : "Explore reachable EVM networks, inspect verified public RPCs, and add a network to your wallet."}
        </p>
      </div>
      <Button asChild variant="outline" className="border-purple-200 bg-white/90">
        <Link to={dashboard ? "/chains" : "/chains/dashboard"}>
          {dashboard ? "Browse networks" : "Network dashboard"}
          <ArrowUpRight className="ml-2 size-4" />
        </Link>
      </Button>
    </div>
  );
}

export function SnapshotNote({ registry }: { registry: ChainRegistry }) {
  const old = Date.now() - new Date(registry.sourceUpdatedAt).getTime() > 30 * 24 * 60 * 60 * 1000;
  return (
    <div className="space-y-2 text-xs leading-relaxed">
      <p className="text-slate-600">
        {registry.reachability.reachableChains.toLocaleString()} reachable networks from{" "}
        {registry.reachability.catalogChains.toLocaleString()} catalog entries. RPCs verified{" "}
        {snapshotDate(registry.reachability.checkedAt)} (UTC) using chain ID, block height and a
        block timestamp within 24 hours. Availability may change. Adding a network to your wallet
        does not enable trading support in this DEX.
      </p>
      <p className="text-slate-500">
        Registry data: DefiLlama Chainlist, chainid.network and DefiLlama TVL.{" "}
        <a
          href="/data/chainlist-LICENSE.txt"
          target="_blank"
          rel="noreferrer"
          className="underline underline-offset-2"
        >
          Chainlist license
        </a>
      </p>
      <p className={old ? "text-amber-800" : "text-slate-600"}>
        Registry snapshot: {snapshotDate(registry.sourceUpdatedAt)} (UTC).
        {old
          ? " This snapshot is over 30 days old; network details may have changed."
          : " Network details may change after this date."}{" "}
        TVL{" "}
        {registry.tvlUpdatedAt
          ? `as of ${snapshotDate(registry.tvlUpdatedAt)} (UTC)`
          : "timestamp unavailable"}
        ; values are not live.
      </p>
    </div>
  );
}
