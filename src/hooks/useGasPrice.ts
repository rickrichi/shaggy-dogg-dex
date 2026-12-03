/**
 * useGasPrice Hook - Shaggy Dogg DEX
 *
 * Wagmi-backed gas estimate hook (replacing the legacy `/api/gas/:chainId` edge route).
 */

import { useCallback, useMemo } from "react";

import { formatEther, formatGwei } from "viem";
import { useEstimateFeesPerGas, useGasPrice as useWagmiGasPrice } from "wagmi";

export interface GasPrice {
  maxFee: string; // in Gwei
  maxPriorityFee?: string; // in Gwei (EIP-1559)
  gasPrice?: string; // in Gwei (legacy)
}

export interface CostEstimate {
  eth: string;
  usd: string;
}

export interface GasEstimate {
  chainId: number;
  chainName: string;
  timestamp: number;
  blockNumber?: number;
  prices: {
    slow: GasPrice;
    standard: GasPrice;
    fast: GasPrice;
  };
  baseFee?: string;
  priorityFee?: string;
  estimatedCosts?: {
    transfer: CostEstimate; // 21k gas
    swap: CostEstimate; // 150k gas
  };
}

export interface UseGasPriceOptions {
  refreshInterval?: number;
  enabled?: boolean;
  speed?: "slow" | "standard" | "fast";
}

export interface UseGasPriceReturn {
  data: GasEstimate | null;
  prices: GasEstimate["prices"] | null;
  selectedPrice: GasPrice | null;
  estimatedCosts: GasEstimate["estimatedCosts"] | null;
  baseFee: string | null;
  priorityFee: string | null;
  loading: boolean;
  error: Error | null;
  refresh: () => Promise<void>;
  lastUpdate: number | null;
}

export const SUPPORTED_CHAINS = {
  1: "Ethereum",
  8453: "Base",
  42161: "Arbitrum",
  10: "Optimism",
  137: "Polygon",
  11155111: "Sepolia",
} as const;

export type SupportedChainId = keyof typeof SUPPORTED_CHAINS;

function scaleWei(wei: bigint, bps: bigint): bigint {
  return (wei * bps) / 10_000n;
}

/**
 * Fetch gas estimates via wagmi RPC providers (no `/api/gas/:chainId` HTTP dependency).
 */
