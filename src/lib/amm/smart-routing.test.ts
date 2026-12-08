import { decodeFunctionData, encodeFunctionData } from "viem";
import { describe, expect, it, vi } from "vitest";

import {
  AERODROME_ROUTER_ABI,
  SUSHI_V3_SWAP_ROUTER_ABI,
  UNISWAP_V2_ROUTER_ABI,
  UNISWAP_V3_SWAP_ROUTER_02_ABI,
} from "@/config/abis";
import { BASE_V3_VENUES, UNISWAP_V3_ROUTER_BASE } from "@/config/contracts";
import { BASE_MAINNET_TOKENS } from "@/config/tokens";

import { encodeV3Path } from "./bot-market-snapshot";
import {
  admitVenueQuotes,
  AERODROME_ROUTER,
  isV3Route,
  quoteSmartRoutes,
  routeCandidates,
  routeQuoteCall,
  routeSwapCall,
  SPONSORED_ROUTE_VENUES,
  v3RouteFees,
} from "./smart-routing";

const weth = BASE_MAINNET_TOKENS.find((t) => t.symbol === "WETH")!;
const usdc = BASE_MAINNET_TOKENS.find((t) => t.symbol === "USDC")!;
const cbbtc = BASE_MAINNET_TOKENS.find((t) => t.symbol === "cbBTC")!;

