import { useEffect, useRef, useState } from "react";

import { type Address, encodeFunctionData, erc20Abi, parseAbi, parseUnits } from "viem";
import { base } from "viem/chains";
import { estimateL1Fee } from "viem/op-stack";

import {
  buildV3MintCall,
  NONFUNGIBLE_POSITION_MANAGER_BASE,
  WETH_BASE,
} from "@/lib/amm/uniswap-v3";

import type { usePublicClient } from "wagmi";
import type { SupplyStep } from "@/lib/liquidity-journey";

interface Input {
  owner?: Address | undefined;
  chainId?: number | undefined;
  token: Address;
  decimals: number;
  symbol: string;

  tokenAmount: string;
  wethAmount: string;
  feeTier: number;
  sqrtPriceX96: bigint;
  enabled: boolean;
}

export interface CostPreview {
  key: string;
  loading: boolean;
  total?: bigint;
  partial: boolean;
  rough: boolean;
  checkedAt?: number;

  steps: Array<{ id: SupplyStep; label: string; fee?: bigint; rough: boolean }>;
}

export function useLiquidityCostPreview(input: Input, client: ReturnType<typeof usePublicClient>) {
  const rpc = useRef(client);
  rpc.current = client;

  const key = [
    input.owner,
    input.chainId,
    input.token,
    input.tokenAmount,
    input.wethAmount,
    input.feeTier,
    input.sqrtPriceX96,
  ].join(":");

  const [result, setResult] = useState<CostPreview>({
    key: "",
    loading: false,
    partial: true,
    rough: false,
    steps: [],
  });

  useEffect(() => {
    const current = rpc.current;

    if (
      !input.enabled ||
      !input.owner ||
      input.chainId !== base.id ||
      !current ||
      typeof current.getGasPrice !== "function"
    )
      return;

    let stopped = false;

    const run = async () => {
      setResult({ key, loading: true, partial: true, rough: false, steps: [] });

      try {
        const tokenDesired = parseUnits(input.tokenAmount, input.decimals);

        const wethDesired = parseUnits(input.wethAmount, 18);

        if (tokenDesired <= 0n || wethDesired <= 0n) throw new Error("Amounts required");

        const owner = input.owner!;

        const [tokenAllowance, wethAllowance, wethBalance, gasPrice] = await Promise.all([
          current.readContract({
            address: input.token,
            abi: erc20Abi,
            functionName: "allowance",
            args: [owner, NONFUNGIBLE_POSITION_MANAGER_BASE],
          }),

          current.readContract({
            address: WETH_BASE,
            abi: erc20Abi,
            functionName: "allowance",
            args: [owner, NONFUNGIBLE_POSITION_MANAGER_BASE],
          }),

          current.readContract({
            address: WETH_BASE,
            abi: erc20Abi,
            functionName: "balanceOf",
            args: [owner],
          }),

          current.getGasPrice(),
        ]);

        const txs: Array<{
          id: SupplyStep;
          label: string;
          to: Address;
          data: `0x${string}`;
          value: bigint;
          fallbackGas?: bigint;
        }> = [];

        if (wethBalance < wethDesired)
          txs.push({
            id: "wrap",
            label: "Wrap ETH",
            to: WETH_BASE,

            data: encodeFunctionData({
              abi: parseAbi(["function deposit() payable"]),
              functionName: "deposit",
            }),
            value: wethDesired - wethBalance,
          });

        if (tokenAllowance < tokenDesired)
          txs.push({
            id: "approve-token",
            label: `Approve ${input.symbol}`,
            to: input.token,

            data: encodeFunctionData({
              abi: erc20Abi,
              functionName: "approve",
              args: [NONFUNGIBLE_POSITION_MANAGER_BASE, tokenDesired],
            }),
            value: 0n,
          });

        if (wethAllowance < wethDesired)
          txs.push({
            id: "approve-weth",
            label: "Approve WETH",
            to: WETH_BASE,

            data: encodeFunctionData({
              abi: erc20Abi,
              functionName: "approve",
              args: [NONFUNGIBLE_POSITION_MANAGER_BASE, wethDesired],
            }),
            value: 0n,
          });

        const mint = buildV3MintCall(
          WETH_BASE,
          input.token,
          wethDesired,
          tokenDesired,
          input.feeTier,
          owner,

          BigInt(Math.floor(Date.now() / 1000) + 1200),
          input.sqrtPriceX96 > 0n ? input.sqrtPriceX96 : undefined
        );

        const hasPrerequisites = txs.length > 0;
        txs.push({
          id: "mint",
          label: "Create position",
          to: NONFUNGIBLE_POSITION_MANAGER_BASE,

          data: encodeFunctionData(mint),
          value: 0n,
          ...(hasPrerequisites
            ? { fallbackGas: input.sqrtPriceX96 > 0n ? 650_000n : 1_100_000n }
            : {}),
        });

        let partial = false;

        const steps = await Promise.all(
          txs.map(async (tx) => {
            let gas: bigint | undefined;
            let rough = false;

            try {
              gas = await current.estimateGas({
                account: owner,
                to: tx.to,
                data: tx.data,
                value: tx.value,
              });
            } catch {
              gas = tx.fallbackGas;
              rough = gas !== undefined;
            }

            if (gas === undefined) {
              partial = true;
              return { id: tx.id, label: tx.label, rough };
            }

            let extra = 0n;

            try {
              extra += await estimateL1Fee(current, {
                account: owner,
                chain: base,
                to: tx.to,
                data: tx.data,
                value: tx.value,
              });
            } catch {
              partial = true;
            }

            try {
              extra += await current.readContract({
                address: "0x420000000000000000000000000000000000000F",

                abi: parseAbi(["function getOperatorFee(uint256 gasUsed) view returns (uint256)"]),
                functionName: "getOperatorFee",
                args: [gas],
              });
            } catch {
              partial = true;
            }

            return { id: tx.id, label: tx.label, fee: gas * gasPrice + extra, rough };
          })
        );

        if (!stopped)
          setResult({
            key,
            loading: false,
            ...(steps.some((s) => s.fee !== undefined)
              ? { total: steps.reduce((s, t) => s + (t.fee ?? 0n), 0n) }
              : {}),

            partial,
            rough: steps.some((s) => s.rough),
            checkedAt: Date.now(),
            steps,
          });
      } catch {
        if (!stopped) setResult({ key, loading: false, partial: true, rough: false, steps: [] });
      }
    };

    const debounce = window.setTimeout(() => {
      void run();
    }, 450);

    const interval = window.setInterval(() => {
      void run();
    }, 30_000);

    return () => {
      stopped = true;
      window.clearTimeout(debounce);
      window.clearInterval(interval);
    };
  }, [
    key,
    input.enabled,
    input.owner,
    input.chainId,
    input.token,
    input.decimals,
    input.symbol,
    input.tokenAmount,
    input.wethAmount,
    input.feeTier,
    input.sqrtPriceX96,
  ]);

  return result.key === key
    ? result
    : ({ key, loading: false, partial: true, rough: false, steps: [] } as CostPreview);
}
