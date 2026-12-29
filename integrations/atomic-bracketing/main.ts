// Installed into mev-authority/src/plugins/atomic-bracketing/ by install.ps1.
// Pending-order 3-tx bracketing model stays shadow-only; OperatorSwapSettlement supports guarded live canary sales via private relays.
import fs from "node:fs";
import path from "node:path";

import {
  createPublicClient,
  decodeFunctionData,
  getAddress,
  http,
  keccak256,
  parseAbi,
  zeroAddress,
} from "viem";
import { mainnet } from "viem/chains";

import { Journal, loadJson, MonitorSummaryBuilder, saveJson, sleep } from "../../core.js";

import { evaluate } from "./model.js";
import {
  APPROVED_MAINNET_OPERATOR,
  APPROVED_MAINNET_OPERATORS,
  DEFAULT_PRIVATE_RELAY_URLS,
  executeOperatorSettlement,
  fileSettlementRiskStore,
  type LiveSettlementConfig,
  loadLiveSettlementConfig,
  MAINNET_USDC,
  previewOperatorSettlement,
  SettlementRiskGuard,
} from "./operator-settlement.js";

import type { Address, Hex } from "viem";
import type { PluginContext } from "../../plugin.js";

const routerAbi = parseAbi([
  "function factory() view returns (address)",
  "function WETH() view returns (address)",
  "function swapExactETHForTokens(uint256 amountOutMin,address[] path,address to,uint256 deadline) payable returns (uint256[])",
  "function swapExactTokensForTokens(uint256 amountIn,uint256 amountOutMin,address[] path,address to,uint256 deadline) returns (uint256[])",
]);
const factoryAbi = parseAbi(["function getPair(address,address) view returns (address)"]);
const pairAbi = parseAbi([
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function getReserves() view returns (uint112 reserve0,uint112 reserve1,uint32 blockTimestampLast)",
]);
const settlementViewAbi = parseAbi(["function operator() view returns (address)"]);

export function jsonSafe(value: unknown): Record<string, unknown> {
  return JSON.parse(
    JSON.stringify(value, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v))
  ) as Record<string, unknown>;
}

export function targetOrder(input: Hex, value: bigint, weth: Address, timestamp: bigint) {
  let decoded;
  try {
    decoded = decodeFunctionData({ abi: routerAbi, data: input });
  } catch {
    return null;
  }
  let amount: bigint, min: bigint, pathArgs: readonly Address[], deadline: bigint;
  if (decoded.functionName === "swapExactETHForTokens") {
    [min, pathArgs, , deadline] = decoded.args;
    amount = value;
  } else if (decoded.functionName === "swapExactTokensForTokens") {
    [amount, min, pathArgs, , deadline] = decoded.args;
    if (value !== 0n) return null;
  } else return null;
  if (
    amount <= 0n ||
    min <= 0n ||
    pathArgs.length !== 2 ||
    deadline <= timestamp ||
    pathArgs[0]!.toLowerCase() !== weth.toLowerCase() ||
    pathArgs[1]!.toLowerCase() === weth.toLowerCase()
  )
    return null;
  return { amount, min, token: pathArgs[1]! };
}

function relayHosts(raw: string | undefined): string[] {
  return (raw || DEFAULT_PRIVATE_RELAY_URLS.join(","))
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((u) => {
      try {
        return new URL(u).host;
      } catch {
        return "invalid-relay";
      }
    });
}

