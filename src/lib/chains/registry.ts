import { useQuery } from "@tanstack/react-query";
import { z } from "zod";

export function isPublicRegistryUrl(value: string): boolean {
  if (value.length > 2048 || /[\s${}<>]/.test(value)) return false;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.hash &&
      (!url.port || url.port === "443") &&
      host.includes(".") &&
      !host.includes(":") &&
      !/^[\d.]+$/.test(host) &&
      !/(?:^|\.)(?:localhost|local|internal|home|lan|test|invalid|example|onion)$/.test(host)
    );
  } catch {
    return false;
  }
}

const publicUrl = z.string().refine((value) => isPublicRegistryUrl(value));
const rpcSchema = z.object({
  url: publicUrl,
  tracking: z.enum(["none", "limited", "yes", "unspecified"]),
  verifiedAt: z.iso.datetime(),
  height: z.string().regex(/^\d+$/),
});
export const chainSchema = z.object({
  chainId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  name: z.string().min(1).max(200),
  shortName: z.string().max(100),
  nativeCurrency: z.object({
    name: z.string().min(1).max(100),
    symbol: z.string().min(1).max(100),
    decimals: z.number().int().min(0).max(255),
  }),
  rpc: z.array(rpcSchema).min(1).max(1000),
  explorers: z.array(z.object({ name: z.string().min(1).max(200), url: publicUrl })).max(100),
  infoURL: publicUrl.nullable(),
  isTestnet: z.boolean(),
  tvl: z.number().finite().nonnegative().nullable(),
});
const registrySchema = z
  .object({
    version: z.literal(1),
    generatedAt: z.iso.datetime(),
    sourceUpdatedAt: z.iso.datetime(),
    tvlUpdatedAt: z.iso.datetime().nullable(),
    sources: z.array(z.string()).max(20),
    reachability: z.object({
      checkedAt: z.iso.datetime(),
      catalogChains: z.number().int().nonnegative(),
      reachableChains: z.number().int().nonnegative(),
      checkedEndpoints: z.number().int().nonnegative(),
    }),
    chains: z.array(chainSchema).min(1).max(50000),
  })
  .refine(
    (snapshot) =>
      new Set(snapshot.chains.map((chain) => chain.chainId)).size === snapshot.chains.length,
    {
      message: "Duplicate chain IDs in registry",
    }
  )
  .refine(
    (snapshot) =>
      snapshot.reachability.reachableChains === snapshot.chains.length &&
      snapshot.reachability.catalogChains >= snapshot.chains.length &&
      snapshot.reachability.checkedEndpoints >=
        snapshot.chains.reduce((sum, chain) => sum + chain.rpc.length, 0),
    { message: "Invalid reachability totals" }
  );

export type Chain = z.infer<typeof chainSchema>;
export type ChainRegistry = z.infer<typeof registrySchema>;
export type NetworkFilter = "all" | "mainnet" | "testnet";

export function parseChainRegistry(value: unknown): ChainRegistry {
  const parsed = registrySchema.safeParse(value);
  if (!parsed.success) throw new Error("The chain registry is invalid. Please try again later.");
  return parsed.data;
}

export function useChainRegistry() {
  return useQuery({
    queryKey: ["chain-registry", 1],
    queryFn: async ({ signal }) => {
      const response = await fetch("/data/rpcs.json", { signal, credentials: "same-origin" });
      if (!response.ok) throw new Error("The chain registry could not be loaded.");
      const value: unknown = await response.json();
      return parseChainRegistry(value);
    },
    staleTime: 60 * 60 * 1000,
    gcTime: 2 * 60 * 60 * 1000,
    retry: 1,
  });
}

export function filterChains(chains: Chain[], search: string, network: NetworkFilter): Chain[] {
  const term = search.trim().toLowerCase();
  return chains.filter(
    (chain) =>
      (network === "all" || chain.isTestnet === (network === "testnet")) &&
      (!term ||
        `${chain.name} ${chain.shortName} ${chain.nativeCurrency.symbol} ${chain.chainId}`
          .toLowerCase()
          .includes(term))
  );
}

export function httpsRpcs(chain: Chain) {
  return chain.rpc.filter((rpc) => isPublicRegistryUrl(rpc.url));
}

export function preferredRpc(chain: Chain): string | null {
  const rpcs = httpsRpcs(chain);
  return (rpcs.find((rpc) => rpc.tracking === "none") ?? rpcs[0])?.url ?? null;
}

export function networkStats(chains: Chain[]) {
  const mainnets = chains.filter((chain) => !chain.isTestnet);
  const tracked = mainnets.filter((chain) => chain.tvl !== null && chain.tvl > 0);
  return {
    mainnets: mainnets.length,
    testnets: chains.length - mainnets.length,
    tracked: tracked.length,
    totalTvl: tracked.reduce((sum, chain) => sum + (chain.tvl ?? 0), 0),
    topChains: [...tracked].sort((a, b) => (b.tvl ?? 0) - (a.tvl ?? 0)).slice(0, 12),
  };
}

export function formatTvl(value: number | null): string {
  return value === null
    ? "Not tracked"
    : new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
        notation: "compact",
        maximumFractionDigits: 2,
      }).format(value);
}

export function snapshotDate(value: string): string {
  return new Date(value).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}
