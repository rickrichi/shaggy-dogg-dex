import { type Abi, type Address, encodeFunctionData, type PublicClient, zeroAddress } from "viem";

import {
  AERODROME_ROUTER_ABI,
  SUSHI_V3_SWAP_ROUTER_ABI,
  UNISWAP_V2_ROUTER_ABI,
  UNISWAP_V3_QUOTER_V2_ABI,
  UNISWAP_V3_SWAP_ROUTER_02_ABI,
} from "@/config/abis";
import {
  BASE_V2_VENUES,
  BASE_V3_VENUES,
  getChainUsdcAddress,
  getUniswapV2Factory,
  getUniswapV2Router,
  getUniswapV3Deployment,
  UNISWAP_V3,
  UNISWAP_V3_QUOTER_V2_BASE,
} from "@/config/contracts";
import { getWrappedNativeAddress, type Token } from "@/config/tokens";

import { encodeV3Path } from "./bot-market-snapshot";
import { V3_FEE_TIERS } from "./uniswap-v3";

export const AERODROME_ROUTER: Address = "0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43";
export const AERODROME_FACTORY: Address = "0x420DD381b31aEf6683db6B902084cB0FFECe40Da";
type BaseV2Venue = keyof typeof BASE_V2_VENUES;
type BaseV3Venue = keyof typeof BASE_V3_VENUES;
export type SmartRouteVenue = "Uniswap V3" | "Uniswap V2" | "Aerodrome" | BaseV2Venue | BaseV3Venue;
export const BASE_EXTRA_VENUES = [
  ...(Object.keys(BASE_V3_VENUES) as BaseV3Venue[]),
  ...(Object.keys(BASE_V2_VENUES) as BaseV2Venue[]),
];
/** Venues a swap on this chain can quote, in display order. */
export function routeVenuesForChain(chainId: number): SmartRouteVenue[] {
  return [
    ...(getUniswapV3Deployment(chainId) ? (["Uniswap V3"] as const) : []),
    "Uniswap V2",
    ...(chainId === 8453 ? (["Aerodrome", ...BASE_EXTRA_VENUES] as const) : []),
  ];
}
/** Routers the paymaster's sponsorship policy accepts. */
export const SPONSORED_ROUTE_VENUES: readonly SmartRouteVenue[] = [
  "Uniswap V3",
  "Uniswap V2",
  "Aerodrome",
];
export interface SmartRoute {
  venue: SmartRouteVenue;
  router: Address;
  path: Address[];
  stable: boolean[];
  /** Fee of a single-hop V3 route. */
  fee?: number;
  /** One fee per hop of a multi-hop V3 route. */
  fees?: number[];
}
export interface SmartRouteQuote {
  route: SmartRoute;
  output: bigint;
}

/**
 * A venue quote must remain reasonably close to the cross-venue median. We only
 * apply the gate when at least three independent venues answered, so a thin
 * market with one or two usable venues is not rejected on weak evidence.
 *
 * Without a probe the gate compares trade-size outputs, which is sound only
 * while the trade is small relative to every venue's depth. On a large trade
 * thin venues return little, the median falls to their level, and a deep venue
 * at the market price looks like an outlier. With a probe (the same routes
 * quoted at a small fraction of the amount) the gate separates the two causes:
 * a venue is excluded when its probe price is off-market, or when its
 * trade-size output pays more than the median probe price allows. Depth alone
 * never excludes a venue, and an off-market pool is still caught.
 */