export function useGasPrice(
  chainId: SupportedChainId,
  options: UseGasPriceOptions = {}
): UseGasPriceReturn {
  const { refreshInterval = 10_000, enabled = true, speed = "standard" } = options;
  const isValidChain = chainId in SUPPORTED_CHAINS;
  const refetchInterval = enabled && refreshInterval > 0 ? refreshInterval : false;

  const gasQuery = useWagmiGasPrice({
    chainId,
    query: { enabled: enabled && isValidChain, refetchInterval },
  });

  const feeQuery = useEstimateFeesPerGas({
    chainId,
    query: { enabled: enabled && isValidChain, refetchInterval },
  });

  const refresh = useCallback(async () => {
    await Promise.allSettled([gasQuery.refetch(), feeQuery.refetch()]);
  }, [gasQuery, feeQuery]);

  return useMemo(() => {
    if (!isValidChain) {
      return {
        data: null,
        prices: null,
        selectedPrice: null,
        estimatedCosts: null,
        baseFee: null,
        priorityFee: null,
        loading: false,
        error: new Error(
          `Unsupported chain ID: ${chainId}. Supported: ${Object.keys(SUPPORTED_CHAINS).join(", ")}`
        ),
        refresh,
        lastUpdate: null,
      };
    }

    const baseGasWei = feeQuery.data?.maxFeePerGas ?? gasQuery.data;
    const priorityWei = feeQuery.data?.maxPriorityFeePerGas ?? 0n;

    if (baseGasWei === undefined) {
      return {
        data: null,
        prices: null,
        selectedPrice: null,
        estimatedCosts: null,
        baseFee: null,
        priorityFee: null,
        loading: gasQuery.isLoading || feeQuery.isLoading,
        error: (gasQuery.error ?? feeQuery.error) as Error | null,
        refresh,
        lastUpdate: null,
      };
    }

    const slowWei = scaleWei(baseGasWei, 9_000n);
    const standardWei = baseGasWei;
    const fastWei = scaleWei(baseGasWei, 11_500n);
    const prioGwei = priorityWei > 0n ? formatGwei(priorityWei) : undefined;

    const makeTier = (wei: bigint): GasPrice => ({
      maxFee: formatGwei(wei),
      ...(prioGwei ? { maxPriorityFee: prioGwei } : {}),
      gasPrice: formatGwei(wei),
    });

    const prices = {
      slow: makeTier(slowWei),
      standard: makeTier(standardWei),
      fast: makeTier(fastWei),
    };

    const chosenWei = speed === "slow" ? slowWei : speed === "fast" ? fastWei : standardWei;
    const estimatedCosts = {
      transfer: { eth: formatEther(chosenWei * 21_000n), usd: "—" },
      swap: { eth: formatEther(chosenWei * 150_000n), usd: "—" },
    };

    const updatedAt = Math.max(gasQuery.dataUpdatedAt || 0, feeQuery.dataUpdatedAt || 0) || Date.now();
    const estimate: GasEstimate = {
      chainId,
      chainName: SUPPORTED_CHAINS[chainId],
      timestamp: updatedAt,
      prices,
      ...(prioGwei ? { priorityFee: prioGwei } : {}),
      estimatedCosts,
    };

    return {
      data: estimate,
      prices,
      selectedPrice: prices[speed],
      estimatedCosts,
      baseFee: formatGwei(standardWei),
      priorityFee: prioGwei ?? null,
      loading: false,
      error: null,
      refresh,
      lastUpdate: updatedAt,
    };
  }, [
    chainId,
    isValidChain,
    speed,
    gasQuery.data,
    gasQuery.isLoading,
    gasQuery.error,
    gasQuery.dataUpdatedAt,
    feeQuery.data,
    feeQuery.isLoading,
    feeQuery.error,
    feeQuery.dataUpdatedAt,
    refresh,
  ]);
}

export function useFormattedGasPrice(
  chainId: SupportedChainId,
  speed: "slow" | "standard" | "fast" = "standard"
) {
  const { selectedPrice, estimatedCosts, loading, error } = useGasPrice(chainId, { speed });

  return {
    gwei: selectedPrice?.maxFee ?? selectedPrice?.gasPrice ?? null,
    transferEth: estimatedCosts?.transfer.eth ?? null,
    transferUsd: estimatedCosts?.transfer.usd ?? null,
    swapEth: estimatedCosts?.swap.eth ?? null,
    swapUsd: estimatedCosts?.swap.usd ?? null,
    display: selectedPrice ? `${selectedPrice.maxFee ?? selectedPrice.gasPrice} Gwei` : null,
    loading,
    error,
  };
}

export function useMultiChainGasPrices(
  chainIds: SupportedChainId[],
  options: UseGasPriceOptions = {}
): Record<number, UseGasPriceReturn> {
  const eth = useGasPrice(1, { ...options, enabled: (options.enabled ?? true) && chainIds.includes(1) });
  const base = useGasPrice(8453, { ...options, enabled: (options.enabled ?? true) && chainIds.includes(8453) });
  const arb = useGasPrice(42161, { ...options, enabled: (options.enabled ?? true) && chainIds.includes(42161) });
  const op = useGasPrice(10, { ...options, enabled: (options.enabled ?? true) && chainIds.includes(10) });
  const poly = useGasPrice(137, { ...options, enabled: (options.enabled ?? true) && chainIds.includes(137) });
  const sep = useGasPrice(11155111, { ...options, enabled: (options.enabled ?? true) && chainIds.includes(11155111) });

  return useMemo(() => {
    const all: Record<number, UseGasPriceReturn> = {
      1: eth,
      8453: base,
      42161: arb,
      10: op,
      137: poly,
      11155111: sep,
    };
    const filtered: Record<number, UseGasPriceReturn> = {};
    for (const id of chainIds) {
      if (all[id]) filtered[id] = all[id];
    }
    return filtered;
  }, [chainIds, eth, base, arb, op, poly, sep]);
}
