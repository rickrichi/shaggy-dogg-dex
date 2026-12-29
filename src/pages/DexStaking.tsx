import { useEffect, useMemo, useRef, useState } from "react";

import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CircleDollarSign,
  ExternalLink,
  GitBranch,
  Import,
  Layers3,
  Loader2,
  RefreshCw,
  Route,
  Search,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { type Address, formatUnits, getAddress, isAddress } from "viem";
import { useAccount, useChainId, usePublicClient, useSwitchChain } from "wagmi";

import { DexPoolPlanner } from "@/components/DexPoolPlanner";
import { LaunchpadNav } from "@/components/launchpad/LaunchpadNav";
import { MrwdLpStakerPanel } from "@/components/MrwdLpStakerPanel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { WalletConnect } from "@/components/WalletConnect";
import {
  aerodromeDepositUrl,
  BASE_DEX_VENUES,
  hasRewardProgram,
  poolPlannerForVenue,
  rewardProgramFor,
  USDC_ADDRESS,
  WETH_ADDRESS,
} from "@/config/dex-venues";
import { BASE_MAINNET_TOKENS } from "@/config/tokens";
import {
  type PoolCheckState,
  type QuoteTarget,
  useDexPoolMatrix,
} from "@/hooks/useDexPoolMatrix";
import { useStakedPortfolio } from "@/hooks/useStakedPortfolio";
import { projectTokensFor } from "@/lib/launchpad/storage";
import { cn } from "@/lib/utils";

type QuoteMode = "both" | "WETH" | "USDC";

const FEATURED_BASE_SYMBOLS = [
  "ETH",
  "USDC",
  "SD",
  "MRWD",
  "LUCK",
  "AERO",
  "cbBTC",
  "BRETT",
  "DEGEN",
] as const;

const ERC20_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ type: "address" }],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "symbol",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "string" }],
  },
  {
    type: "function",
    name: "name",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "string" }],
  },
  {
    type: "function",
    name: "decimals",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint8" }],
  },
] as const;
interface WalletToken {
  id: string;
  address: Address;
  poolAddress: Address;
  symbol: string;
  name: string;
  decimals: number;
  balance: bigint;
  native?: boolean;
  featured?: boolean;
  stakedIn?: string[];
  tradeNote?: string | undefined;
}
interface PortfolioTokens {
  tokens: WalletToken[];
  failedChecks: number;
}

export const isValidImportedTokenMetadata = (
  symbol: string,
  name: string,
  decimals: number,
) =>
  Boolean(symbol.trim()) &&
  symbol.length <= 24 &&
  Boolean(name.trim()) &&
  name.length <= 80 &&
  decimals <= 36;

export const reconcileSelectedTokenId = (
  selectedId: string | undefined,
  ids: readonly string[],
) => (selectedId && ids.includes(selectedId) ? selectedId : ids[0]);

const tone: Record<PoolCheckState | "loading", string> = {
  live: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-300",
  inactive:
    "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-300",
  missing:
    "border-slate-200 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300",
  unsupported:
    "border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400",
  error:
    "border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/60 dark:text-red-300",
  partial:
    "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-300",
  loading:
    "border-indigo-200 bg-indigo-50 text-indigo-800 dark:border-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-300",
};
const label: Record<PoolCheckState | "loading", string> = {
  live: "Active liquidity",
  inactive: "No active liquidity",
  partial: "Partial result",
  missing: "No direct pool",
  unsupported: "Check unsupported",
  error: "RPC check failed",
  loading: "Checking on-chain",
};
const short = (address: Address) =>
  `${address.slice(0, 6)}…${address.slice(-4)}`;

