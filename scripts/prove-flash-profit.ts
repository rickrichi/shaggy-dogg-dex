/** Read-only market test. No keys, signing clients, state overrides, or broadcasts. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  type Address,
  createPublicClient,
  decodeErrorResult,
  decodeEventLog,
  decodeFunctionResult,
  encodeFunctionData,
  erc20Abi,
  fallback,
  formatEther,
  formatUnits,
  http,
  parseAbi,
  parseUnits,
  serializeTransaction,
  toHex,
} from "viem";
import { base } from "viem/chains";

import {
  AERO_CL_FACTORY_BASE,
  AERO_CL_SWAP_ROUTER,
  AERO_CL_TICK_SPACINGS,
  AERO_METAQUOTER,
  AERODROME_CL_FACTORY_BASE,
  AERODROME_CL_QUOTER_BASE,
  AERODROME_CL_ROUTER_BASE,
  AERODROME_CL_TICK_SPACINGS,
  UNISWAP_V3_FACTORY_BASE,
  UNISWAP_V3_QUOTER_V2_BASE,
  UNISWAP_V3_ROUTER_BASE,
} from "../src/config/contracts";
import { TRIANGULAR_CANDIDATES } from "../src/config/triangular-candidates";
import { flashPremium, readAavePremiumBps } from "../src/lib/amm/flash-routes";
import { fetchForensicScanContext } from "../src/lib/amm/profitability-forensics";
import {
  type CycleSeed,
  poolLabel,
  quoteVenueCycles,
  venueCycleSteps,
} from "../src/lib/amm/venue-cycles";

import { profitCycleSteps, profitPoolLabel, quoteProfitCycles } from "./lib/profit-venues";

const expanded = process.argv.includes("--expanded");
const searchConfig = JSON.parse(readFileSync("config/base-profit-search.json", "utf8"));
const candidateTokens: Array<{
  symbol: string;
  address: Address;
  decimals: number;
  group: string;
}> = [
  ...TRIANGULAR_CANDIDATES.map((t) => ({
    ...t,
    group: t.symbol === "USDT" ? "USD" : t.symbol === "cbBTC" ? "BTC" : "OTHER",
  })),
  ...(expanded
    ? searchConfig.tokens.map((t: { symbol: string; address: Address; group: string }) => ({
        ...t,
        decimals: 18,
      }))
    : []),
];

const ROUTER: Address = "0xe0d49ac193c56aa8fc11e90d97e13c80b23d12e5";
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const WETH: Address = "0x4200000000000000000000000000000000000006";
const artifact = JSON.parse(
  readFileSync(
    "contracts/out/AtomicFlashArbitrageRouter.sol/AtomicFlashArbitrageRouter.json",
    "utf8"
  )
);
const rpc = process.env.BASE_RPC_HTTP || "https://base-rpc.publicnode.com";
const client = createPublicClient({
  chain: base,
  transport: fallback(
    [
      http(rpc, { timeout: 15_000, retryCount: 0 }),
      http("https://mainnet.base.org", { timeout: 15_000, retryCount: 0 }),
      http("https://base.drpc.org", { timeout: 15_000, retryCount: 0 }),
    ],
    { retryCount: 1 }
  ),
});
const venues = {
  uniswapV3Quoter: UNISWAP_V3_QUOTER_V2_BASE,
  uniswapV3Router: UNISWAP_V3_ROUTER_BASE,
  uniswapV3Factory: UNISWAP_V3_FACTORY_BASE,
  aerodromeRouter: "0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43" as Address,
  aerodromeFactory: "0x420DD381b31aEf6683db6B902084cB0FFECe40Da" as Address,
  aerodromeCl: {
    quoter: AERODROME_CL_QUOTER_BASE,
    router: AERODROME_CL_ROUTER_BASE,
    factory: AERODROME_CL_FACTORY_BASE,
    tickSpacings: AERODROME_CL_TICK_SPACINGS,
  },
  aeroCl: {
    factory: AERO_CL_FACTORY_BASE,
    quoter: AERO_METAQUOTER,
    router: AERO_CL_SWAP_ROUTER,
    tickSpacings: AERO_CL_TICK_SPACINGS,
  },
  weth: WETH,
  usdc: USDC,
  candidates: candidateTokens,
};
const feeAbi = parseAbi([
  "function getL1Fee(bytes) view returns (uint256)",
  "function getOperatorFee(uint256) view returns (uint256)",
]);
const output = resolve(
  process.argv.slice(2).find((arg) => !arg.startsWith("--")) ||
    `dogfood-output/flash-profit-${new Date().toISOString().replace(/[:.]/g, "-")}`
);
mkdirSync(output, { recursive: true });
const json = (v: unknown) =>
  JSON.stringify(v, (_, value) => (typeof value === "bigint" ? value.toString() : value), 2);
const log = (event: string, data: object) =>
  console.log(JSON.stringify({ at: new Date().toISOString(), event, ...data }));
const errorText = (e: unknown) => {
  let v = e as { shortMessage?: string; message?: string; cause?: unknown; data?: unknown };
  const parts: string[] = [];
  for (let i = 0; v && i < 8; i++, v = v.cause as typeof v) {
    if (v.shortMessage || v.message) parts.push(v.shortMessage || v.message || "");
  }
  return parts.join(" | ").slice(0, 1600);
};
const tokenSymbol = (a: string) =>
  a.toLowerCase() === USDC.toLowerCase()
    ? "USDC"
    : a.toLowerCase() === WETH.toLowerCase()
      ? "WETH"
      : candidateTokens.find((t) => t.address.toLowerCase() === a.toLowerCase())?.symbol || a;

async function main() {
  if ((await client.getChainId()) !== 8453) throw new Error("Expected Base mainnet");
  const ctx = await fetchForensicScanContext(client, POOL, venues);
  const blockNumber = ctx.blockNumber;
  const [admin, actualPool, code, premiumBps] = await Promise.all([
    ctx.client.readContract({
      address: ROUTER,
      abi: artifact.abi,
      functionName: "admin",
    }) as Promise<Address>,
    ctx.client.readContract({
      address: ROUTER,
      abi: artifact.abi,
      functionName: "aavePool",
    }) as Promise<Address>,
    client.getCode({ address: ROUTER, blockNumber }),
    readAavePremiumBps(ctx.client, POOL),
  ]);
  if (
    actualPool.toLowerCase() !== POOL.toLowerCase() ||
    code?.toLowerCase() !== artifact.deployedBytecode.object.toLowerCase()
  )
    throw new Error("Deployed router differs from the evaluated build/pool");
  const metadata = await ctx.client.multicall({
    allowFailure: true,
    contracts: candidateTokens.flatMap((t) => [
      { address: t.address, abi: erc20Abi, functionName: "symbol" },
      { address: t.address, abi: erc20Abi, functionName: "decimals" },
    ]),
  });
  for (let i = 0; i < candidateTokens.length; i++) {
    const symbol = metadata[i * 2],
      decimals = metadata[i * 2 + 1],
      token = candidateTokens[i]!;
    if (
      symbol?.status !== "success" ||
      decimals?.status !== "success" ||
      typeof symbol.result !== "string" ||
      typeof decimals.result !== "number" ||
      symbol.result.toLowerCase() !== token.symbol.toLowerCase()
    )
      throw new Error(`Token metadata could not be verified: ${token.symbol}`);
    token.decimals = decimals.result;
  }
  const holdings = await ctx.client.multicall({
    allowFailure: false,
    contracts: [USDC, WETH, ...candidateTokens.map((t) => t.address)].map((address) => ({
      address,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [ROUTER],
    })),
  });
  if (holdings.some((balance) => balance !== 0n))
    throw new Error(
      "Router has existing token inventory: profit attribution would be contaminated"
    );
  const nonce = await client.getTransactionCount({ address: admin, blockNumber });
  const started = new Date().toISOString();
  const context = {
    chainId: 8453,
    router: ROUTER,
    admin,
    pool: POOL,
    blockNumber,
    blockHash: ctx.blockHash,
    blockTimestamp: new Date(Number(ctx.blockTimestamp) * 1000).toISOString(),
    premiumBps,
    ethUsd: ctx.ethUsd,
    usdcUsd: ctx.usdcUsd,
    gasPriceWei: ctx.gasPriceWei,
    existingRouterInventory: holdings,
    venues,
    expanded,
    sparkPsmEnabled: expanded && process.argv.includes("--psm"),
    tokenMetadata: candidateTokens,
    tokenSources: expanded ? searchConfig.sources : ["src/config/triangular-candidates.ts"],
    scanStartedAt: started,
    method:
      "Pinned real liquidity; no market changes or state overrides; eth_simulateV1 from authorized admin; simulated results, no broadcast",
  };
  writeFileSync(resolve(output, "context.json"), json(context));
  log("verified_context", {
    block: blockNumber.toString(),
    admin,
    premiumBps,
    ethUsd: ctx.ethUsd,
    output,
  });

  interface Tag {
    asset: "USDC" | "WETH";
    notionalUsdc: number;
    direction: string;
  }
  const sizes: number[] = expanded
    ? searchConfig.notionalUsdc
    : [100, 500, 1000, 2500, 5000, 10000, 25000, 50000];
  const rows: any[] = [];
  const coverage: any[] = [];
  for (const asset of (process.argv.includes("--usdc-only")
    ? ["USDC"]
    : process.argv.includes("--weth-only")
      ? ["WETH"]
      : ["USDC", "WETH"]) as Array<"USDC" | "WETH">) {
    const start = asset === "USDC" ? USDC : WETH;
    const other = asset === "USDC" ? WETH : USDC;
    const seeds: Array<CycleSeed<Tag>> = sizes.flatMap((notionalUsdc) => {
      const principal =
        asset === "USDC"
          ? parseUnits(String(notionalUsdc), 6)
          : parseUnits(((notionalUsdc * ctx.usdcUsd) / ctx.ethUsd).toFixed(18), 18);
      const seed = (tokens: Address[], direction: string) => ({
        principal,
        tokens,
        tag: { asset, notionalUsdc, direction },
      });
      const paths = [
        seed([start, other, start], "roundtrip"),
        ...candidateTokens.flatMap((t) => [
          seed([start, t.address, start], "roundtrip"),
          seed([start, other, t.address, start], "forward triangle"),
          seed([start, t.address, other, start], "reverse triangle"),
        ]),
      ];
      if (expanded)
        for (const a of candidateTokens)
          for (const b of candidateTokens) {
            const groupA = a.group === "FX" ? "USD" : a.group;
            const groupB = b.group === "FX" ? "USD" : b.group;
            if (groupA !== "OTHER" && groupA === groupB && a.address !== b.address)
              paths.push(seed([start, a.address, b.address, start], `${groupA} peer triangle`));
          }
      const unique = new Map(paths.map((p) => [p.tokens.map((t) => t.toLowerCase()).join("/"), p]));
      return [...unique.values()].filter(
        (p) =>
          !process.argv.includes("--psm-only") ||
          p.tokens.some((a) =>
            [
              "0x820c137fa70c8691f0e44dc420a5e53c168921dc",
              "0x5875eee11cf8398102fdad704c9e96607675467a",
            ].includes(a.toLowerCase())
          )
      );
    });
    const rpcCoverage = { retries: 0, unavailable: 0 };
    log("search_started", { asset, seeds: seeds.length, sizes });
    const scanHeartbeat = setInterval(
      () => log("search_progress", { asset, seeds: seeds.length }),
      20_000
    );
    const result = await (
      expanded
        ? quoteProfitCycles(ctx.client, venues, seeds, rpcCoverage, process.argv.includes("--psm"))
        : quoteVenueCycles(ctx.client, venues, seeds, rpcCoverage)
    ).finally(() => clearInterval(scanHeartbeat));
    if ("byPair" in result)
      writeFileSync(resolve(output, `pools-${asset}.json`), json(result.byPair));
    coverage.push({
      asset,
      seeds: seeds.length,
      quotedCycles: result.cycles.length,
      quoteCalls: result.quoteCalls,
      pairs: result.poolsByPair,
      poolOptions: "poolOptions" in result ? result.poolOptions : null,
      ...rpcCoverage,
    });
    for (const cycle of result.cycles) {
      const premium = flashPremium(cycle.principal, premiumBps);
      const edge = cycle.amountOut - cycle.principal - premium;
      const decimals = asset === "USDC" ? 6 : 18;
      rows.push({
        ...cycle,
        premium,
        edge,
        edgeUsd:
          Number(formatUnits(edge, decimals)) * (asset === "USDC" ? ctx.usdcUsd : ctx.ethUsd),
        path: cycle.tokens.map(tokenSymbol).join(" → "),
        pools: cycle.hops.map((h) =>
          expanded
            ? profitPoolLabel(h.pool as Parameters<typeof profitPoolLabel>[0])
            : poolLabel(h.pool as Parameters<typeof poolLabel>[0])
        ),
        principalFormatted: formatUnits(cycle.principal, decimals),
        outputFormatted: formatUnits(cycle.amountOut, decimals),
      });
    }
    rows.sort((a, b) => b.edgeUsd - a.edgeUsd);
    log("search_finished", {
      ...coverage.at(-1),
      positive: rows.filter((r) => r.edge > 0n).length,
      best: rows.slice(0, 3).map((r) => ({
        path: r.path,
        asset: r.tag.asset,
        size: r.principalFormatted,
        edgeUsd: r.edgeUsd,
        pools: r.pools,
      })),
    });
    writeFileSync(resolve(output, "quotes.json"), json({ context, coverage, rows }));
  }

  // Check the best size for each positive route (up to 60), plus representative losses.
  const positiveGroups = new Map<string, (typeof rows)[number]>();
  for (const row of rows.filter((r) => r.edge > 0n)) {
    const key = `${row.tag.asset}:${row.path}:${row.pools.join("/")}`;
    if (!positiveGroups.has(key)) positiveGroups.set(key, row);
  }
  const positives = [...positiveGroups.values()].slice(0, 60);
  const candidates = [...positives];
  for (const asset of ["USDC", "WETH"])
    for (const size of [25, 100, 1000, 10000, 50000]) {
      const row = rows.find((r) => r.tag.asset === asset && r.tag.notionalUsdc === size);
      if (row && !candidates.includes(row)) candidates.push(row);
    }
  const simulations: any[] = [];
  const heartbeat = setInterval(
    () => log("simulation_progress", { completed: simulations.length, total: candidates.length }),
    20_000
  );
  try {
    for (const row of candidates) {
      const asset = row.tag.asset === "USDC" ? USDC : WETH;
      const decimals = row.tag.asset === "USDC" ? 6 : 18;
      const recipientBefore = await ctx.client.readContract({
        address: asset,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [admin],
      });
      const steps = expanded
        ? profitCycleSteps(venues, row.hops, 0n, ROUTER, ctx.blockTimestamp + 3600n)
        : venueCycleSteps(venues, row.hops, 0n, ROUTER, ctx.blockTimestamp + 3600n);
      const args = [asset, row.principal, 0n, admin, steps] as const;
      const data = encodeFunctionData({
        abi: artifact.abi,
        functionName: "executeGenericArbitrage",
        args,
      });
      const record: any = {
        path: row.path,
        asset: row.tag.asset,
        notionalUsdc: row.tag.notionalUsdc,
        principal: row.principal,
        quoteOutput: row.amountOut,
        quotedEdgeUsd: row.edgeUsd,
        pools: row.pools,
        data,
        steps,
        blockNumber,
      };
      try {
        // Each call in the simulated block shares the state of the preceding call.
        // No stateOverrides or blockOverrides are supplied.
        const raw = (await client.request({
          method: "eth_simulateV1" as any,
          params: [
            {
              blockStateCalls: [
                {
                  calls: [
                    { from: admin, to: ROUTER, data, gas: toHex(8_000_000n) },
                    {
                      from: admin,
                      to: asset,
                      data: encodeFunctionData({
                        abi: erc20Abi,
                        functionName: "balanceOf",
                        args: [admin],
                      }),
                    },
                    {
                      from: admin,
                      to: asset,
                      data: encodeFunctionData({
                        abi: erc20Abi,
                        functionName: "balanceOf",
                        args: [ROUTER],
                      }),
                    },
                  ],
                },
              ],
              validation: false,
              traceTransfers: false,
            },
            toHex(blockNumber),
          ] as any,
        })) as any;
        record.rawSimulation = raw;
        const call = raw[0]?.calls?.[0];
        if (!call) throw new Error("RPC omitted simulated call result");
        record.gasUsed = BigInt(call.gasUsed);
        record.status = call.status === "0x1" ? "PASSED" : "REVERTED";
        if (record.status === "REVERTED") {
          record.error = call.error;
          try {
            record.revert = decodeErrorResult({
              abi: artifact.abi,
              data: call.error?.data || call.returnData,
            });
          } catch {
            record.revertData = call.returnData;
          }
        } else {
          const recipientAfter = decodeFunctionResult({
            abi: erc20Abi,
            functionName: "balanceOf",
            data: raw[0].calls[1].returnData,
          });
          const routerAfter = decodeFunctionResult({
            abi: erc20Abi,
            functionName: "balanceOf",
            data: raw[0].calls[2].returnData,
          });
          const paid = recipientAfter - recipientBefore;
          record.recipientBefore = recipientBefore;
          record.recipientAfter = recipientAfter;
          record.routerBorrowedAssetAfter = routerAfter;
          record.paid = paid;
          record.paidFormatted = formatUnits(paid, decimals);
          record.routerEvents = call.logs
            .filter((l: any) => l.address.toLowerCase() === ROUTER.toLowerCase())
            .map((l: any) => decodeEventLog({ abi: artifact.abi, topics: l.topics, data: l.data }));
          const maxFeePerGas = ctx.gasPriceWei * 2n;
          const serialized = serializeTransaction(
            {
              chainId: 8453,
              type: "eip1559",
              nonce,
              gas: (record.gasUsed * 125n) / 100n,
              maxFeePerGas,
              maxPriorityFeePerGas: 1_000_000n,
              to: ROUTER,
              value: 0n,
              data,
            },
            { r: `0x${"11".repeat(32)}`, s: `0x${"22".repeat(32)}`, yParity: 0 }
          );
          try {
            const gasOracle: Address = "0x420000000000000000000000000000000000000F";
            const [l1Fee, operatorFee] = await Promise.all([
              ctx.client.readContract({
                address: gasOracle,
                abi: feeAbi,
                functionName: "getL1Fee",
                args: [serialized],
              }),
              ctx.client.readContract({
                address: gasOracle,
                abi: feeAbi,
                functionName: "getOperatorFee",
                args: [record.gasUsed],
              }),
            ]);
            const l2Fee = record.gasUsed * ctx.gasPriceWei;
            const total = l2Fee + l1Fee + operatorFee;
            const buffered =
              ((record.gasUsed * 125n) / 100n) * maxFeePerGas + (l1Fee + operatorFee) * 3n;
            const paidUsd =
              Number(formatUnits(paid, decimals)) *
              (row.tag.asset === "USDC" ? ctx.usdcUsd : ctx.ethUsd);
            record.fees = {
              gasPriceWei: ctx.gasPriceWei,
              l2Fee,
              l1Fee,
              operatorFee,
              totalWei: total,
              totalEth: formatEther(total),
              totalUsd: Number(formatEther(total)) * ctx.ethUsd,
              bufferedWei: buffered,
              bufferedUsd: Number(formatEther(buffered)) * ctx.ethUsd,
              method:
                "Actual simulated gas; pinned Base gas oracle, signed-length placeholder transaction; L2 price observed at scan start; estimates",
            };
            record.netUsd = paidUsd - record.fees.totalUsd;
            record.bufferedNetUsd = paidUsd - record.fees.bufferedUsd;
            record.profitProvenInSimulation =
              paid > 0n && routerAfter === 0n && record.bufferedNetUsd > 0;
          } catch (e) {
            record.feeError = errorText(e);
            record.profitProvenInSimulation = false;
          }
        }
      } catch (e) {
        record.status = "RPC_ERROR";
        record.error = errorText(e);
      }
      simulations.push(record);
      log("simulation", {
        path: record.path,
        asset: record.asset,
        notionalUsdc: record.notionalUsdc,
        status: record.status,
        quotedEdgeUsd: record.quotedEdgeUsd,
        paid: record.paidFormatted,
        netUsd: record.netUsd,
        bufferedNetUsd: record.bufferedNetUsd,
        revert: record.revert,
        feeError: record.feeError,
        error: record.error,
      });
      writeFileSync(resolve(output, "simulations.json"), json({ context, simulations }));
    }
  } finally {
    clearInterval(heartbeat);
  }
  const canonical = await client.getBlock({ blockNumber });
  if (canonical.hash !== ctx.blockHash)
    throw new Error("Pinned block reorganized; results invalid");
  const summary = {
    context,
    coverage,
    totalSeeds: coverage.reduce((n, c) => n + c.seeds, 0),
    quotedCycles: rows.length,
    rpcCoverageComplete: coverage.every((c) => c.unavailable === 0),
    quoteCalls: coverage.reduce((n, c) => n + c.quoteCalls + c.retries, 0),
    positiveQuotes: rows.filter((r) => r.edge > 0n).length,
    simulations: simulations.map(
      ({ rawSimulation: _raw, data: _data, steps: _steps, ...rest }) => rest
    ),
    simulatedProfitable: simulations.filter((r) => r.profitProvenInSimulation).length,
    realizedProfit: null,
    broadcasts: 0,
    completedAt: new Date().toISOString(),
    caveats: [
      "Bounded token/venue/size search, not a proof that no arbitrage exists elsewhere or later",
      "Quotes choose maximum output, not minimum gas; market state and fee estimates can change before inclusion",
      "Positive simulations are hypothetical, not realized profit; no mainnet transaction was sent",
      expanded
        ? "Expanded search uses exact quoted intermediate inputs without a slippage buffer; simulation is tied to the pinned state"
        : "Mixed-venue steps leave a 2 bps intermediate buffer; its residual tokens are excluded from profit",
    ],
  };
  writeFileSync(resolve(output, "summary.json"), json(summary));
  log("complete", {
    output,
    totalSeeds: summary.totalSeeds,
    quotedCycles: rows.length,
    positiveQuotes: summary.positiveQuotes,
    simulatedProfitable: summary.simulatedProfitable,
    bestQuotes: rows.slice(0, 5).map((r) => ({
      asset: r.tag.asset,
      path: r.path,
      size: r.principalFormatted,
      edgeUsd: r.edgeUsd,
      pools: r.pools,
    })),
  });
}
main().catch((e) => {
  writeFileSync(
    resolve(output, "error.json"),
    json({ error: errorText(e), at: new Date().toISOString() })
  );
  console.error(errorText(e));
  process.exitCode = 1;
});
