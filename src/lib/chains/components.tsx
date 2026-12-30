import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { AlertTriangle, ArrowUpRight, Check, Code2, Copy, Loader2, Network } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

import { type Chain, type ChainRegistry, snapshotDate } from "./registry";

export function DexSupportedBadge() {
  return (
    <Badge variant="outline" className="border-emerald-200 bg-emerald-50 text-emerald-800">
      DEX trading
    </Badge>
  );
}

export function CopyUrlButton({
  value,
  label = "Copy URL",
  ariaLabel,
}: {
  value: string;
  label?: string;
  ariaLabel?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  async function handleCopy() {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard unavailable");
      }
      await navigator.clipboard.writeText(value);
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Could not copy to clipboard.");
    }
  }

  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      aria-label={ariaLabel ?? `${label}: ${value}`}
      onClick={() => void handleCopy()}
    >
      {copied ? (
        <>
          <Check className="mr-1.5 size-3.5 text-emerald-600" />
          Copied
        </>
      ) : (
        <>
          <Copy className="mr-1.5 size-3.5" />
          {label}
        </>
      )}
    </Button>
  );
}

type SnippetKind = "curl" | "ethers" | "viem";

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function buildRpcSnippet(kind: SnippetKind, chain: Chain, rpcUrl: string): string {
  const quotedUrl = JSON.stringify(rpcUrl);
  if (kind === "curl") {
    return [
      `curl ${shellSingleQuote(rpcUrl)} \\`,
      `  -X POST -H "Content-Type: application/json" \\`,
      `  -d '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}'`,
    ].join("\n");
  }
  if (kind === "ethers") {
    return [
      `import { JsonRpcProvider } from "ethers";`,
      ``,
      `const provider = new JsonRpcProvider(${quotedUrl}, ${chain.chainId});`,
      `const blockNumber = await provider.getBlockNumber();`,
      `console.log(blockNumber);`,
    ].join("\n");
  }
  return [
    `import { createPublicClient, http } from "viem";`,
    ``,
    `const client = createPublicClient({`,
    `  transport: http(${quotedUrl}),`,
    `});`,
    ``,
    `const blockNumber = await client.getBlockNumber();`,
    `console.log(blockNumber);`,
  ].join("\n");
}

const SNIPPET_TABS: ReadonlyArray<{ id: SnippetKind; label: string }> = [
  { id: "curl", label: "curl" },
  { id: "ethers", label: "ethers v6" },
  { id: "viem", label: "viem" },
];

export function RpcSnippets({ chain, rpcUrl }: { chain: Chain; rpcUrl: string }) {
  const [tab, setTab] = useState<SnippetKind>("curl");
  const code = buildRpcSnippet(tab, chain, rpcUrl);
  const activeTab = SNIPPET_TABS.find((item) => item.id === tab) ?? SNIPPET_TABS[0]!;

  return (
    <section
      aria-labelledby="snippets-heading"
      className="overflow-hidden rounded-xl border border-purple-100 bg-white/95"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 p-5">
        <div>
          <h2
            id="snippets-heading"
            className="flex items-center gap-2 text-lg font-bold text-slate-950"
          >
            <Code2 className="size-4 text-purple-700" />
            Developer quickstart
          </h2>
          <p className="mt-1 text-xs text-slate-600">
            Pre-filled with your selected verified HTTPS RPC for {chain.name} (chain ID{" "}
            {chain.chainId}).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="tablist"
            aria-label="RPC code snippet language"
            className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5"
          >
            {SNIPPET_TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                onClick={() => setTab(item.id)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  tab === item.id
                    ? "bg-white text-purple-800 shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
          <CopyUrlButton
            value={code}
            label="Copy snippet"
            ariaLabel={`Copy ${activeTab.label} snippet`}
          />
        </div>
      </div>
      <div role="tabpanel" className="bg-slate-950 p-4 sm:p-5">
        <pre className="overflow-x-auto font-mono text-xs leading-relaxed text-slate-100">
          <code>{code}</code>
        </pre>
      </div>
    </section>
  );
}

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