export default function DexStaking() {
  const { address, isConnected } = useAccount();
  const chainId = useChainId();
  const client = usePublicClient({ chainId: 8453 });
  const { switchChain } = useSwitchChain();
  const [imports, setImports] = useState<WalletToken[]>([]);
  const [importAddress, setImportAddress] = useState("");
  const [importError, setImportError] = useState("");
  const [importPending, setImportPending] = useState(false);
  const importSequence = useRef(0);
  const [selectedId, setSelectedId] = useState<string>();
  const [selectedVenue, setSelectedVenue] = useState("Uniswap V3");
  const [quoteMode, setQuoteMode] = useState<QuoteMode>("both");
  const [search, setSearch] = useState("");
  const detailRef = useRef<HTMLElement>(null);
  const portfolio = useQuery({
    queryKey: ["base-liquidity-token-balances", address],
    enabled: Boolean(address && client),
    queryFn: async (): Promise<PortfolioTokens> => {
      if (!address || !client) return { tokens: [], failedChecks: 0 };
      const configured = BASE_MAINNET_TOKENS.filter(
        (token) => token.kind === "erc20",
      );
      const balances = await client.multicall({
        allowFailure: true,
        contracts: configured.map((token) => ({
          address: token.address,
          abi: ERC20_ABI,
          functionName: "balanceOf" as const,
          args: [address],
        })),
      });
      const failedChecks = balances.filter(
        (result) => result.status === "failure",
      ).length;
      const erc20s = configured.flatMap((token, i) => {
        const result = balances[i];
        const balance = result?.status === "success" ? result.result : 0n;
        return balance > 0n
          ? [
              {
                id: `erc20:${token.address.toLowerCase()}`,
                address: token.address,
                poolAddress: token.address,
                symbol: token.symbol,
                name: token.name,
                decimals: token.decimals,
                balance,
              },
            ]
          : [];
      });
      let eth: bigint | undefined;
      try {
        eth = await client.getBalance({ address });
      } catch {
        eth = undefined;
      }
      return {
        tokens: [
          ...(eth && eth > 0n
            ? [
                {
                  id: "native:eth",
                  address: WETH_ADDRESS,
                  poolAddress: WETH_ADDRESS,
                  symbol: "ETH",
                  name: "Ether (checked as WETH)",
                  decimals: 18,
                  balance: eth,
                  native: true,
                },
              ]
            : []),
          ...erc20s,
        ],
        failedChecks: failedChecks + (eth === undefined ? 1 : 0),
      };
    },
  });
  const staked = useStakedPortfolio(address);
  const tokens = useMemo(() => {
    const map = new Map<string, WalletToken>();
    for (const token of [...(portfolio.data?.tokens ?? []), ...imports])
      map.set(token.id, token);
    for (const token of staked.data?.tokens ?? []) {
      const id = `erc20:${token.address.toLowerCase()}`;
      const held = map.get(id);
      map.set(
        id,
        held
          ? { ...held, stakedIn: token.sources }
          : {
              id,
              address: token.address,
              poolAddress: token.address,
              symbol: token.symbol,
              name: token.name,
              decimals: token.decimals,
              balance: 0n,
              stakedIn: token.sources,
            },
      );
    }
    for (const token of projectTokensFor(address)) {
      const id = `erc20:${token.tokenAddress.toLowerCase()}`;
      const held = map.get(id);
      map.set(
        id,
        held
          ? { ...held, tradeNote: token.tradeNote }
          : {
              id,
              address: token.tokenAddress,
              poolAddress: token.tokenAddress,
              symbol: token.tokenSymbol,
              name: token.tokenName,
              decimals: token.decimals,
              balance: 0n,
              stakedIn: ["Your project"],
              tradeNote: token.tradeNote,
            },
      );
    }
    // Always include featured Base tokens so users can inspect direct pools
    // even before connecting a wallet or for tokens they don't currently hold.
    for (const sym of FEATURED_BASE_SYMBOLS) {
      const cfg = BASE_MAINNET_TOKENS.find(
        (t) => t.symbol.toUpperCase() === sym.toUpperCase(),
      );
      if (!cfg) continue;
      if (cfg.kind === "native") {
        if (!map.has("native:eth")) {
          map.set("native:eth", {
            id: "native:eth",
            address: WETH_ADDRESS,
            poolAddress: WETH_ADDRESS,
            symbol: "ETH",
            name: "Ether (checked as WETH)",
            decimals: 18,
            balance: 0n,
            native: true,
            featured: true,
          });
        }
      } else {
        const id = `erc20:${cfg.address.toLowerCase()}`;
        if (!map.has(id)) {
          map.set(id, {
            id,
            address: cfg.address,
            poolAddress: cfg.address,
            symbol: cfg.symbol,
            name: cfg.name,
            decimals: cfg.decimals,
            balance: 0n,
            featured: true,
          });
        }
      }
    }
    return [...map.values()];
  }, [address, imports, portfolio.data, staked.data]);
  useEffect(() => {
    setImports([]);
    setSelectedId(undefined);
    setImportError("");
    setImportPending(false);
    importSequence.current += 1;
  }, [address]);
  useEffect(() => {
    const reconciled = reconcileSelectedTokenId(
      selectedId,
      tokens.map((token) => token.id),
    );
    if (reconciled !== selectedId) setSelectedId(reconciled);
  }, [selectedId, tokens]);
  const selectedToken = tokens.find((token) => token.id === selectedId);
  const queryToken = selectedToken?.poolAddress;
  const isWethToken =
    queryToken?.toLowerCase() === WETH_ADDRESS.toLowerCase();
  const isUsdcToken =
    queryToken?.toLowerCase() === USDC_ADDRESS.toLowerCase();
  const effectiveQuoteMode: QuoteMode = isWethToken
    ? "USDC"
    : isUsdcToken
      ? "WETH"
      : quoteMode;
  const quoteTargets = useMemo<readonly QuoteTarget[]>(() => {
    if (effectiveQuoteMode === "WETH") {
      return [{ address: WETH_ADDRESS, symbol: "WETH" }];
    }
    if (effectiveQuoteMode === "USDC") {
      return [{ address: USDC_ADDRESS, symbol: "USDC" }];
    }
    return [
      { address: WETH_ADDRESS, symbol: "WETH" },
      { address: USDC_ADDRESS, symbol: "USDC" },
    ];
  }, [effectiveQuoteMode]);
  const quoteDisplayLabel =
    effectiveQuoteMode === "both"
      ? "WETH & USDC"
      : effectiveQuoteMode;
  const primaryQuote =
    effectiveQuoteMode === "USDC" ? USDC_ADDRESS : WETH_ADDRESS;
  const primaryQuoteSymbol =
    primaryQuote === USDC_ADDRESS ? "USDC" : "WETH";
  const matrix = useDexPoolMatrix(queryToken, quoteTargets);
  const selectedResult = matrix.data?.find(
    (result) => result.venue.name === selectedVenue,
  );
  const state = matrix.isLoading
    ? "loading"
    : (selectedResult?.state ?? "unsupported");
  const poolPlanner = poolPlannerForVenue(selectedVenue);
  const rewardProgram = rewardProgramFor(
    selectedVenue,
    selectedResult?.pools.map((pool) => pool.address) ?? [],
  );
  const importToken = async () => {
    setImportError("");
    if (!address || !client)
      return setImportError("Connect a wallet before importing a token.");
    if (!isAddress(importAddress))
      return setImportError("Enter a valid Base ERC-20 contract address.");
    const tokenAddress = getAddress(importAddress);
    if (
      tokens.some(
        (token) =>
          !token.native &&
          token.address.toLowerCase() === tokenAddress.toLowerCase(),
      )
    )
      return setImportError("That token is already in your selector.");
    const requestAccount = address.toLowerCase();
    const sequence = ++importSequence.current;
    setImportPending(true);
    try {
      const code = await client.getCode({ address: tokenAddress });
      if (!code || code === "0x")
        return setImportError(
          "No contract code was found at this Base address.",
        );
      const [symbol, name, decimals, balance] = await Promise.all([
        client.readContract({
          address: tokenAddress,
          abi: ERC20_ABI,
          functionName: "symbol",
        }),
        client.readContract({
          address: tokenAddress,
          abi: ERC20_ABI,
          functionName: "name",
        }),
        client.readContract({
          address: tokenAddress,
          abi: ERC20_ABI,
          functionName: "decimals",
        }),
        client.readContract({
          address: tokenAddress,
          abi: ERC20_ABI,
          functionName: "balanceOf",
          args: [address],
        }),
      ]);
      if (
        sequence !== importSequence.current ||
        address.toLowerCase() !== requestAccount
      )
        return;
      if (!isValidImportedTokenMetadata(symbol, name, decimals))
        throw new Error("invalid metadata");
      const id = `erc20:${tokenAddress.toLowerCase()}`;
      setImports((current) =>
        current.some((token) => token.id === id)
          ? current
          : [
              ...current,
              {
                id,
                address: tokenAddress,
                poolAddress: tokenAddress,
                symbol: symbol.trim(),
                name: name.trim(),
                decimals,
                balance,
              },
            ],
      );
      setSelectedId(id);
      setImportAddress("");
    } catch {
      if (sequence === importSequence.current)
        setImportError("This contract did not return valid ERC-20 metadata.");
    } finally {
      if (sequence === importSequence.current) setImportPending(false);
    }
  };
  const blocked = !isConnected || chainId !== 8453;
  const filtered = tokens.filter((token) =>
    `${token.symbol} ${token.name} ${token.address}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  const balanceFailures = portfolio.data?.failedChecks ?? 0;
  const selectVenue = (name: string) => {
    setSelectedVenue(name);
    if (window.matchMedia?.("(max-width: 639px)").matches)
      requestAnimationFrame(() =>
        detailRef.current?.scrollIntoView({ behavior: "smooth" }),
      );
  };
  const failedVenues =
    matrix.data?.filter(
      (result) => result.state === "error" || result.state === "partial",
    ).length ?? 0;
  const checkedLabel = matrix.dataUpdatedAt
    ? `${failedVenues === BASE_DEX_VENUES.length ? "Check failed" : failedVenues ? "Partial check" : "Checked"} · ${new Date(matrix.dataUpdatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
    : "Awaiting check";
  const activePools =
    matrix.data
      ?.flatMap((result) => result.pools)
      .filter((pool) => pool.liquidity === "active").length ?? 0;
  const inactivePools =
    matrix.data
      ?.flatMap((result) => result.pools)
      .filter((pool) => pool.liquidity === "inactive").length ?? 0;
  return (
    <main className="min-h-[calc(100vh-80px)] space-y-6 p-4 duration-500 animate-in fade-in md:p-8">
      <LaunchpadNav />
      <header className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-6 dark:border-slate-800 md:flex-row md:items-end">
        <div>
          <div className="mb-2 flex gap-2">
            <Badge className="border-indigo-200 bg-indigo-50 text-indigo-800">
              Base Mainnet
            </Badge>
            <Badge
              variant="outline"
              className={
                failedVenues
                  ? "border-amber-200 bg-amber-50 text-amber-800"
                  : "border-emerald-200 bg-emerald-50 text-emerald-800"
              }
            >
              {checkedLabel}
            </Badge>
          </div>
          <h1 className="text-3xl font-black tracking-tight md:text-4xl">
            Portfolio Liquidity{" "}
            <span className="text-indigo-600">&amp; Rewards</span>
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-slate-600 dark:text-slate-300">
            Inspect direct pools for any token you hold or have staked. Pool
            existence and reward verification are separate.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => matrix.refetch()}
          disabled={!queryToken || matrix.isFetching}
        >
          <RefreshCw
            className={cn("mr-2 size-4", matrix.isFetching && "animate-spin")}
          />
          Refresh pools
        </Button>
      </header>
      {blocked && (
        <section className="border border-indigo-200 bg-indigo-50 p-6 dark:border-indigo-900 dark:bg-indigo-950/40">
          <div className="flex gap-3">
            <Wallet className="size-5 text-indigo-600" />
            <div>
              <h2 className="font-black">
                {!isConnected ? "Connect your wallet" : "Switch to Base"}
              </h2>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                {!isConnected
                  ? "Connect to load your Base balances and stakes, or browse featured Base tokens and direct WETH & USDC pools below."
                  : "This explorer reads Base factories. Switch networks to manage Base positions, or browse direct pools below."}
              </p>
              <div className="mt-4">
                {!isConnected ? (
                  <WalletConnect />
                ) : (
                  <Button onClick={() => switchChain({ chainId: 8453 })}>
                    Switch to Base
                  </Button>
                )}
              </div>
            </div>
          </div>
        </section>
      )}
      <section
        aria-label="Wallet token command bar"
        className="border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-950"
      >
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs font-semibold text-slate-500">
            {isConnected && address
              ? `Connected wallet · ${short(address)}`
              : "Public explorer mode · Featured Base tokens"}
          </p>
          <div
            role="group"
            aria-label="Quote asset filter"
            className="flex flex-wrap items-center gap-1.5 text-xs"
          >
            <span className="mr-1 font-bold uppercase tracking-wider text-slate-500">
              Direct quote:
            </span>
            {(
              [
                ["both", "WETH + USDC"],
                ["WETH", "WETH only"],
                ["USDC", "USDC only"],
              ] as const
            ).map(([mode, modeLabel]) => {
              const disabled =
                (isWethToken && mode !== "USDC") ||
                (isUsdcToken && mode !== "WETH");
              const active = effectiveQuoteMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  disabled={disabled}
                  aria-pressed={active}
                  onClick={() => setQuoteMode(mode)}
                  className={cn(
                    "border px-2.5 py-1 font-bold transition focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:cursor-not-allowed disabled:opacity-45",
                    active
                      ? "border-indigo-600 bg-indigo-600 text-white"
                      : "border-slate-200 bg-slate-50 text-slate-700 hover:border-indigo-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300",
                  )}
                >
                  {modeLabel}
                </button>
              );
            })}
          </div>
        </div>
        <div className="grid min-w-0 gap-5 lg:grid-cols-[1.2fr_1fr]">
          <div className="min-w-0">
            <label
              htmlFor="token-search"
              className="text-xs font-black uppercase tracking-[.16em] text-indigo-600"
            >
              {isConnected ? "Portfolio & featured tokens" : "Featured Base tokens"}
            </label>
            <div className="relative mt-2">
              <Search className="absolute left-3 top-3 size-4 text-slate-400" />
              <Input
                id="token-search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search symbol, name, or address"
                className="pl-9"
              />
            </div>
            {portfolio.isLoading ? (
              <p className="mt-3 flex gap-2 text-sm text-slate-500">
                <Loader2 className="size-4 animate-spin" />
                Loading positive balances…
              </p>
            ) : portfolio.isError ? (
              <div className="mt-3 flex items-center gap-2 text-sm text-red-700">
                <span>Could not load wallet balances.</span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => portfolio.refetch()}
                >
                  Retry
                </Button>
              </div>
            ) : null}
            {filtered.length ? (
              <div className="mt-3 flex flex-wrap gap-2">
                {filtered.map((token) => (
                  <button
                    key={token.id}
                    type="button"
                    aria-pressed={selectedId === token.id}
                    onClick={() => setSelectedId(token.id)}
                    className={cn(
                      "border px-3 py-2 text-left focus-visible:ring-2 focus-visible:ring-indigo-500",
                      selectedId === token.id
                        ? "border-indigo-600 bg-indigo-50 dark:bg-indigo-950/50"
                        : "border-slate-200 dark:border-slate-700",
                    )}
                  >
                    <b className="block max-w-36 truncate text-sm">
                      {token.symbol}
                    </b>
                    <span className="block text-[11px] text-slate-500">
                      {token.balance > 0n || !token.featured
                        ? Number(
                            formatUnits(token.balance, token.decimals),
                          ).toLocaleString(undefined, {
                            maximumSignificantDigits: 6,
                          })
                        : "Base token"}
                    </span>
                    {token.stakedIn && (
                      <span className="block text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
                        {token.stakedIn.join(" · ")}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            ) : search ? (
              <div className="mt-3 flex items-center gap-2 text-sm text-slate-500">
                <span>No tokens match your search.</span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setSearch("")}
                >
                  Clear search
                </Button>
              </div>
            ) : (
              <p className="mt-3 text-sm text-slate-500">
                {portfolio.data?.failedChecks
                  ? "Some balances could not be checked. Retry before concluding this wallet is empty."
                  : "No supported balances or stakes found. Import a Base ERC-20."}
              </p>
            )}
            {staked.isError && (
              <div className="mt-3 flex items-center gap-2 text-sm text-red-700">
                <span>Could not load your staked tokens.</span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => staked.refetch()}
                >
                  Retry
                </Button>
              </div>
            )}
            {staked.data?.incomplete && (
              <p
                role="status"
                className="mt-3 text-xs font-semibold text-amber-900 dark:text-amber-200"
              >
                Some staking reads failed, so this list may be incomplete.
              </p>
            )}
            {!portfolio.isLoading &&
              !portfolio.isError &&
              balanceFailures > 0 && (
                <div
                  role="status"
                  className="mt-3 flex flex-wrap items-center gap-2 border border-amber-200 bg-amber-50 p-2 text-xs font-semibold text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
                >
                  <span>
                    {balanceFailures} balance{" "}
                    {balanceFailures === 1 ? "read" : "reads"} failed.
                    Successful holdings are shown, but this list may be
                    incomplete.
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => portfolio.refetch()}
                    disabled={portfolio.isFetching}
                  >
                    <RefreshCw
                      className={cn(
                        "mr-1 size-3",
                        portfolio.isFetching && "animate-spin",
                      )}
                    />
                    Retry balances
                  </Button>
                </div>
              )}
          </div>
          <div className="min-w-0 border-slate-200 lg:border-l lg:pl-5 dark:border-slate-800">
            <label
              htmlFor="custom-token"
              className="text-xs font-black uppercase tracking-[.16em]"
            >
              Import custom token
            </label>
            <div className="mt-2 flex gap-2">
              <Input
                id="custom-token"
                value={importAddress}
                onChange={(e) => setImportAddress(e.target.value)}
                placeholder="0x… ERC-20 address"
                aria-invalid={Boolean(importError)}
                aria-describedby={
                  importError ? "custom-token-error" : undefined
                }
              />
              <Button
                onClick={importToken}
                disabled={!importAddress || importPending}
              >
                {importPending ? (
                  <Loader2 className="mr-2 size-4 animate-spin" />
                ) : (
                  <Import className="mr-2 size-4" />
                )}
                {importPending ? "Checking" : "Import"}
              </Button>
            </div>
            {importError && (
              <p
                id="custom-token-error"
                role="alert"
                className="mt-2 text-xs font-semibold text-red-700"
              >
                {importError}
              </p>
            )}
            {selectedToken && (
              <dl className="mt-3 grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                <dt className="text-slate-500">Selected</dt>
                <dd className="break-words font-bold">
                  {selectedToken.name}
                </dd>
                <dt className="text-slate-500">Contract</dt>
                <dd className="truncate font-mono">
                  {selectedToken.native
                    ? "Native ETH → WETH for pools"
                    : short(selectedToken.address)}
                </dd>
                <dt className="text-slate-500">Direct pairs checked</dt>
                <dd className="font-bold">
                  {selectedToken.symbol}/{quoteDisplayLabel}
                </dd>
              </dl>
            )}
          </div>
        </div>
      </section>
      {selectedToken && (
        <>
          <section
            aria-label="Route pool rewards explanation"
            className="grid border border-indigo-200 bg-white dark:bg-slate-950 md:grid-cols-[1fr_auto_1fr_auto_1fr]"
          >
            {([
              [Route, "01 · Route", "The swap engine supports this venue."],
              [
                Layers3,
                "02 · Pool",
                `${selectedToken.symbol}/${quoteDisplayLabel} is checked directly at its factory.`,
              ],
              [
                CircleDollarSign,
                "03 · Rewards",
                "A separate verified program must fund rewards.",
              ],
            ] as const).map(([Icon, title, copy], i) => (
              <div className="contents" key={String(title)}>
                {i > 0 && (
                  <ArrowRight className="m-auto hidden size-5 text-indigo-300 md:block" />
                )}
                <div className="flex gap-3 p-5">
                  <span className="flex size-10 shrink-0 items-center justify-center bg-indigo-600 text-white">
                    <Icon className="size-5" />
                  </span>
                  <div>
                    <p className="text-sm font-black uppercase">
                      {String(title)}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      {String(copy)}
                    </p>
                  </div>
                </div>
              </div>
            ))}
          </section>
          <section className="grid grid-cols-2 border-y border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-900 md:grid-cols-4">
            {[
              [String(BASE_DEX_VENUES.length), "Routing venues"],
              [String(activePools), "Pools with active liquidity"],
              [String(inactivePools), "Pools without active liquidity"],
              [String(failedVenues), "Venues with partial/failing checks"],
            ].map(([v, l]) => (
              <div
                key={l}
                className="border-l border-slate-200 p-4 first:border-l-0 dark:border-slate-800"
              >
                <p className="text-2xl font-black text-indigo-700 dark:text-indigo-300">
                  {matrix.isLoading ? "—" : v}
                </p>
                <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                  {l}
                </p>
              </div>
            ))}
          </section>
          <section>
            <div className="mb-3">
              <p className="text-xs font-bold uppercase tracking-[.16em] text-indigo-600">
                Venue ledger
              </p>
              <h2 className="text-xl font-black">
                Direct {selectedToken.symbol}/{quoteDisplayLabel} pools
              </h2>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {BASE_DEX_VENUES.map((venue) => {
                const result = matrix.data?.find(
                  (r) => r.venue.name === venue.name,
                );
                const s = matrix.isLoading
                  ? "loading"
                  : (result?.state ?? "unsupported");
                const rewards = hasRewardProgram(
                  venue.name,
                  result?.pools.map((pool) => pool.address) ?? [],
                );
                const activeQuotes = [
                  ...new Set(
                    (result?.pools ?? [])
                      .filter((p) => p.liquidity === "active" && p.quoteSymbol)
                      .map((p) => p.quoteSymbol!),
                  ),
                ];
                return (
                  <button
                    key={venue.name}
                    type="button"
                    aria-label={`${venue.name}. Route supported; pool ${label[s].toLowerCase()}; ${rewards ? "rewards program available" : "rewards not verified"}.`}
                    aria-pressed={selectedVenue === venue.name}
                    aria-controls="venue-detail"
                    onClick={() => selectVenue(venue.name)}
                    className={cn(
                      "border-l-4 bg-white p-4 text-left shadow-sm ring-1 focus-visible:ring-2 focus-visible:ring-indigo-500 dark:bg-slate-950",
                      selectedVenue === venue.name
                        ? "border-l-indigo-600 ring-indigo-200"
                        : "border-l-transparent ring-slate-200 dark:ring-slate-800",
                    )}
                  >
                    <div className="flex justify-between gap-2">
                      <div>
                        <b>{venue.name}</b>
                        <p className="text-xs text-slate-500">
                          {venue.ammType}
                        </p>
                      </div>
                      <Badge
                        variant="outline"
                        className={cn("text-[10px]", tone[s])}
                      >
                        {label[s]}
                      </Badge>
                    </div>
                    {activeQuotes.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {activeQuotes.map((qs) => (
                          <span
                            key={qs}
                            className="rounded border border-emerald-200 bg-emerald-50/80 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-300"
                          >
                            {selectedToken.symbol}/{qs}
                          </span>
                        ))}
                      </div>
                    )}
                    <div
                      aria-hidden="true"
                      className="mt-4 flex flex-wrap items-center gap-1.5 text-[11px] font-bold uppercase"
                    >
                      <Check className="size-4 text-indigo-600" />
                      Route
                      <ArrowRight className="size-3 text-slate-300" />
                      <Layers3
                        className={cn(
                          "size-4",
                          s === "live" ? "text-emerald-600" : "text-slate-400",
                        )}
                      />
                      Pool
                      <ArrowRight className="size-3 text-slate-300" />
                      <CircleDollarSign className="size-4 text-amber-600" />
                      Rewards
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
          <section
            id="venue-detail"
            ref={detailRef}
            tabIndex={-1}
            aria-live="polite"
            className="scroll-mt-4 border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-950"
          >
            <div className="grid gap-6 p-6 lg:grid-cols-[1fr_22rem]">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-2xl font-black">{selectedVenue}</h2>
                  <Badge variant="outline" className={tone[state]}>
                    {label[state]}
                  </Badge>
                  {rewardProgram && (
                    <Badge className="bg-indigo-600">
                      <ShieldCheck className="mr-1 size-3" />
                      Rewards program
                    </Badge>
                  )}
                </div>
                <p className="mt-3 text-sm leading-6 text-slate-600 dark:text-slate-300">
                  {rewardProgram
                    ? "This pool has a staking rewards program. The controls show wallet positions and contract-reported reward data; they do not independently certify the incentive's current funding or time window."
                    : (selectedResult?.venue.rewardNote ??
                      "Reward status is not verified. Pool discovery alone does not prove a rewards program.")}
                </p>
                {(state === "error" || state === "partial") && (
                  <p className="mt-3 flex gap-2 text-sm text-red-700">
                    <AlertTriangle className="size-4" />
                    Some reads failed; unknown results are not treated as
                    missing or inactive.
                  </p>
                )}
              </div>
              <dl className="border-y border-slate-200 py-3 text-sm dark:border-slate-800">
                <dt className="text-slate-500">Discovered contracts</dt>
                <dd className="mt-2 space-y-2 font-mono text-xs">
                  {selectedResult?.pools.length ? (
                    selectedResult.pools.map((pool) => (
                      <div
                        key={`${pool.address}:${pool.quoteSymbol ?? ""}`}
                        className="flex justify-between gap-2"
                      >
                        <a
                          className="text-indigo-700 hover:underline dark:text-indigo-300"
                          target="_blank"
                          rel="noreferrer"
                          href={`https://basescan.org/address/${pool.address}`}
                        >
                          {short(pool.address)}
                          <ExternalLink className="ml-1 inline size-3" />
                        </a>
                        <span>
                          {pool.quoteSymbol
                            ? `${selectedToken.symbol}/${pool.quoteSymbol} · `
                            : ""}
                          {pool.fee
                            ? `${pool.fee / 10_000}%`
                            : pool.stable === undefined
                              ? "V2"
                              : pool.stable
                                ? "Stable"
                                : "Volatile"}{" "}
                          · {pool.liquidity}
                        </span>
                      </div>
                    ))
                  ) : (
                    <span className="font-sans text-slate-500">
                      {state === "missing"
                        ? "No pool returned by completed checks"
                        : state === "loading"
                          ? "Checking…"
                          : "Unable to confirm contracts"}
                    </span>
                  )}
                </dd>
              </dl>
            </div>
            <div
              className={cn(
                "flex flex-wrap items-center justify-between gap-3 border-t px-6 py-4 text-sm font-semibold",
                rewardProgram
                  ? "border-indigo-200 bg-indigo-50 dark:bg-indigo-950/40"
                  : "border-amber-200 bg-amber-50 dark:bg-amber-950/30",
              )}
            >
              <span>
                {rewardProgram
                  ? "Rewards program · inspect contract data in controls"
                  : "Rewards not verified · expect fees only unless confirmed separately"}
              </span>
              {selectedToken.tradeNote ? (
                <span className="text-amber-800 dark:text-amber-300">
                  {selectedToken.tradeNote}: this token has restricted transfers, so it can't be
                  added to an ordinary pool.
                </span>
              ) : poolPlanner ? (
                <span className="text-cyan-800 dark:text-cyan-300">
                  Guided pool planner below
                </span>
              ) : (
                <Button asChild size="sm" variant="outline">
                  <a
                    href={aerodromeDepositUrl(
                      selectedToken.poolAddress,
                      primaryQuote,
                    )}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open {selectedVenue}
                    <ExternalLink className="ml-2 size-3" />
                  </a>
                </Button>
              )}
            </div>
          </section>
          {poolPlanner && !selectedToken.tradeNote && (
            <DexPoolPlanner
              planner={poolPlanner}
              tokenKey={selectedToken.id}
              tokenName={selectedToken.name}
              tokenSymbol={selectedToken.symbol}
              tokenAddress={selectedToken.address}
              quoteSymbol={primaryQuoteSymbol}
              quoteAddress={primaryQuote}
              native={Boolean(selectedToken.native)}
              poolExists={Boolean(selectedResult?.pools.length)}
              poolActive={state === "live"}
            />
          )}
          {rewardProgram && !blocked && (
            <section id="live-staking-controls">
              <MrwdLpStakerPanel program={rewardProgram} />
            </section>
          )}
          <section className="flex gap-3 border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
            <GitBranch className="size-5 shrink-0 text-indigo-600" />
            <p>
              <strong className="text-slate-900 dark:text-white">
                Liquidity risk:
              </strong>{" "}
              Providing {selectedToken.symbol}/{quoteDisplayLabel} exposes you to
              price divergence, range risk on V3, and smart-contract risk. A
              discovered pool can still have negligible depth.
            </p>
          </section>
        </>
      )}
    </main>
  );
}
