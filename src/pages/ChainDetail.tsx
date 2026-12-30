import { useState } from "react";
import { Link, useParams } from "react-router-dom";

import { useMutation } from "@tanstack/react-query";
import { ArrowLeft, ArrowLeftRight, Check, ExternalLink, Loader2 } from "lucide-react";
import { z } from "zod";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { isSwapChain } from "@/config/contracts";
import { useAddEthereumChain } from "@/hooks/useAddEthereumChain";
import {
  CopyUrlButton,
  DexSupportedBadge,
  RegistryStatus,
  RpcSnippets,
  SnapshotNote,
} from "@/lib/chains/components";
import {
  type Chain,
  formatTvl,
  httpsRpcs,
  preferredRpc,
  snapshotDate,
  useChainRegistry,
} from "@/lib/chains/registry";

const probeSchema = z.object({
  url: z.string(),
  ok: z.boolean(),
  height: z.string().regex(/^\d+$/).nullable(),
  latencyMs: z.number().nonnegative().nullable(),
  checkedAt: z.iso.datetime(),
  error: z.string().nullable(),
});
type Probe = z.infer<typeof probeSchema>;

function RpcProbe({ chainId, url }: { chainId: number; url: string }) {
  const probe = useMutation({
    mutationFn: async (): Promise<Probe> => {
      const response = await fetch("/api/chains/probe", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chainId, url }),
        signal: AbortSignal.timeout(10000),
      });
      let value: unknown;
      try {
        value = await response.json();
      } catch {
        throw new Error(
          "Live RPC checks are unavailable in this environment. Try the web app or check that the API is running."
        );
      }
      if (!response.ok) {
        const message =
          value && typeof value === "object" && "error" in value && typeof value.error === "string"
            ? value.error
            : "RPC probe is unavailable. Try again later.";
        throw new Error(message);
      }
      const result = probeSchema.safeParse(value);
      if (!result.success || result.data.url !== url)
        throw new Error("The probe returned an invalid response.");
      return result.data;
    },
  });
  if (!url.startsWith("https:"))
    return <span className="text-xs text-slate-500">HTTPS probes only</span>;
  return (
    <div className="space-y-2">
      <Button size="sm" variant="outline" disabled={probe.isPending} onClick={() => probe.mutate()}>
        {probe.isPending && <Loader2 className="mr-2 size-3 animate-spin" />}
        {probe.isPending ? "Checking…" : "Check RPC"}
      </Button>
      <div aria-live="polite" className="max-w-64 text-xs leading-relaxed">
        {probe.error && <p className="text-amber-800">{probe.error.message}</p>}
        {probe.data && (
          <>
            <p className={probe.data.ok ? "text-emerald-800" : "text-amber-800"}>
              {probe.data.ok
                ? `Block ${probe.data.height ?? "unknown"} · ${probe.data.latencyMs ?? "—"} ms server latency`
                : (probe.data.error ?? "RPC unavailable")}
            </p>
            <p className="mt-1 text-slate-500">
              Checked {new Date(probe.data.checkedAt).toLocaleTimeString()}
            </p>
          </>
        )}
      </div>
    </div>
  );
}

const trackingLabels = {
  none: "No tracking reported",
  limited: "Limited tracking reported",
  yes: "Tracking reported",
  unspecified: "Privacy unspecified",
};

