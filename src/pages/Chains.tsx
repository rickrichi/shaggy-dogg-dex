import { useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { ArrowLeftRight, ArrowUpRight, ChevronLeft, ChevronRight, Search } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isSwapChain } from "@/config/contracts";
import { useAddEthereumChain } from "@/hooks/useAddEthereumChain";
import {
  ChainPageHeader,
  DexSupportedBadge,
  RegistryStatus,
  SnapshotNote,
} from "@/lib/chains/components";
import {
  filterChains,
  formatTvl,
  type NetworkFilter,
  preferredRpc,
  snapshotDate,
  useChainRegistry,
} from "@/lib/chains/registry";

const PAGE_SIZE = 24;

export default function Chains() {
  const query = useChainRegistry();
  const [search, setSearch] = useState("");
  const [network, setNetwork] = useState<NetworkFilter>("mainnet");
  const [dexOnly, setDexOnly] = useState(false);
  const [page, setPage] = useState(1);
  const wallet = useAddEthereumChain();
  const filtered = useMemo(() => {
    const base = filterChains(query.data?.chains ?? [], search, network);
    return dexOnly ? base.filter((chain) => isSwapChain(chain.chainId)) : base;
  }, [query.data, search, network, dexOnly]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const rows = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  if (!query.data)
    return (
      <RegistryStatus
        pending={query.isPending}
        error={query.error}
        retry={() => void query.refetch()}
      />
    );
  return (
    <div className="space-y-6">
      <ChainPageHeader />
      <div className="rounded-xl border border-purple-100 bg-white/95 shadow-sm">
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 p-4 sm:p-5">
          <div className="relative min-w-0 flex-1 basis-64">
            <Search className="pointer-events-none absolute left-3 top-3 size-4 text-slate-500" />
            <Input
              aria-label="Search networks by name, symbol, or chain ID"
              placeholder="Search name, currency, or chain ID"
              className="pl-9"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(1);
              }}
            />
          </div>
          <label className="flex items-center gap-2 text-sm text-slate-600">
            Network
            <select
              className="h-10 rounded-md border border-slate-200 bg-white px-3 text-slate-900"
              value={network}
              onChange={(event) => {
                setNetwork(event.target.value as NetworkFilter);
                setPage(1);
              }}
            >
              <option value="mainnet">Mainnets</option>
              <option value="testnet">Testnets</option>
              <option value="all">All networks</option>
            </select>
          </label>
          <Button
            type="button"
            variant={dexOnly ? "default" : "outline"}
            size="sm"
            aria-pressed={dexOnly}
            className={
              dexOnly
                ? "h-10 bg-emerald-700 text-white hover:bg-emerald-800"
                : "h-10 border-emerald-200 text-emerald-800 hover:bg-emerald-50"
            }
            onClick={() => {
              setDexOnly((value) => !value);
              setPage(1);
            }}
          >
            <ArrowLeftRight className="mr-1.5 size-3.5" />
            DEX supported
          </Button>
        </div>
        <div
          className="flex flex-wrap justify-between gap-2 px-5 py-3 text-xs text-slate-600"
          role="status"
        >
          <span>{filtered.length.toLocaleString()} reachable networks found</span>
          <span>
            Verified {snapshotDate(query.data.reachability.checkedAt)} (UTC). Privacy labels are
            reported by the registry.
          </span>
        </div>
        {wallet.error && (
          <p role="alert" className="mx-5 mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
            {wallet.error}
          </p>
        )}
        {rows.length === 0 ? (
          <div className="px-5 py-16 text-center">
            <h2 className="font-semibold text-slate-900">No matching networks</h2>
            <p className="mt-2 text-sm text-slate-600">
              Try another name, currency, chain ID, or network filter.
            </p>
            <Button
              variant="link"
              onClick={() => {
                setSearch("");
                setNetwork("all");
                setDexOnly(false);
                setPage(1);
              }}
            >
              Clear filters
            </Button>
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {rows.map((chain) => {
              const rpc = preferredRpc(chain);
              const dexSupported = isSwapChain(chain.chainId);
              const isActive = wallet.isConnected && wallet.currentChainId === chain.chainId;
              const isBusy = wallet.pendingChainId !== null || wallet.switchingChainId !== null;
              return (
                <li
                  key={chain.chainId}
                  className="grid gap-3 px-5 py-4 transition-colors hover:bg-purple-50/40 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        className="inline-flex min-w-0 max-w-full items-center gap-1 font-semibold text-slate-950 hover:text-purple-700 hover:underline"
                        to={`/chains/${chain.chainId}`}
                      >
                        <span className="min-w-0 break-words">{chain.name}</span>
                        <ArrowUpRight className="size-3.5 shrink-0 text-purple-500" />
                      </Link>
                      {dexSupported && <DexSupportedBadge />}
                      {chain.isTestnet && (
                        <Badge variant="outline" className="border-amber-200 text-amber-800">
                          Testnet
                        </Badge>
                      )}
                      {isActive && (
                        <Badge variant="secondary" className="bg-blue-50 text-blue-800">
                          Active
                        </Badge>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-slate-600">
                      <span className="font-mono">ID {chain.chainId}</span>
                      <span className="mx-2 text-slate-300">/</span>
                      {chain.nativeCurrency.symbol}
                      <span className="mx-2 text-slate-300">/</span>
                      {chain.rpc.length} {chain.rpc.length === 1 ? "RPC" : "RPCs"}
                      {!chain.isTestnet && chain.tvl !== null && (
                        <>
                          <span className="mx-2 text-slate-300">/</span>
                          {formatTvl(chain.tvl)} TVL
                        </>
                      )}
                    </p>
                    <p
                      className="mt-2 truncate font-mono text-[11px] text-slate-500"
                      title={rpc ?? undefined}
                    >
                      Wallet RPC: {rpc ?? "No public HTTPS RPC available"}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                    {dexSupported && (
                      <>
                        <Button
                          asChild
                          size="sm"
                          className="bg-gradient-to-r from-purple-600 to-pink-600 text-white hover:from-purple-700 hover:to-pink-700"
                        >
                          <Link to="/swap">
                            <ArrowLeftRight className="mr-1.5 size-3.5" />
                            Trade on DEX
                          </Link>
                        </Button>
                        {!isActive && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="border-emerald-200 text-emerald-800 hover:bg-emerald-50"
                            disabled={isBusy}
                            onClick={() => void wallet.switchNetwork(chain.chainId, chain.name)}
                          >
                            {wallet.switchingChainId === chain.chainId
                              ? "Switching…"
                              : "Switch network"}
                          </Button>
                        )}
                      </>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      className="w-full border-purple-200 text-purple-800 sm:w-auto"
                      disabled={!rpc || isBusy}
                      onClick={() => void wallet.addChain(chain, rpc)}
                    >
                      {wallet.pendingChainId === chain.chainId ? "Check wallet…" : "Add to wallet"}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        <div className="flex items-center justify-between gap-3 border-t border-slate-100 p-4">
          <p className="text-xs text-slate-600">
            Page {currentPage} of {pageCount}
          </p>
          <div className="flex gap-2">
            <Button
              aria-label="Previous page"
              variant="outline"
              size="sm"
              disabled={currentPage === 1}
              onClick={() => setPage(currentPage - 1)}
            >
              <ChevronLeft className="size-4" />
              <span className="ml-1 hidden sm:inline">Previous</span>
            </Button>
            <Button
              aria-label="Next page"
              variant="outline"
              size="sm"
              disabled={currentPage === pageCount}
              onClick={() => setPage(currentPage + 1)}
            >
              <span className="mr-1 hidden sm:inline">Next</span>
              <ChevronRight className="size-4" />
            </Button>
          </div>
        </div>
      </div>
      <SnapshotNote registry={query.data} />
    </div>
  );
}
