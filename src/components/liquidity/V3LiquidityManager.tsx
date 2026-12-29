// src/components/liquidity/V3LiquidityManager.tsx
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { Coins, ExternalLink, Layers, Loader2, RefreshCw, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { formatUnits, zeroAddress } from "viem";
import { base } from "viem/chains";
import { useAccount, usePublicClient, useWalletClient } from "wagmi";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useStakedPortfolio } from "@/hooks/useStakedPortfolio";
import {
  NONFUNGIBLE_POSITION_MANAGER_ABI,
  NONFUNGIBLE_POSITION_MANAGER_BASE,
  V3_FEE_TIERS,
} from "@/lib/amm/uniswap-v3";
import { formatTokenAmount } from "@/lib/token-amount";

import type { PositionCustody, V3Position } from "@/lib/staked-positions";

const CUSTODY_LABEL: Record<PositionCustody, string> = {
  wallet: "In wallet",
  staker: "Staked",
  timelock: "Timelocked",
};

const SNAPSHOT_FRESH_MS = 60_000;

function PositionAmount({
  raw,
  decimals,
  symbol,
}: {
  raw: string;
  decimals: number;
  symbol: string;
}) {
  const amount = BigInt(raw);
  const exact = `${formatUnits(amount, decimals)} ${symbol}`;
  return (
    <span
      title={exact}
      tabIndex={0}
      className="break-all font-mono text-sm font-semibold text-slate-900"
    >
      {formatTokenAmount(amount, decimals)} {symbol}
    </span>
  );
}