export const MAX_QUOTE_DEVIATION_BPS = 3_500n;
/** The probe is the trade amount divided by this. */
export const QUOTE_PROBE_DIVISOR = 1_000n;
/** Median probe output, in buy-token base units, below which rounding could matter. */
export const MIN_PROBE_OUTPUT = 10_000n;
export interface QuoteProbe {
  /** Amount each probe quote sold. */
  amount: bigint;
  /** Amount the trade-size quotes sold. */
  tradeAmount: bigint;
  quotes: SmartRouteQuote[];
}
const bestPerVenue = (quotes: SmartRouteQuote[]) => {
  const best = new Map<SmartRouteVenue, SmartRouteQuote>();
  for (const quote of quotes) {
    const current = best.get(quote.route.venue);
    if (!current || quote.output > current.output) best.set(quote.route.venue, quote);
  }
  return best;
};
const medianOutput = (best: Map<SmartRouteVenue, SmartRouteQuote>) =>
  [...best.values()].map(({ output }) => output).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))[
    Math.floor(best.size / 2)
  ]!;
const deviates = (output: bigint, median: bigint) =>
  ((output > median ? output - median : median - output) * 10_000n) / median >
  MAX_QUOTE_DEVIATION_BPS;
const split = (quotes: SmartRouteQuote[], unsafe: Set<SmartRouteVenue>) => ({
  admitted: quotes.filter((quote) => !unsafe.has(quote.route.venue)),
  excluded: quotes.filter((quote) => unsafe.has(quote.route.venue)),
});
export function admitVenueQuotes(quotes: SmartRouteQuote[], probe?: QuoteProbe) {
  const bestByVenue = bestPerVenue(quotes);
  if (bestByVenue.size < 3) return { admitted: quotes, excluded: [] as SmartRouteQuote[] };

  const probeByVenue = probe && probe.amount > 0n ? bestPerVenue(probe.quotes) : undefined;
  const probeMedian =
    probeByVenue && probeByVenue.size >= 3 ? medianOutput(probeByVenue) : undefined;
  const unsafeVenues = new Set<SmartRouteVenue>();
  if (probe && probeByVenue && probeMedian !== undefined && probeMedian >= MIN_PROBE_OUTPUT) {
    const limit = 10_000n + MAX_QUOTE_DEVIATION_BPS;
    for (const quote of bestByVenue.values()) {
      const probed = probeByVenue.get(quote.route.venue);
      const offMarket = probed !== undefined && deviates(probed.output, probeMedian);
      // output / tradeAmount > median / probeAmount × (1 + 35%), in integers.
      const aboveMarket =
        quote.output * probe.amount * 10_000n > probeMedian * probe.tradeAmount * limit;
      if (offMarket || aboveMarket) unsafeVenues.add(quote.route.venue);
    }
    return split(quotes, unsafeVenues);
  }

  const median = medianOutput(bestByVenue);
  for (const quote of bestByVenue.values()) {
    if (deviates(quote.output, median)) unsafeVenues.add(quote.route.venue);
  }
  return split(quotes, unsafeVenues);
}
/** Per-hop V3 fees, whether the route is single- or multi-hop. */
export const v3RouteFees = (route: SmartRoute): number[] => route.fees ?? [route.fee ?? 3000];
export const isV3Route = (route: SmartRoute) =>
  route.venue === "Uniswap V3" || route.venue in BASE_V3_VENUES;
const baseV3Venue = (route: SmartRoute) =>
  route.venue in BASE_V3_VENUES ? BASE_V3_VENUES[route.venue as BaseV3Venue] : undefined;
/** Factory and quoter of a V3 route's venue on the given chain. */
export const v3RouteDeployment = (route: SmartRoute, chainId: number) =>
  route.venue === "Uniswap V3"
    ? getUniswapV3Deployment(chainId)
    : chainId === 8453
      ? baseV3Venue(route)
      : undefined;
export const v2RouteFactory = (route: SmartRoute, chainId: number): Address =>
  route.venue in BASE_V2_VENUES
    ? BASE_V2_VENUES[route.venue as BaseV2Venue].factory
    : getUniswapV2Factory(chainId);
const isV3Fee = (route: SmartRoute, fee: number) =>
  (baseV3Venue(route)?.fees ?? V3_FEE_TIERS.map((tier) => tier.fee)).some((tier) => tier === fee);