function ChainContent({ chain }: { chain: Chain }) {
  const wallet = useAddEthereumChain();
  const [selected, setSelected] = useState<string | null>(preferredRpc(chain));
  const [limit, setLimit] = useState(20);
  const rpcs = httpsRpcs(chain);
  const dexSupported = isSwapChain(chain.chainId);
  const isActive = wallet.isConnected && wallet.currentChainId === chain.chainId;
  const isBusy = wallet.pendingChainId !== null || wallet.switchingChainId !== null;
  return (
    <div className="space-y-6">
      <Link
        className="inline-flex items-center gap-2 text-sm font-medium text-purple-700 hover:underline"
        to="/chains"
      >
        <ArrowLeft className="size-4" />
        All networks
      </Link>
      <div className="grid gap-6 rounded-xl border border-purple-100 bg-white/95 p-5 sm:p-7 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              variant="outline"
              className={
                chain.isTestnet
                  ? "border-amber-200 text-amber-800"
                  : "border-purple-200 text-purple-700"
              }
            >
              {chain.isTestnet ? "Testnet" : "Mainnet"}
            </Badge>
            {dexSupported && <DexSupportedBadge />}
            {isActive && (
              <Badge variant="secondary" className="bg-blue-50 text-blue-800">
                Active in wallet
              </Badge>
            )}
          </div>
          <h1 className="mt-3 break-words text-3xl font-bold tracking-tight text-slate-950">
            {chain.name}
          </h1>
          <p className="mt-5 text-xs uppercase tracking-widest text-slate-500">Chain ID</p>
          <p className="mt-1 break-all font-mono text-4xl font-semibold tracking-tight text-purple-800 sm:text-5xl">
            {chain.chainId}
          </p>
          <dl className="mt-6 flex flex-wrap gap-x-10 gap-y-3 text-sm">
            <div>
              <dt className="text-xs text-slate-500">Native currency</dt>
              <dd className="mt-1 font-medium text-slate-900">
                {chain.nativeCurrency.name} ({chain.nativeCurrency.symbol})
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Decimals</dt>
              <dd className="mt-1 font-mono text-slate-900">{chain.nativeCurrency.decimals}</dd>
            </div>
            {!chain.isTestnet && (
              <div>
                <dt className="text-xs text-slate-500">Snapshot TVL</dt>
                <dd className="mt-1 font-medium text-slate-900">{formatTvl(chain.tvl)}</dd>
              </div>
            )}
          </dl>
          {chain.infoURL && (
            <a
              href={chain.infoURL}
              target="_blank"
              rel="noreferrer"
              className="mt-5 inline-flex items-center gap-1 text-sm text-purple-700 underline underline-offset-2"
            >
              Network website
              <ExternalLink className="size-3" />
            </a>
          )}
        </div>
        <div className="flex flex-col justify-between gap-4 border-t border-purple-100 pt-5 lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0">
          {dexSupported && (
            <div className="space-y-2 border-b border-purple-100 pb-4">
              <h2 className="font-semibold text-slate-900">DEX quick actions</h2>
              <p className="text-xs leading-relaxed text-slate-600">
                {chain.name} is supported on Shaggy Mutt DEX.
              </p>
              <div className="flex flex-col gap-2 pt-1">
                <Button
                  asChild
                  className="bg-gradient-to-r from-purple-600 to-pink-600 text-white hover:from-purple-700 hover:to-pink-700"
                >
                  <Link to="/swap">
                    <ArrowLeftRight className="mr-1.5 size-4" />
                    Trade on DEX
                  </Link>
                </Button>
                {!isActive && (
                  <Button
                    variant="outline"
                    className="border-emerald-200 text-emerald-800 hover:bg-emerald-50"
                    disabled={isBusy}
                    onClick={() => void wallet.switchNetwork(chain.chainId, chain.name)}
                  >
                    {wallet.switchingChainId === chain.chainId ? "Switching…" : "Switch network"}
                  </Button>
                )}
              </div>
            </div>
          )}
          <div className="flex flex-col">
            <h2 className="font-semibold text-slate-900">Add this network</h2>
            <p className="mt-2 text-xs leading-relaxed text-slate-600">
              Choose one HTTPS RPC below. Your connected wallet will ask you to review the network
              details.
            </p>
            <p className="my-3 break-all font-mono text-[11px] text-slate-600">
              {selected ?? "No HTTPS RPC is available."}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                className="flex-1"
                disabled={!selected || isBusy}
                onClick={() => void wallet.addChain(chain, selected)}
              >
                {wallet.pendingChainId !== null ? "Check wallet…" : "Add to wallet"}
              </Button>
              {selected && <CopyUrlButton value={selected} label="Copy RPC" />}
            </div>
            {wallet.error && (
              <p role="alert" className="mt-3 text-xs text-amber-800">
                {wallet.error}
              </p>
            )}
          </div>
        </div>
      </div>
      <section
        aria-labelledby="rpc-heading"
        className="overflow-hidden rounded-xl border border-purple-100 bg-white/95"
      >
        <div className="border-b border-slate-100 p-5">
          <h2 id="rpc-heading" className="text-lg font-bold text-slate-950">
            Verified RPC endpoints{" "}
            <span className="ml-1 text-sm font-normal text-slate-500">({chain.rpc.length})</span>
          </h2>
          <p className="mt-2 text-xs leading-relaxed text-slate-600">
            Privacy labels come from the source registry and are not independently verified. Checks
            measure server-to-RPC latency and verify the chain ID; your connection may differ.
          </p>
        </div>
        {chain.rpc.length === 0 ? (
          <p className="p-8 text-center text-sm text-slate-600">
            No public RPC endpoints are listed for this network.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {chain.rpc.slice(0, limit).map((rpc) => (
              <li key={rpc.url} className="flex flex-wrap items-start justify-between gap-4 p-5">
                <div className="min-w-0 flex-1 basis-64">
                  <p className="break-all font-mono text-xs leading-relaxed text-slate-900">
                    {rpc.url}
                  </p>
                  <p className="mt-2 text-xs text-slate-500">{trackingLabels[rpc.tracking]}</p>
                  <p className="mt-1 text-xs text-slate-500">
                    RPC verified {snapshotDate(rpc.verifiedAt)} (UTC) · block {rpc.height}
                  </p>
                  {rpcs.some((https) => https.url === rpc.url) && (
                    <label className="mt-3 inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-purple-800">
                      <input
                        type="radio"
                        name="wallet-rpc"
                        checked={selected === rpc.url}
                        onChange={() => setSelected(rpc.url)}
                        className="accent-purple-700"
                      />
                      Use in wallet{selected === rpc.url && <Check className="size-3" />}
                    </label>
                  )}
                </div>
                <div className="flex flex-wrap items-start gap-2">
                  <CopyUrlButton value={rpc.url} />
                  <RpcProbe chainId={chain.chainId} url={rpc.url} />
                </div>
              </li>
            ))}
          </ul>
        )}
        {chain.rpc.length > limit && (
          <div className="border-t border-slate-100 p-4">
            <Button variant="outline" onClick={() => setLimit(limit + 20)}>
              Show more RPCs ({chain.rpc.length - limit} remaining)
            </Button>
          </div>
        )}
      </section>
      {selected && <RpcSnippets chain={chain} rpcUrl={selected} />}
      <section
        className="rounded-xl border border-purple-100 bg-white/95 p-5"
        aria-labelledby="explorer-heading"
      >
        <h2 id="explorer-heading" className="text-lg font-bold text-slate-950">
          Block explorers
        </h2>
        {chain.explorers.length ? (
          <ul className="mt-4 space-y-3">
            {chain.explorers.map((explorer) => (
              <li key={explorer.url} className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <a
                    className="inline-flex max-w-full items-center gap-2 text-sm font-medium text-purple-700 underline underline-offset-2"
                    href={explorer.url}
                    rel="noreferrer"
                    target="_blank"
                  >
                    <span className="break-all">{explorer.name}</span>
                    <ExternalLink className="size-3 shrink-0" />
                  </a>
                  <p className="mt-1 break-all font-mono text-xs text-slate-500">{explorer.url}</p>
                </div>
                <CopyUrlButton value={explorer.url} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-slate-600">No block explorers are listed.</p>
        )}
      </section>
    </div>
  );
}

export default function ChainDetail() {
  const { chain: chainParam } = useParams();
  const query = useChainRegistry();
  if (!query.data)
    return (
      <RegistryStatus
        pending={query.isPending}
        error={query.error}
        retry={() => void query.refetch()}
      />
    );
  const chain = /^\d+$/.test(chainParam ?? "")
    ? query.data.chains.find((item) => String(item.chainId) === chainParam)
    : undefined;
  if (!chain)
    return (
      <div className="rounded-xl border border-purple-100 bg-white/95 p-8 text-center">
        <h1 className="text-2xl font-bold text-slate-950">Network not found</h1>
        <p className="mt-2 text-sm text-slate-600">
          This chain ID is not present in the registry snapshot.
        </p>
        <Button asChild variant="outline" className="mt-4">
          <Link to="/chains">Browse networks</Link>
        </Button>
      </div>
    );
  return (
    <div className="space-y-6">
      <ChainContent key={chain.chainId} chain={chain} />
      <SnapshotNote registry={query.data} />
    </div>
  );
}