export async function start(ctx: PluginContext): Promise<void> {
  const env = ctx.env;
  if (env.BRACKET_MODE && env.BRACKET_MODE !== "shadow")
    throw new Error(
      "Only BRACKET_MODE=shadow is supported; reference executor is not production verified"
    );
  const settlementMode = env.SETTLEMENT_MODE || "shadow";
  if (settlementMode !== "shadow" && settlementMode !== "live")
    throw new Error("SETTLEMENT_MODE must be shadow or live");

  const dataDir = env.DATA_DIR || "data/atomic-bracketing";
  let liveConfig: LiveSettlementConfig | null = null;
  let riskGuard: SettlementRiskGuard | null = null;
  if (settlementMode === "live") {
    liveConfig = loadLiveSettlementConfig({ ...env, DATA_DIR: dataDir });
    riskGuard = new SettlementRiskGuard(
      liveConfig.maxLossPerSaleWei,
      liveConfig.dailyLossLimitWei,
      liveConfig.maxConsecutiveFailures,
      fileSettlementRiskStore(path.join(dataDir, "settlement-risk.json"))
    );
  }

  const rpc = env.BRACKET_RPC_URL || env.ETH_RPC_URL;
  if (!rpc || !env.BRACKET_ROUTER)
    throw new Error("BRACKET_RPC_URL (or ETH_RPC_URL) and BRACKET_ROUTER required");
  const router = getAddress(env.BRACKET_ROUTER);
  const capital = BigInt(env.BRACKET_MAX_CAPITAL_WEI || "0");
  const gasUnits = BigInt(env.BRACKET_GAS_UNITS || "250000");
  const tipBps = BigInt(env.BRACKET_TIP_BPS || "9000");
  const minNetWei = BigInt(env.BRACKET_MIN_NET_WEI || "1000000000000000");
  const pollMs = Number(env.BRACKET_POLL_MS || "4000");
  const maxCandidates = Number(env.BRACKET_MAX_CANDIDATES || "10");
  if (
    capital <= 0n ||
    gasUnits <= 0n ||
    tipBps < 0n ||
    tipBps > 10000n ||
    minNetWei < 0n ||
    !Number.isInteger(pollMs) ||
    pollMs < 1000 ||
    !Number.isInteger(maxCandidates) ||
    maxCandidates < 1 ||
    maxCandidates > 100
  )
    throw new Error("Invalid BRACKET_* settings (capital must be positive)");
  const client = createPublicClient({
    chain: mainnet,
    transport: http(rpc, { timeout: 10000, retryCount: 0 }),
  });
  if ((await client.getChainId()) !== 1)
    throw new Error("Bracketing requires Ethereum mainnet chain 1");
  const [factory, weth] = await Promise.all([
    client.readContract({ address: router, abi: routerAbi, functionName: "factory" }),
    client.readContract({ address: router, abi: routerAbi, functionName: "WETH" }),
  ]);
  if (weth.toLowerCase() !== "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2")
    throw new Error("Router WETH mismatch");

  if (liveConfig) {
    const [deployedCode, onChainOperator] = await Promise.all([
      client.getCode({ address: liveConfig.contractAddress }),
      client.readContract({
        address: liveConfig.contractAddress,
        abi: settlementViewAbi,
        functionName: "operator",
      }),
    ]);
    if (
      !deployedCode ||
      deployedCode === "0x" ||
      keccak256(deployedCode) !== liveConfig.expectedCodeHash
    )
      throw new Error("OperatorSwapSettlement runtime bytecode hash mismatch");
    if (getAddress(onChainOperator) !== liveConfig.operatorAddress)
      throw new Error("OperatorSwapSettlement on-chain operator mismatch");
  }

  const summary = new MonitorSummaryBuilder("atomic-bracketing", 0n);
  if (settlementMode === "live") summary.s.mode = "live";
  summary.backfill(0n, 0n, true);
  const telemetry = {
    version: 1,
    mode: "shadow",
    submissionEnabled: false,
    chainId: 1,
    router,
    factory,
    weth,
    model: "Uniswap V2 997/1000; heuristic integer search",
    pendingAt: null as string | null,
    lastError: null as string | null,
    evaluated: 0,
    feasible: 0,
    dropped: 0,
    recent: [] as Array<Record<string, unknown>>,
  };
  const settlementTelemetry = {
    mode: settlementMode,
    privateSubmissionOnly: true,
    operator: liveConfig
      ? liveConfig.operatorAddress
      : getAddress(env.SETTLEMENT_OPERATOR_ADDRESS || APPROVED_MAINNET_OPERATOR),
    approvedOperators: liveConfig
      ? liveConfig.approvedOperators
      : (env.SETTLEMENT_APPROVED_OPERATORS || APPROVED_MAINNET_OPERATORS.join(","))
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
          .map((a) => getAddress(a)),
    contract: liveConfig
      ? liveConfig.contractAddress
      : env.OPERATOR_SETTLEMENT_ADDRESS
        ? getAddress(env.OPERATOR_SETTLEMENT_ADDRESS)
        : null,
    relays: liveConfig
      ? liveConfig.relayUrls.map((u) => new URL(u).host)
      : relayHosts(env.SETTLEMENT_RELAY_URLS),
    allowlist: liveConfig ? liveConfig.tokenAllowlist : [MAINNET_USDC],
    maxAmountIn: liveConfig
      ? liveConfig.maxAmountIn.toString()
      : (env.SETTLEMENT_MAX_AMOUNT_IN ?? null),
    risk: riskGuard ? riskGuard.snapshot() : null,
    lastExecution: loadJson<Record<string, unknown>>(dataDir, "operator-settlement-live.json"),
  };
  Object.assign(summary.s, { bracketing: telemetry, settlement: settlementTelemetry });
  ctx.register(summary);
  const journal = new Journal(dataDir);

  let lastOrderPayload: string | null = null;
  const runLiveOrder = async (orderJson: string) => {
    if (!liveConfig || !riskGuard) return;
    lastOrderPayload = orderJson;
    const result = await executeOperatorSettlement(
      client,
      { ...env, DATA_DIR: dataDir, OPERATOR_SETTLEMENT_ORDER: orderJson },
      { riskGuard }
    );
    settlementTelemetry.risk = riskGuard.snapshot();
    // The host serves summaries with plain JSON.stringify; raw bigints there crash the whole host.
    settlementTelemetry.lastExecution = jsonSafe(result);
    saveJson(dataDir, "operator-settlement-live.json", result);
    journal.write({ type: "operator-settlement", ...result });
    summary.write(dataDir);
  };

  if (env.OPERATOR_SETTLEMENT_ORDER !== undefined && env.OPERATOR_SETTLEMENT_ORDER.trim() !== "") {
    if (settlementMode === "live") {
      await runLiveOrder(env.OPERATOR_SETTLEMENT_ORDER);
    } else {
      const result = await previewOperatorSettlement(client, env);
      saveJson(dataDir, "operator-settlement-preview.json", result);
    }
  } else if (env.OPERATOR_SETTLEMENT_ORDER !== undefined && settlementMode !== "live") {
    const result = await previewOperatorSettlement(client, env);
    saveJson(dataDir, "operator-settlement-preview.json", result);
  }

  const orderFile = path.join(dataDir, "operator-settlement-order.json");
  const seen = new Set<string>();
  let seenHead: Hex | null = null;
  for (;;) {
    try {
      if (settlementMode === "live" && riskGuard) {
        settlementTelemetry.risk = riskGuard.snapshot();
        if (fs.existsSync(orderFile)) {
          const rawOrder = fs.readFileSync(orderFile, "utf8").trim();
          if (rawOrder && rawOrder !== lastOrderPayload) {
            await runLiveOrder(rawOrder);
          }
        }
      }
      const head = await client.getBlock();
      // A stalled provider must not get a fresh block heartbeat from repeated polling.
      if (head.hash !== seenHead) {
        seen.clear();
        seenHead = head.hash;
        summary.block(head.number, { markets: 1, positions: 0, hot: 0, liquidatable: [] });
      }
      const pending = await client.getBlock({ blockTag: "pending", includeTransactions: true });
      telemetry.pendingAt = new Date().toISOString();
      const candidates = pending.transactions.filter(
        (tx) =>
          typeof tx !== "string" &&
          tx.blockNumber === null &&
          tx.to?.toLowerCase() === router.toLowerCase() &&
          !seen.has(tx.hash)
      );
      telemetry.dropped += Math.max(0, candidates.length - maxCandidates);
      for (const tx of candidates.slice(0, maxCandidates)) {
        if (typeof tx === "string") continue;
        seen.add(tx.hash);
        const order = targetOrder(tx.input, tx.value, weth, pending.timestamp);
        if (!order) continue;
        const pair = await client.readContract({
          address: factory,
          abi: factoryAbi,
          functionName: "getPair",
          args: [weth, order.token],
          blockNumber: head.number,
        });
        if (pair === zeroAddress) continue;
        const [token0, token1, reserves] = await Promise.all([
          client.readContract({
            address: pair,
            abi: pairAbi,
            functionName: "token0",
            blockNumber: head.number,
          }),
          client.readContract({
            address: pair,
            abi: pairAbi,
            functionName: "token1",
            blockNumber: head.number,
          }),
          client.readContract({
            address: pair,
            abi: pairAbi,
            functionName: "getReserves",
            blockNumber: head.number,
          }),
        ]);
        const forward = token0.toLowerCase() === weth.toLowerCase();
        if ((forward ? token1 : token0).toLowerCase() !== order.token.toLowerCase()) continue;
        const baseFee = head.baseFeePerGas ?? 0n;
        const plan = evaluate({
          reserveWeth: reserves[forward ? 0 : 1],
          reserveToken: reserves[forward ? 1 : 0],
          targetIn: order.amount,
          targetMinOut: order.min,
          capital,
          gasPriceWei: (baseFee * 9n) / 8n + 1n + (tx.maxPriorityFeePerGas ?? 0n),
          gasUnits,
          tipBps,
          minNetWei,
        });
        // Reject a reorg while reading reserves. The model does not simulate other pending orders.
        if ((await client.getBlock({ blockNumber: head.number })).hash !== head.hash) continue;
        const row = {
          t: new Date().toISOString(),
          tx: tx.hash,
          pair,
          stateBlock: head.number.toString(),
          stateHash: head.hash,
          ...plan,
        };
        telemetry.evaluated++;
        if (plan.feasible) telemetry.feasible++;
        telemetry.recent = [row, ...telemetry.recent].slice(0, 10);
        journal.write({ type: "bracket-model", ...row });
      }
      telemetry.lastError = null;
    } catch {
      // RPC exception messages may contain credential-bearing URLs; never publish them.
      telemetry.lastError = "Pending-order scan failed; check RPC support, router and pool state";
      summary.s.totals.errors++;
    }
    summary.write(dataDir);
    await sleep(pollMs);
  }
}
