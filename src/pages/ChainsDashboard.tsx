import { Link } from "react-router-dom";

import { ArrowLeftRight, ArrowUpRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { isSwapChain } from "@/config/contracts";
import {
  ChainPageHeader,
  DexSupportedBadge,
  RegistryStatus,
  SnapshotNote,
} from "@/lib/chains/components";
import { formatTvl, networkStats, useChainRegistry } from "@/lib/chains/registry";

export default function ChainsDashboard() {
  const query = useChainRegistry();
  if (!query.data)
    return (
      <RegistryStatus
        pending={query.isPending}
        error={query.error}
        retry={() => void query.refetch()}
      />
    );
  const stats = networkStats(query.data.chains);
  const largest = stats.topChains[0]?.tvl ?? 1;
  return (
    <div className="space-y-6">
      <ChainPageHeader dashboard />
      <dl className="grid grid-cols-2 divide-x divide-slate-100 overflow-hidden rounded-xl border border-purple-100 bg-white/95 sm:grid-cols-4">
        {[
          ["Reachable mainnets", stats.mainnets.toLocaleString()],
          ["Reachable testnets", stats.testnets.toLocaleString()],
          ["TVL tracked mainnets", stats.tracked.toLocaleString()],
          ["Mainnet TVL", formatTvl(stats.totalTvl)],
        ].map(([label, value]) => (
          <div className="p-4 sm:p-6" key={label}>
            <dt className="text-xs leading-relaxed text-slate-600">{label}</dt>
            <dd className="mt-2 text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <section
        className="rounded-xl border border-purple-100 bg-white/95 p-5 sm:p-6"
        aria-labelledby="top-chains-title"
      >
        <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="top-chains-title" className="text-lg font-bold text-slate-950">
              Where value is locked
            </h2>
            <p className="mt-1 text-xs text-slate-600">Top 12 mainnets by reported TVL · USD</p>
          </div>
          <span className="text-xs text-purple-700">Snapshot comparison</span>
        </div>
        {stats.topChains.length === 0 ? (
          <p className="py-10 text-center text-sm text-slate-600">
            No mainnet TVL is available in this snapshot.
          </p>
        ) : (
          <ol className="space-y-5">
            {stats.topChains.map((chain, index) => {
              const dexSupported = isSwapChain(chain.chainId);
              return (
                <li key={chain.chainId}>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-3 text-sm">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <Link
                        to={`/chains/${chain.chainId}`}
                        className="inline-flex min-w-0 items-center gap-2 font-medium text-slate-900 hover:text-purple-700 hover:underline"
                      >
                        <span className="w-5 shrink-0 font-mono text-xs text-slate-400">
                          {String(index + 1).padStart(2, "0")}
                        </span>
                        <span className="truncate">{chain.name}</span>
                        <ArrowUpRight className="size-3 shrink-0" />
                      </Link>
                      {dexSupported && <DexSupportedBadge />}
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      {dexSupported && (
                        <Button
                          asChild
                          size="sm"
                          variant="ghost"
                          className="h-6 px-2 text-xs text-purple-700 hover:bg-purple-50"
                        >
                          <Link to="/swap">
                            <ArrowLeftRight className="mr-1 size-3" />
                            Trade
                          </Link>
                        </Button>
                      )}
                      <span className="font-mono text-xs text-slate-700">
                        {formatTvl(chain.tvl)}
                      </span>
                    </div>
                  </div>
                  <div className="ml-7 h-2 overflow-hidden rounded-sm bg-slate-100">
                    <div
                      className="h-full rounded-sm bg-purple-600"
                      style={{ width: `${((chain.tvl ?? 0) / largest) * 100}%` }}
                    />
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </section>
      <p className="text-xs leading-relaxed text-slate-600">
        Totals cover reachable mainnets with positive reported TVL. Reachable testnets are counted
        separately and never inherit mainnet TVL. Missing TVL means untracked; it does not imply a
        network has no activity.
      </p>
      <SnapshotNote registry={query.data} />
    </div>
  );
}