describe("Executable router plans", () => {
  it("excludes venue outliers before best-route selection", () => {
    const routes = routeCandidates(usdc, weth);
    const route = (venue: "Uniswap V2" | "Aerodrome" | "PancakeSwap V2") =>
      routes.find((candidate) => candidate.venue === venue)!;
    const result = admitVenueQuotes([
      { route: route("Uniswap V2"), output: 2_250n },
      { route: route("Aerodrome"), output: 2_200n },
      { route: route("PancakeSwap V2"), output: 320n },
    ]);
    expect(result.admitted.map((quote) => quote.route.venue)).toEqual(["Uniswap V2", "Aerodrome"]);
    expect(result.excluded.map((quote) => quote.route.venue)).toEqual(["PancakeSwap V2"]);
  });

  it("does not infer safety from fewer than three independent venues", () => {
    const quotes = routeCandidates(usdc, weth)
      .filter((route) => ["Uniswap V2", "Aerodrome"].includes(route.venue))
      .map((route, index) => ({ route, output: index ? 1n : 100n }));
    expect(admitVenueQuotes(quotes).excluded).toEqual([]);
  });

  describe("with probe quotes, a large trade", () => {
    const routes = routeCandidates(usdc, weth);
    type Venue = "Uniswap V3" | "Uniswap V2" | "Aerodrome" | "PancakeSwap V2" | "BaseSwap";
    const at = (venue: Venue, output: bigint) => ({
      route: routes.find((candidate) => candidate.venue === venue)!,
      output,
    });
    const trade = 1_000_000n;
    const probe = (quotes: Array<ReturnType<typeof at>>) => ({
      amount: 1_000n,
      tradeAmount: trade,
      quotes,
    });
    // Market: 47_600 per unit. The probe sells 1/1000 of the trade.
    const marketProbe = probe([
      at("Uniswap V3", 47_600_000n),
      at("Aerodrome", 47_500_000n),
      at("Uniswap V2", 46_100_000n),
      at("PancakeSwap V2", 1_480_000n),
      at("BaseSwap", 1_580_000n),
    ]);

    it("keeps the deep venue that the trade-size median wrongly excluded (1 cbBTC → $1,388 regression)", () => {
      const full = [
        at("Uniswap V3", 47_600_000_000n),
        at("Aerodrome", 18_200_000_000n),
        at("Uniswap V2", 1_388_000_000n),
        at("PancakeSwap V2", 1_500_000n),
        at("BaseSwap", 1_100_000n),
      ];
      expect(admitVenueQuotes(full).excluded.map((q) => q.route.venue)).toContain("Uniswap V3");
      const result = admitVenueQuotes(full, marketProbe);
      expect(result.admitted[0]!.route.venue).toBe("Uniswap V3");
      expect(result.admitted.map((q) => q.route.venue)).toEqual([
        "Uniswap V3",
        "Aerodrome",
        "Uniswap V2",
      ]);
      expect(result.excluded.map((q) => q.route.venue)).toEqual(["PancakeSwap V2", "BaseSwap"]);
    });

    it("still excludes an off-market pool whose probe price is too high, even if its trade-size output is low", () => {
      const result = admitVenueQuotes(
        [
          at("Uniswap V3", 47_000_000_000n),
          at("Aerodrome", 40_000_000_000n),
          at("Uniswap V2", 5_000_000_000n),
        ],
        probe([
          at("Uniswap V3", 47_600_000n),
          at("Aerodrome", 47_500_000n),
          at("Uniswap V2", 90_000_000n),
        ])
      );
      expect(result.excluded.map((q) => q.route.venue)).toEqual(["Uniswap V2"]);
    });

    it("excludes a trade-size quote that pays more than the market price allows", () => {
      const result = admitVenueQuotes(
        [
          at("Uniswap V3", 47_000_000_000n),
          at("Aerodrome", 46_000_000_000n),
          at("Uniswap V2", 70_000_000_000n),
        ],
        probe(
          [at("Uniswap V3", 47_600_000n), at("Aerodrome", 47_500_000n)].concat([
            at("BaseSwap", 47_400_000n),
          ])
        )
      );
      expect(result.admitted[0]!.route.venue).toBe("Uniswap V3");
      expect(result.excluded.map((q) => q.route.venue)).toEqual(["Uniswap V2"]);
    });

    it("falls back to the trade-size gate when probe outputs are too small to compare or too few venues answered", () => {
      const full = [at("Uniswap V3", 2_250n), at("Aerodrome", 2_200n), at("PancakeSwap V2", 320n)];
      const tiny = probe([at("Uniswap V3", 2n), at("Aerodrome", 2n), at("PancakeSwap V2", 1n)]);
      expect(admitVenueQuotes(full, tiny)).toEqual(admitVenueQuotes(full));
      const few = probe([at("Uniswap V3", 47_600_000n), at("Aerodrome", 47_500_000n)]);
      expect(admitVenueQuotes(full, few)).toEqual(admitVenueQuotes(full));
    });
  });

  describe("quoteSmartRoutes probing", () => {
    const routes = routeCandidates(usdc, weth);
    const venueOutput = (venue: string, deep: bigint, thin: bigint) =>
      venue === "Uniswap V3" ? deep : venue === "Aerodrome" || venue === "Uniswap V2" ? thin : 0n;
    const answer = (
      amount: bigint,
      call: { functionName: string; args: readonly unknown[] },
      i: number
    ) => {
      const venue = routes[i]!.venue;
      const output =
        amount === 1_000_000_000n
          ? venueOutput(venue, 47_600_000_000n, 1_000_000_000n)
          : venueOutput(venue, 47_600_000n, 47_000_000n);
      return output === 0n
        ? { status: "failure" as const, error: new Error("no pool") }
        : {
            status: "success" as const,
            result: isV3Route(routes[i]!) ? [output, 0n, 0, 0n] : [1n, output],
          };
    };
    const client = (probeFails = false) => {
      const multicall = vi.fn(
        async ({
          contracts,
        }: {
          contracts: Array<{ functionName: string; args: readonly unknown[] }>;
        }) => {
          const first = contracts[0]!;
          const amount = (
            first.functionName === "getAmountsOut"
              ? first.args[0]
              : ((first.args[0] as { amountIn?: bigint }).amountIn ?? first.args[1])
          ) as bigint;
          if (probeFails && multicall.mock.calls.length > 1) throw new Error("rpc down");
          return contracts.map((c, i) => answer(amount, c, i));
        }
      );
      return { getBlockNumber: vi.fn(async () => 100n), multicall };
    };

    it("probes only when the trade-size gate excludes a venue, then routes to the deep venue", async () => {
      const c = client();
      const result = await quoteSmartRoutes(c as never, usdc, weth, 1_000_000_000n);
      expect(c.multicall).toHaveBeenCalledTimes(2);
      expect(c.multicall.mock.calls[1]![0]).toMatchObject({ blockNumber: 100n });
      expect(result.best!.route.venue).toBe("Uniswap V3");
      expect(result.excluded).toEqual([]);
    });

    it("keeps the trade-size decision when the probe call fails", async () => {
      const c = client(true);
      const result = await quoteSmartRoutes(c as never, usdc, weth, 1_000_000_000n);
      expect(c.multicall).toHaveBeenCalledTimes(2);
      expect(result.excluded.map((q) => q.route.venue)).toContain("Uniswap V3");
    });
  });

  it("compares Uniswap V3 fee tiers, Uniswap V2, and Aerodrome pools without degenerate wrapped routes", () => {
    const routes = routeCandidates(usdc, weth);
    expect(routes.filter((r) => SPONSORED_ROUTE_VENUES.includes(r.venue))).toHaveLength(7);
    expect(routes.filter((r) => r.venue === "Uniswap V3").map((r) => r.fee)).toEqual([
      100, 500, 3000, 10000,
    ]);
    expect(routes.filter((r) => r.venue === "Uniswap V2")).toHaveLength(1);
    expect(routes.filter((r) => r.venue === "Aerodrome").map((r) => r.stable)).toEqual([
      [false],
      [true],
    ]);
    expect(routeCandidates(weth, { ...weth, kind: "native", address: "native" })).toEqual([]);
    expect(routeCandidates(usdc, { ...weth, chainId: 1 })).toEqual([]);
  });

  describe("encodes the selected router's path and preserves minimum output", () => {
    const routes = routeCandidates(usdc, weth, SPONSORED_ROUTE_VENUES);
    const swapCall = (route: (typeof routes)[number]) =>
      routeSwapCall(route, usdc, weth, 1000000n, 300000000000000n, AERODROME_ROUTER, 2000000000n);

    it("on Uniswap V3", () => {
      expect(routes.some((route) => route.venue === "Uniswap V3")).toBe(true);
      for (const route of routes) {
        if (route.venue !== "Uniswap V3") continue;
        const call = swapCall(route);
        const decoded = decodeFunctionData({
          abi: UNISWAP_V3_SWAP_ROUTER_02_ABI,
          data: encodeFunctionData(call),
        });
        expect(decoded.functionName).toBe("multicall");
        if (decoded.functionName !== "multicall") throw new Error("Expected deadline multicall");
        expect(decoded.args[0]).toBe(2000000000n);
        const swap = decodeFunctionData({
          abi: UNISWAP_V3_SWAP_ROUTER_02_ABI,
          data: decoded.args[1][0]!,
        });
        expect(swap.functionName).toBe("exactInputSingle");
        const params = swap.args?.[0] as {
          tokenIn: string;
          tokenOut: string;
          fee: number;
          amountIn: bigint;
          amountOutMinimum: bigint;
          recipient: string;
        };
        expect(params.tokenIn.toLowerCase()).toBe(usdc.address.toLowerCase());
        expect(params.tokenOut.toLowerCase()).toBe(weth.address.toLowerCase());
        expect(params.fee).toBe(route.fee);
        expect(params.amountIn).toBe(1000000n);
        expect(params.amountOutMinimum).toBe(300000000000000n);
        expect(call.address).toBe(UNISWAP_V3_ROUTER_BASE);
      }
    });

    it("on router-path venues", () => {
      const pathRoutes = routes.filter((route) => route.venue !== "Uniswap V3");
      expect(pathRoutes.length).toBeGreaterThan(0);
      for (const route of pathRoutes) {
        const call = swapCall(route);
        const decoded = decodeFunctionData({
          abi: route.venue === "Aerodrome" ? AERODROME_ROUTER_ABI : UNISWAP_V2_ROUTER_ABI,
          data: encodeFunctionData(call),
        });
        expect(decoded.functionName).toBe("swapExactTokensForTokens");
        expect(decoded.args?.[1]).toBe(300000000000000n);
        expect(call.address).toBe(route.router);
      }
    });

    it("with Aerodrome's route struct", () => {
      expect(routes.some((route) => route.venue === "Aerodrome")).toBe(true);
      for (const route of routes) {
        if (route.venue !== "Aerodrome") continue;
        const decoded = decodeFunctionData({
          abi: AERODROME_ROUTER_ABI,
          data: encodeFunctionData(swapCall(route)),
        });
        expect(decoded.args?.[2]).toEqual([
          {
            from: usdc.address,
            to: weth.address,
            stable: route.stable[0],
            factory: "0x420DD381b31aEf6683db6B902084cB0FFECe40Da",
          },
        ]);
      }
    });
  });

  it("encodes native ETH trades correctly for Uniswap V3", () => {
    const nativeEth = { ...weth, kind: "native" as const, address: "native" as const };
    const [v3Route] = routeCandidates(nativeEth, usdc).filter((r) => r.venue === "Uniswap V3");
    expect(v3Route).toBeDefined();

    // Native ETH -> USDC
    const ethToTokenCall = routeSwapCall(
      v3Route!,
      nativeEth,
      usdc,
      100000000000000n,
      100000n,
      AERODROME_ROUTER,
      2000000000n
    );
    expect(ethToTokenCall.value).toBe(100000000000000n);
    const decodedBuy = decodeFunctionData({
      abi: UNISWAP_V3_SWAP_ROUTER_02_ABI,
      data: encodeFunctionData(ethToTokenCall),
    });
    expect(decodedBuy.functionName).toBe("multicall");
    if (decodedBuy.functionName !== "multicall") throw new Error("Expected deadline multicall");
    expect(decodedBuy.args[0]).toBe(2000000000n);
    expect(
      decodeFunctionData({ abi: UNISWAP_V3_SWAP_ROUTER_02_ABI, data: decodedBuy.args[1][1]! })
        .functionName
    ).toBe("refundETH");

    // USDC -> Native ETH (multicall with unwrapWETH9)
    const tokenToEthCall = routeSwapCall(
      routeCandidates(usdc, nativeEth).find((r) => r.venue === "Uniswap V3")!,
      usdc,
      nativeEth,
      1000000n,
      300000000000000n,
      AERODROME_ROUTER,
      2000000000n
    );
    const decodedSell = decodeFunctionData({
      abi: UNISWAP_V3_SWAP_ROUTER_02_ABI,
      data: encodeFunctionData(tokenToEthCall),
    });
    expect(decodedSell.functionName).toBe("multicall");
    if (decodedSell.functionName !== "multicall") throw new Error("Expected deadline multicall");
    const swap = decodeFunctionData({
      abi: UNISWAP_V3_SWAP_ROUTER_02_ABI,
      data: decodedSell.args[1][0]!,
    });
    if (swap.functionName !== "exactInputSingle") throw new Error("Expected swap");
    expect(swap.args[0].recipient).toBe("0x0000000000000000000000000000000000000002");
    const unwrap = decodeFunctionData({
      abi: UNISWAP_V3_SWAP_ROUTER_02_ABI,
      data: decodedSell.args[1][1]!,
    });
    expect(unwrap.functionName).toBe("unwrapWETH9");
    expect(unwrap.args).toEqual([300000000000000n, AERODROME_ROUTER]);
  });
  it("rejects wrong-chain, mismatched-route and unprotected V3 swaps", () => {
    const route = routeCandidates(usdc, weth)[0]!;
    expect(() => routeSwapCall(route, usdc, weth, 1n, 0n, AERODROME_ROUTER, 1n)).toThrow();
    expect(() => routeSwapCall(route, weth, usdc, 1n, 1n, AERODROME_ROUTER, 1n)).toThrow();
    expect(() =>
      routeSwapCall(route, { ...usdc, chainId: 1 }, weth, 1n, 1n, AERODROME_ROUTER, 1n)
    ).toThrow();
  });

  it("quotes two-hop Uniswap V3 paths through WETH and USDC across every fee-tier pair", () => {
    const multi = routeCandidates(usdc, cbbtc).filter(
      (r) => r.venue === "Uniswap V3" && r.path.length === 3
    );
    expect(multi).toHaveLength(16);
    expect(multi.every((r) => r.fee === undefined && r.fees?.length === 2)).toBe(true);
    expect(new Set(multi.map((r) => r.fees!.join("-"))).size).toBe(16);
    expect(multi.every((r) => r.path[1] === weth.address)).toBe(true);

    const route = multi.find((r) => r.fees![0] === 500 && r.fees![1] === 3000)!;
    expect(v3RouteFees(route)).toEqual([500, 3000]);
    const quote = routeQuoteCall(route, 1_000_000n);
    expect(quote.functionName).toBe("quoteExactInput");
    expect(quote.args).toEqual([encodeV3Path(route.path, [500, 3000]), 1_000_000n]);
  });

  it("executes a two-hop V3 route with exactInput on the quoted path and minimum", () => {
    const route = routeCandidates(usdc, cbbtc).find(
      (r) => r.venue === "Uniswap V3" && r.fees?.join() === "500,3000"
    )!;
    const call = routeSwapCall(route, usdc, cbbtc, 1_000_000n, 900n, AERODROME_ROUTER, 7n);
    const decoded = decodeFunctionData({
      abi: UNISWAP_V3_SWAP_ROUTER_02_ABI,
      data: encodeFunctionData(call),
    });
    if (decoded.functionName !== "multicall") throw new Error("Expected deadline multicall");
    expect(decoded.args[0]).toBe(7n);
    expect(decoded.args[1]).toHaveLength(1);
    const swap = decodeFunctionData({
      abi: UNISWAP_V3_SWAP_ROUTER_02_ABI,
      data: decoded.args[1][0]!,
    });
    if (swap.functionName !== "exactInput") throw new Error("Expected exactInput");
    expect(swap.args[0]).toEqual({
      path: encodeV3Path(
        [usdc.address, weth.address, cbbtc.address] as Array<`0x${string}`>,
        [500, 3000]
      ).toLowerCase(),
      recipient: AERODROME_ROUTER,
      amountIn: 1_000_000n,
      amountOutMinimum: 900n,
    });
  });

  it("adds PancakeSwap, SushiSwap and BaseSwap on Base only, with each venue's fee tiers", () => {
    const routes = routeCandidates(usdc, weth);
    expect(routes.filter((r) => r.venue === "PancakeSwap V3").map((r) => r.fee)).toEqual([
      100, 500, 2500, 10000,
    ]);
    expect(routes.filter((r) => r.venue === "SushiSwap V3").map((r) => r.fee)).toEqual([
      100, 500, 3000, 10000,
    ]);
    for (const venue of ["PancakeSwap V2", "SushiSwap V2", "BaseSwap"] as const)
      expect(routes.filter((r) => r.venue === venue)).toHaveLength(1);

    const ethereum = (token: typeof usdc) => ({ ...token, chainId: 1 });
    expect(
      routeCandidates(ethereum(usdc), ethereum(weth)).filter(
        (r) => !["Uniswap V3", "Uniswap V2"].includes(r.venue)
      )
    ).toEqual([]);
  });

  it("limits two-hop fork routes and keeps the sponsored venue filter", () => {
    const multi = routeCandidates(usdc, cbbtc).filter(
      (r) => r.venue === "SushiSwap V3" && r.path.length === 3 && r.path[1] === weth.address
    );
    expect(multi.map((r) => r.fees!.join("-"))).toEqual([
      "500-500",
      "500-3000",
      "3000-500",
      "3000-3000",
    ]);
    expect(
      routeCandidates(usdc, weth, SPONSORED_ROUTE_VENUES).every((r) =>
        SPONSORED_ROUTE_VENUES.includes(r.venue)
      )
    ).toBe(true);
  });

  it("quotes fork V3 routes on that venue's own quoter", () => {
    for (const venue of ["PancakeSwap V3", "SushiSwap V3"] as const) {
      const route = routeCandidates(usdc, weth).find((r) => r.venue === venue)!;
      expect(isV3Route(route)).toBe(true);
      expect(routeQuoteCall(route, 1n).address).toBe(BASE_V3_VENUES[venue].quoter);
    }
  });

  it("encodes PancakeSwap V3 like SwapRouter02 with its 0.25% tier", () => {
    const route = routeCandidates(usdc, weth).find(
      (r) => r.venue === "PancakeSwap V3" && r.fee === 2500
    )!;
    const call = routeSwapCall(route, usdc, weth, 1_000_000n, 900n, AERODROME_ROUTER, 7n);
    expect(call.address).toBe(BASE_V3_VENUES["PancakeSwap V3"].router);
    const decoded = decodeFunctionData({
      abi: UNISWAP_V3_SWAP_ROUTER_02_ABI,
      data: encodeFunctionData(call),
    });
    if (decoded.functionName !== "multicall") throw new Error("Expected deadline multicall");
    expect(decoded.args[0]).toBe(7n);
    const swap = decodeFunctionData({
      abi: UNISWAP_V3_SWAP_ROUTER_02_ABI,
      data: decoded.args[1][0]!,
    });
    if (swap.functionName !== "exactInputSingle") throw new Error("Expected swap");
    expect(swap.args[0].fee).toBe(2500);
    expect(() =>
      routeSwapCall({ ...route, fee: 3000 }, usdc, weth, 1n, 1n, AERODROME_ROUTER, 1n)
    ).toThrow();
  });

  it("encodes SushiSwap V3 with the deadline in params and a plain multicall", () => {
    const route = routeCandidates(usdc, weth).find(
      (r) => r.venue === "SushiSwap V3" && r.fee === 500
    )!;
    const call = routeSwapCall(route, usdc, weth, 1_000_000n, 900n, AERODROME_ROUTER, 7n);
    const decoded = decodeFunctionData({
      abi: SUSHI_V3_SWAP_ROUTER_ABI,
      data: encodeFunctionData(call),
    });
    if (decoded.functionName !== "multicall") throw new Error("Expected plain multicall");
    const swap = decodeFunctionData({ abi: SUSHI_V3_SWAP_ROUTER_ABI, data: decoded.args[0][0]! });
    if (swap.functionName !== "exactInputSingle") throw new Error("Expected swap");
    expect(swap.args[0].deadline).toBe(7n);
    expect(swap.args[0].amountOutMinimum).toBe(900n);
    expect(swap.args[0].recipient).toBe(AERODROME_ROUTER);
  });

  it("keeps SushiSwap V3 native sells in the router until unwrapWETH9", () => {
    const nativeEth = { ...weth, kind: "native" as const, address: "native" as const };
    const route = routeCandidates(usdc, nativeEth).find((r) => r.venue === "SushiSwap V3")!;
    const call = routeSwapCall(route, usdc, nativeEth, 1_000_000n, 900n, AERODROME_ROUTER, 7n);
    const decoded = decodeFunctionData({
      abi: SUSHI_V3_SWAP_ROUTER_ABI,
      data: encodeFunctionData(call),
    });
    if (decoded.functionName !== "multicall") throw new Error("Expected plain multicall");
    const swap = decodeFunctionData({ abi: SUSHI_V3_SWAP_ROUTER_ABI, data: decoded.args[0][0]! });
    if (swap.functionName !== "exactInputSingle") throw new Error("Expected swap");
    expect(swap.args[0].recipient).toBe("0x0000000000000000000000000000000000000000");
    const unwrap = decodeFunctionData({
      abi: UNISWAP_V3_SWAP_ROUTER_02_ABI,
      data: decoded.args[0][1]!,
    });
    expect(unwrap.functionName).toBe("unwrapWETH9");
    expect(unwrap.args).toEqual([900n, AERODROME_ROUTER]);
  });

  it("rejects malformed multi-hop V3 routes", () => {
    const route = routeCandidates(usdc, cbbtc).find(
      (r) => r.venue === "Uniswap V3" && r.path.length === 3
    )!;
    const call = (r: typeof route) => routeSwapCall(r, usdc, cbbtc, 1n, 1n, AERODROME_ROUTER, 1n);
    expect(() => call({ ...route, fees: [500] })).toThrow();
    expect(() => call({ ...route, fees: [500, 2500] })).toThrow();
    expect(() => call({ ...route, fee: 500 })).toThrow();
    expect(() =>
      call({ ...route, path: [route.path[0]!, route.path[1]!, weth.address as `0x${string}`] })
    ).toThrow();
    expect(() =>
      call({
        ...route,
        path: [...route.path, usdc.address as `0x${string}`],
        fees: [500, 500, 500],
      })
    ).toThrow();
  });
});