export function V3LiquidityManager({
  selectedPositionId,
}: { selectedPositionId?: string | null } = {}) {
  const { address: userAddress, isConnected, chainId } = useAccount();
  const publicClient = usePublicClient({ chainId: base.id });
  const { data: walletClient } = useWalletClient();
  const portfolio = useStakedPortfolio(userAddress);
  const [busyTokenId, setBusyTokenId] = useState<string | null>(null);

  const positions = isConnected && userAddress ? (portfolio.data?.positions ?? []) : [];
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!selectedPositionId || !positions.some((p) => p.tokenId === selectedPositionId)) return;
    const target = document.getElementById(`v3-position-${selectedPositionId}`);
    target?.scrollIntoView?.({ behavior: "smooth", block: "center" });
    target?.focus({ preventScroll: true });
  }, [selectedPositionId, positions]);
  const loading = portfolio.isFetching;

  const handleCollect = async (pos: V3Position) => {
    if (
      !walletClient ||
      !publicClient ||
      !userAddress ||
      chainId !== base.id ||
      busyTokenId !== null
    )
      return;
    setBusyTokenId(pos.tokenId);
    try {
      const max128 = (1n << 128n) - 1n;
      const { request } = await publicClient.simulateContract({
        address: NONFUNGIBLE_POSITION_MANAGER_BASE,
        abi: NONFUNGIBLE_POSITION_MANAGER_ABI,
        functionName: "collect",
        args: [
          {
            tokenId: BigInt(pos.tokenId),
            recipient: userAddress,
            amount0Max: max128,
            amount1Max: max128,
          },
        ],
        account: userAddress,
      });

      if (
        (await walletClient.getChainId()) !== base.id ||
        (await walletClient.getAddresses())[0]?.toLowerCase() !== userAddress.toLowerCase()
      ) {
        throw new Error("Wallet changed. Refresh your positions.");
      }
      const tx = await walletClient.writeContract({ ...request, chain: base });
      toast.info("Collecting fees from Uniswap V3 position...");
      const receipt = await publicClient.waitForTransactionReceipt({ hash: tx });
      if (receipt.status !== "success") throw new Error("Collect reverted");

      toast.success(`Collected fees for NFT #${pos.tokenId}!`);
      await portfolio.refetch();
    } catch (err) {
      console.error(err);
      toast.error(err instanceof Error ? err.message : "Failed to collect fees");
    } finally {
      setBusyTokenId(null);
    }
  };

  return (
    <Card className="border-indigo-100 bg-white shadow-sm">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-lg font-bold text-gray-900">
              <Layers className="size-5 text-indigo-600" />
              Your Uniswap V3 Positions
              {positions.length > 0 && (
                <Badge variant="secondary" className="ml-1 text-[11px] font-bold">
                  {positions.length}
                </Badge>
              )}
            </CardTitle>
            <CardDescription className="text-xs text-gray-500">
              Every position you hold, stake, or lock on Base Mainnet. Collected WETH remains WETH.
            </CardDescription>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void portfolio.refetch()}
            disabled={loading || !isConnected}
            className="text-xs"
          >
            <RefreshCw className={`mr-1 size-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
          </Button>
        </div>
      </CardHeader>

      <CardContent className="space-y-3">
        {portfolio.data?.incomplete && (
          <p role="status" className="text-xs font-semibold text-amber-800">
            Some position reads failed, so this list may be incomplete.
          </p>
        )}
        {positions.length === 0 ? (
          <div className="rounded-xl border border-dashed border-gray-200 py-8 text-center">
            <Coins className="mx-auto size-8 text-gray-400" />
            {!isConnected ? (
              <p className="mt-2 text-sm font-semibold text-gray-700">
                Connect a wallet to see your positions
              </p>
            ) : portfolio.isError ? (
              <p role="alert" className="mt-2 text-sm font-semibold text-red-700">
                Could not load your positions. Please refresh.
              </p>
            ) : portfolio.isPending || portfolio.isFetching ? (
              <p className="mt-2 text-sm font-semibold text-gray-700">Finding your positions…</p>
            ) : portfolio.data?.incomplete ? (
              <p className="mt-2 text-sm font-semibold text-amber-900">
                Position discovery is incomplete. Refresh to retry.
              </p>
            ) : (
              <>
                <p className="mt-2 text-sm font-semibold text-gray-700">
                  No Uniswap V3 Positions Found
                </p>
                <p className="text-xs text-gray-500">
                  <Link
                    to="/liquidity?version=add"
                    className="font-semibold text-indigo-700 underline"
                  >
                    Add liquidity
                  </Link>{" "}
                  to create a Base V3 position.
                </p>
              </>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {selectedPositionId &&
              !positions.some((p) => p.tokenId === selectedPositionId) &&
              !loading && (
                <p
                  role="status"
                  className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"
                >
                  Position #{selectedPositionId} was not found in this wallet's current list.
                  Refresh to retry, or check its explorer record.
                </p>
              )}
            {positions.map((p) => {
              const spacing = V3_FEE_TIERS.find((tier) => tier.fee === p.fee)?.tickSpacing;
              const maxUsableTick = spacing ? Math.floor(887272 / spacing) * spacing : null;
              const isFullRange =
                maxUsableTick !== null &&
                p.tickLower === -maxUsableTick &&
                p.tickUpper === maxUsableTick;
              const isZeroLiq = p.liquidity === "0";
              const snapshot = p.snapshot;
              const age = snapshot ? now - snapshot.observedAt : Infinity;
              const fresh = Boolean(
                snapshot &&
                  !p.snapshotError &&
                  age >= -5_000 &&
                  age < SNAPSHOT_FRESH_MS &&
                  !portfolio.isError
              );
              const inRange = Boolean(
                snapshot && snapshot.tick >= p.tickLower && snapshot.tick < p.tickUpper
              );
              const rangeLabel = isZeroLiq
                ? "No liquidity"
                : !snapshot
                  ? "Range unavailable"
                  : !fresh
                    ? "Range needs refresh"
                    : inRange
                      ? "In range"
                      : "Out of range";
              const isMrwdPair =
                p.token0Symbol.toUpperCase() === "MRWD" || p.token1Symbol.toUpperCase() === "MRWD";
              const hasPool = Boolean(p.pool && p.pool !== zeroAddress);
              return (
                <article
                  key={p.tokenId}
                  id={`v3-position-${p.tokenId}`}
                  tabIndex={-1}
                  aria-label={`${p.token0Symbol} / ${p.token1Symbol} position #${p.tokenId}`}
                  className={`space-y-4 rounded-xl border bg-white p-4 focus:outline-none focus:ring-2 focus:ring-indigo-500 ${selectedPositionId === p.tokenId ? "border-indigo-400 ring-2 ring-indigo-200" : "border-indigo-100"}`}
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-bold text-gray-900">
                        NFT #{p.tokenId}
                      </span>
                      <Badge className="border-indigo-200 bg-indigo-50 text-[10px] text-indigo-700">
                        {p.fee / 10000}% Fee
                      </Badge>
                      {isFullRange ? (
                        <Badge className="border-purple-200 bg-purple-50 text-[10px] text-purple-700">
                          Full Range
                        </Badge>
                      ) : (
                        <Badge
                          variant="outline"
                          className="border-blue-200 bg-blue-50/70 font-mono text-[10px] text-blue-700"
                        >
                          Ticks [{p.tickLower} → {p.tickUpper}]
                        </Badge>
                      )}
                      <Badge className="border-slate-200 bg-slate-50 text-[10px] text-slate-700">
                        {CUSTODY_LABEL[p.custody]}
                      </Badge>
                      <Badge
                        className={`text-[10px] ${fresh && inRange && !isZeroLiq ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-amber-200 bg-amber-50 text-amber-900"}`}
                      >
                        {rangeLabel}
                      </Badge>
                    </div>
                    <p className="mt-1 text-xs font-semibold text-gray-700">
                      {p.token0Symbol} / {p.token1Symbol}
                    </p>
                    {snapshot ? (
                      <>
                        <dl className="mt-3 grid gap-3 sm:grid-cols-2">
                          <div className="rounded-lg bg-indigo-50/60 p-3">
                            <dt className="mb-1 text-xs font-medium text-slate-600">
                              Underlying tokens
                            </dt>
                            <dd className="flex flex-col gap-1">
                              <PositionAmount
                                raw={snapshot.amount0}
                                decimals={p.token0Decimals}
                                symbol={p.token0Symbol}
                              />
                              <PositionAmount
                                raw={snapshot.amount1}
                                decimals={p.token1Decimals}
                                symbol={p.token1Symbol}
                              />
                            </dd>
                          </div>
                          <div className="rounded-lg border border-slate-100 p-3">
                            <dt className="mb-1 text-xs font-medium text-slate-600">Uncollected</dt>
                            <dd className="flex flex-col gap-1">
                              <PositionAmount
                                raw={snapshot.fees0}
                                decimals={p.token0Decimals}
                                symbol={p.token0Symbol}
                              />
                              <PositionAmount
                                raw={snapshot.fees1}
                                decimals={p.token1Decimals}
                                symbol={p.token1Symbol}
                              />
                            </dd>
                          </div>
                        </dl>
                        <p className="mt-2 text-xs text-slate-600">
                          Uncollected includes fees and any withdrawn principal awaiting collection.
                        </p>
                        <p
                          className={`mt-1 text-xs ${fresh ? "text-slate-600" : "font-semibold text-amber-900"}`}
                        >
                          {fresh ? "Read" : "Last read"}{" "}
                          {new Date(snapshot.observedAt).toLocaleTimeString()}
                          {snapshot.blockNumber ? ` · Base block ${snapshot.blockNumber}` : ""}
                          {!fresh && " · Refresh to verify current amounts and range"}
                        </p>
                      </>
                    ) : (
                      <p
                        className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"
                        title={p.snapshotError}
                      >
                        Token amounts, uncollected balances and range are unavailable. Refresh to
                        retry.
                      </p>
                    )}
                    <details className="mt-3 text-xs text-slate-600">
                      <summary className="cursor-pointer font-medium text-indigo-700">
                        Technical details
                      </summary>
                      <dl className="mt-2 space-y-1 break-all font-mono">
                        <div>
                          <dt className="inline">Raw liquidity units: </dt>
                          <dd className="inline">{p.liquidity}</dd>
                        </div>
                        <div>
                          <dt className="inline">Tick bounds: </dt>
                          <dd className="inline">
                            [{p.tickLower}, {p.tickUpper})
                          </dd>
                        </div>
                        {snapshot && (
                          <div>
                            <dt className="inline">Pool tick at read: </dt>
                            <dd className="inline">{snapshot.tick}</dd>
                          </div>
                        )}
                        <div>
                          <dt className="inline">Pool: </dt>
                          <dd className="inline">{hasPool ? p.pool : "Unavailable"}</dd>
                        </div>
                      </dl>
                    </details>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {p.custody === "wallet" && isMrwdPair && (
                      <Link
                        to="/stake"
                        className="inline-flex items-center gap-1 rounded-md border border-purple-200 bg-purple-50 px-2.5 py-1 text-xs font-semibold text-purple-800 hover:bg-purple-100"
                      >
                        <Sparkles className="size-3" />
                        Earn $MRWD
                      </Link>
                    )}
                    {p.custody === "wallet" && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="border-indigo-300 text-xs text-indigo-700 hover:bg-indigo-50"
                        disabled={busyTokenId !== null || !isConnected || chainId !== base.id}
                        onClick={() => void handleCollect(p)}
                      >
                        {busyTokenId === p.tokenId ? (
                          <Loader2 className="mr-1 size-3 animate-spin" />
                        ) : null}
                        Collect Fees
                      </Button>
                    )}
                    {p.custody === "staker" && (
                      <Link to="/stake" className="text-xs font-semibold text-indigo-700 underline">
                        Manage on Stake
                      </Link>
                    )}
                    {p.custody === "timelock" && (
                      <span className="text-xs text-gray-500">Harvest in the locker below</span>
                    )}
                    {hasPool && (
                      <a
                        href={`https://basescan.org/address/${p.pool}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center text-xs text-slate-500 hover:text-indigo-700"
                      >
                        Pool <ExternalLink className="ml-0.5 size-3" />
                      </a>
                    )}
                    <a
                      href={`https://basescan.org/token/${NONFUNGIBLE_POSITION_MANAGER_BASE}?a=${p.tokenId}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center text-xs text-gray-500 hover:text-gray-800"
                    >
                      BaseScan <ExternalLink className="ml-1 size-3" />
                    </a>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
