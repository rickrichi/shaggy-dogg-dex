import { useQuery } from "@tanstack/react-query";
import { formatUnits, parseUnits } from "viem";
import { usePublicClient } from "wagmi";

import { BASE_MAINNET_TOKENS } from "@/config/tokens";
import { quoteSmartRoutes } from "@/lib/amm/smart-routing";

import type { BaseEthQuotes } from "@/lib/amm/cedefi-base";

const usdc = BASE_MAINNET_TOKENS.find((token) => token.symbol === "USDC")!;
const weth = BASE_MAINNET_TOKENS.find((token) => token.symbol === "WETH")!;
export const BASE_QUOTE_STALE_MS = 30_000;

/**
 * The best Base price for buying WETH with about `dollars` of USDC, and for selling that WETH, both
 * at one block across every venue the swap page quotes.
 */
export function useBaseEthQuotes(dollars: number) {
  const client = usePublicClient({ chainId: 8453 });
  const amount =
    Number.isFinite(dollars) && dollars > 0 && dollars <= 1_000_000
      ? parseUnits(dollars.toFixed(usdc.decimals), usdc.decimals)
      : 0n;
  return useQuery({
    queryKey: ["cedefi-base-eth", amount.toString()],
    enabled: !!client && amount > 0n,
    refetchInterval: 10_000,
    retry: 1,
    queryFn: async (): Promise<BaseEthQuotes & { block: bigint }> => {
      const block = await client!.getBlockNumber();
      const pinned: Parameters<typeof quoteSmartRoutes>[0] = {
        getBlockNumber: async () => block,
        multicall: client!.multicall,
      };
      const buy = (await quoteSmartRoutes(pinned, usdc, weth, amount)).best;
      if (!buy) throw new Error("No Base pool quoted this amount.");
      const sell = (await quoteSmartRoutes(pinned, weth, usdc, buy.output)).best;
      if (!sell) throw new Error("No Base pool quoted this amount.");
      const eth = Number(formatUnits(buy.output, weth.decimals));
      return {
        block,
        buy: {
          usdc: Number(formatUnits(amount, usdc.decimals)),
          eth,
          venue: buy.route.venue,
        },
        sell: {
          eth,
          usdc: Number(formatUnits(sell.output, usdc.decimals)),
          venue: sell.route.venue,
        },
      };
    },
  });
}