export const aeroRoutes = (route: SmartRoute) =>
  route.path.slice(0, -1).map((from, i) => ({
    from,
    to: route.path[i + 1]!,
    stable: route.stable[i] ?? false,
    factory: AERODROME_FACTORY,
  }));
export function routeCandidates(
  sell: Token,
  buy: Token,
  venues?: readonly SmartRouteVenue[]
): SmartRoute[] {
  if (sell.chainId !== buy.chainId) return [];
  const wrapped = getWrappedNativeAddress(sell.chainId);
  const usdc = getChainUsdcAddress(sell.chainId);
  const from = sell.address === "native" ? wrapped : sell.address;
  const to = buy.address === "native" ? wrapped : buy.address;
  if (from.toLowerCase() === to.toLowerCase()) return [];
  const paths: Address[][] = [[from, to]];
  for (const mid of [wrapped, ...(usdc ? [usdc] : [])]) {
    if (from.toLowerCase() !== mid.toLowerCase() && to.toLowerCase() !== mid.toLowerCase()) {
      paths.push([from, mid, to]);
    }
  }
  const v3 = getUniswapV3Deployment(sell.chainId);
  const routes = paths.flatMap((path) => {
    const uniV2: SmartRoute = {
      venue: "Uniswap V2",
      router: getUniswapV2Router(sell.chainId),
      path,
      stable: [],
    };
    const uniV3: SmartRoute[] = !v3
      ? []
      : path.length === 2
        ? V3_FEE_TIERS.map(({ fee }) => ({
            venue: "Uniswap V3" as const,
            router: v3.router,
            path,
            stable: [],
            fee,
          }))
        : V3_FEE_TIERS.flatMap(({ fee: first }) =>
            V3_FEE_TIERS.map(({ fee: second }) => ({
              venue: "Uniswap V3" as const,
              router: v3.router,
              path,
              stable: [],
              fees: [first, second],
            }))
          );
    const aero: SmartRoute[] =
      sell.chainId === 8453
        ? Array.from(
            { length: 2 ** (path.length - 1) },
            (_, mask): SmartRoute => ({
              venue: "Aerodrome",
              router: AERODROME_ROUTER,
              path,
              stable: path.slice(1).map((_, i) => Boolean(mask & (1 << i))),
            })
          )
        : [];
    const extra: SmartRoute[] =
      sell.chainId === 8453
        ? [
            ...(Object.keys(BASE_V3_VENUES) as BaseV3Venue[]).flatMap((venue): SmartRoute[] => {
              const { router, fees, hopFees } = BASE_V3_VENUES[venue];
              return path.length === 2
                ? fees.map((fee) => ({ venue, router, path, stable: [], fee }))
                : hopFees.flatMap((first) =>
                    hopFees.map((second) => ({
                      venue,
                      router,
                      path,
                      stable: [],
                      fees: [first, second],
                    }))
                  );
            }),
            ...(Object.keys(BASE_V2_VENUES) as BaseV2Venue[]).map(
              (venue): SmartRoute => ({
                venue,
                router: BASE_V2_VENUES[venue].router,
                path,
                stable: [],
              })
            ),
          ]
        : [];
    return [...uniV3, uniV2, ...aero, ...extra];
  });
  return venues ? routes.filter((route) => venues.includes(route.venue)) : routes;
}
export function routeQuoteCall(route: SmartRoute, amount: bigint) {
  if (isV3Route(route)) {
    const v3Quoter =
      baseV3Venue(route)?.quoter ??
      Object.values(UNISWAP_V3).find((d) => d.router.toLowerCase() === route.router.toLowerCase())
        ?.quoter ??
      UNISWAP_V3_QUOTER_V2_BASE;
    if (route.fees)
      return {
        address: v3Quoter,
        abi: UNISWAP_V3_QUOTER_V2_ABI as Abi,
        functionName: "quoteExactInput",
        args: [encodeV3Path(route.path, route.fees), amount],
      };
    return {
      address: v3Quoter,
      abi: UNISWAP_V3_QUOTER_V2_ABI as Abi,
      functionName: "quoteExactInputSingle",
      args: [
        {
          tokenIn: route.path[0]!,
          tokenOut: route.path[1]!,
          amountIn: amount,
          fee: route.fee ?? 3000,
          sqrtPriceLimitX96: 0n,
        },
      ],
    };
  }
  return {
    address: route.router,
    abi: (route.venue === "Aerodrome" ? AERODROME_ROUTER_ABI : UNISWAP_V2_ROUTER_ABI) as Abi,
    functionName: "getAmountsOut",
    args: [amount, route.venue === "Aerodrome" ? aeroRoutes(route) : route.path],
  };
}
export function routeSwapCall(
  route: SmartRoute,
  sell: Token,
  buy: Token,
  amount: bigint,
  minimum: bigint,
  recipient: Address,
  deadline: bigint
) {
  if (isV3Route(route)) {
    const v3 = v3RouteDeployment(route, sell.chainId);
    const fees = v3RouteFees(route);
    const isSushi = route.venue === "SushiSwap V3";
    if (
      !v3 ||
      sell.chainId !== buy.chainId ||
      route.path.length < 2 ||
      route.path.length > 3 ||
      fees.length !== route.path.length - 1 ||
      (route.fees !== undefined && route.fee !== undefined) ||
      amount <= 0n ||
      minimum <= 0n ||
      !fees.every((fee) => isV3Fee(route, fee))
    ) {
      throw new Error("Invalid V3 swap parameters");
    }
    const wrapped = getWrappedNativeAddress(sell.chainId);
    const from = sell.address === "native" ? wrapped : sell.address;
    const to = buy.address === "native" ? wrapped : buy.address;
    if (
      route.router.toLowerCase() !== v3.router.toLowerCase() ||
      route.path[0]?.toLowerCase() !== from.toLowerCase() ||
      route.path.at(-1)?.toLowerCase() !== to.toLowerCase()
    ) {
      throw new Error("V3 route does not match the selected tokens and router");
    }
    // The router holds the WETH until unwrapWETH9; its sentinel for "this contract" differs.
    const routerSelf = isSushi ? zeroAddress : "0x0000000000000000000000000000000000000002";
    const swapRecipient = buy.address === "native" ? routerSelf : recipient;
    const swapData = isSushi
      ? route.fees
        ? encodeFunctionData({
            abi: SUSHI_V3_SWAP_ROUTER_ABI,
            functionName: "exactInput",
            args: [
              {
                path: encodeV3Path(route.path, route.fees),
                recipient: swapRecipient,
                deadline,
                amountIn: amount,
                amountOutMinimum: minimum,
              },
            ],
          })
        : encodeFunctionData({
            abi: SUSHI_V3_SWAP_ROUTER_ABI,
            functionName: "exactInputSingle",
            args: [
              {
                tokenIn: route.path[0]!,
                tokenOut: route.path[1]!,
                fee: route.fee ?? 3000,
                recipient: swapRecipient,
                deadline,
                amountIn: amount,
                amountOutMinimum: minimum,
                sqrtPriceLimitX96: 0n,
              },
            ],
          })
      : route.fees
        ? encodeFunctionData({
            abi: UNISWAP_V3_SWAP_ROUTER_02_ABI,
            functionName: "exactInput",
            args: [
              {
                path: encodeV3Path(route.path, route.fees),
                recipient: swapRecipient,
                amountIn: amount,
                amountOutMinimum: minimum,
              },
            ],
          })
        : encodeFunctionData({
            abi: UNISWAP_V3_SWAP_ROUTER_02_ABI,
            functionName: "exactInputSingle",
            args: [
              {
                tokenIn: route.path[0]!,
                tokenOut: route.path[1]!,
                fee: route.fee ?? 3000,
                recipient: swapRecipient,
                amountIn: amount,
                amountOutMinimum: minimum,
                sqrtPriceLimitX96: 0n,
              },
            ],
          });
    const calls = [swapData];
    if (buy.address === "native")
      calls.push(
        encodeFunctionData({
          abi: UNISWAP_V3_SWAP_ROUTER_02_ABI,
          functionName: "unwrapWETH9",
          args: [minimum, recipient],
        })
      );
    if (sell.address === "native")
      calls.push(
        encodeFunctionData({
          abi: UNISWAP_V3_SWAP_ROUTER_02_ABI,
          functionName: "refundETH",
        })
      );
    return {
      address: route.router,
      abi: (isSushi ? SUSHI_V3_SWAP_ROUTER_ABI : UNISWAP_V3_SWAP_ROUTER_02_ABI) as Abi,
      functionName: "multicall",
      args: isSushi ? [calls] : [deadline, calls],
      ...(sell.address === "native" ? { value: amount } : {}),
    };
  }

  const path = route.venue === "Aerodrome" ? aeroRoutes(route) : route.path;
  return {
    address: route.router,
    abi: (route.venue === "Aerodrome" ? AERODROME_ROUTER_ABI : UNISWAP_V2_ROUTER_ABI) as Abi,
    functionName:
      sell.address === "native"
        ? "swapExactETHForTokens"
        : buy.address === "native"
          ? "swapExactTokensForETH"
          : "swapExactTokensForTokens",
    args:
      sell.address === "native"
        ? [minimum, path, recipient, deadline]
        : [amount, minimum, path, recipient, deadline],
    ...(sell.address === "native" ? { value: amount } : {}),
  };
}
type QuoteResult = { status: "success"; result: unknown } | { status: "failure"; error: Error };
/** Positive outputs of a quote multicall, best first. */
function quoteOutputs(routes: SmartRoute[], results: readonly QuoteResult[]): SmartRouteQuote[] {
  return results
    .flatMap((r, i) => {
      if (r.status !== "success") return [];
      const route = routes[i]!;
      let output: bigint | undefined;
      if (isV3Route(route)) {
        const res = r.result as readonly [bigint, bigint, number, bigint] | readonly bigint[];
        output = Array.isArray(res) ? res[0] : undefined;
      } else {
        const amounts = r.result as readonly bigint[];
        output = amounts.at(-1);
      }
      return output && output > 0n ? [{ route, output }] : [];
    })
    .sort((a, b) => (a.output > b.output ? -1 : a.output < b.output ? 1 : 0));
}
export async function quoteSmartRoutes(
  client: Pick<PublicClient, "getBlockNumber" | "multicall">,
  sell: Token,
  buy: Token,
  amount: bigint,
  venues?: readonly SmartRouteVenue[]
) {
  if (amount <= 0n) throw new Error("Enter a positive amount.");
  const routes = routeCandidates(sell, buy, venues);
  const observedAt = Date.now();
  const blockNumber = await client.getBlockNumber();
  const results = await client.multicall({
    blockNumber,
    allowFailure: true,
    contracts: routes.map((route) => routeQuoteCall(route, amount)),
  });
  const rawQuotes = quoteOutputs(routes, results);
  let admission = admitVenueQuotes(rawQuotes);
  const probeAmount = amount / QUOTE_PROBE_DIVISOR;
  // Only a trade that trips the gate pays for probe quotes; otherwise the result is unchanged.
  if (admission.excluded.length > 0 && probeAmount > 0n) {
    try {
      const probeResults = await client.multicall({
        blockNumber,
        allowFailure: true,
        contracts: routes.map((route) => routeQuoteCall(route, probeAmount)),
      });
      admission = admitVenueQuotes(rawQuotes, {
        amount: probeAmount,
        tradeAmount: amount,
        quotes: quoteOutputs(routes, probeResults),
      });
    } catch {
      // Without probe evidence keep the trade-size gate's decision.
    }
  }
  const { admitted: quotes, excluded } = admission;
  return { quotes, excluded, blockNumber, observedAt, best: quotes[0] ?? null };
}
