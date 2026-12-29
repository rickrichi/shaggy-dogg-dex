import fs from "node:fs";
import path from "node:path";

import {
  BaseError,
  ContractFunctionRevertedError,
  decodeEventLog,
  encodeFunctionData,
  getAddress,
  keccak256,
  maxUint256,
  numberToHex,
  parseAbi,
  parseTransaction,
  recoverTransactionAddress,
  stringToHex,
  TransactionReceiptNotFoundError,
  zeroAddress,
} from "viem";
import { type PrivateKeyAccount,privateKeyToAccount } from "viem/accounts";

import type { Address, Hex, PublicClient } from "viem";

export const APPROVED_MAINNET_OPERATORS: readonly Address[] = [
  "0x804E445427A0B867278a838C2d81a93A3A3200Be",
  "0x9dC0a2E92cC1f08050D2c5F560A45229CcF47C98",
  "0x88D67A5fEAafd4501B0E3510ebb3533b7d8245f2",
  "0xb28f30A08dDC6B8B9F3D36349cC47EfbF51AB365",
  "0x317fC8aC8e5f912d020a7f708Aa3924F1007C71D",
  "0x9d59061818fA9c3Bc3EfB74cfC7cd7cB6897F335",
  "0x88315fb3A3dC6ce4c997caeCdc74637C72857d28",
  "0xCA49914DF14fD811eD2155f2454C4C04B2519e3a",
] as const;
export const APPROVED_MAINNET_OPERATOR: Address = APPROVED_MAINNET_OPERATORS[0]!;
export const MAINNET_UNISWAP_V2_ROUTER: Address = "0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D";
export const MAINNET_WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
export const MAINNET_USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
export const DEFAULT_PRIVATE_RELAY_URLS = [
  "https://relay.flashbots.net",
  "https://rpc.titanbuilder.xyz",
  "https://rpc.beaverbuild.org",
  "https://rpc.quasar.win",
] as const;

const abi = parseAbi([
  "function operator() view returns (address)",
  "function paused() view returns (bool)",
  "function settle(address tokenIn,uint256 amountIn,uint256 minWethOut,uint256 deadline) returns (uint256 received)",
  "event Settled(address indexed operator,address indexed tokenIn,uint256 amountIn,uint256 wethReceived)",
  "error InvalidOrder()",
  "error Unauthorized()",
  "error TokenCallFailed()",
  "error UnexpectedBalanceChange()",
  "error SettlementPaused()",
]);

const routerAbi = parseAbi([
  "function factory() view returns (address)",
  "function WETH() view returns (address)",
]);
const factoryAbi = parseAbi(["function getPair(address,address) view returns (address)"]);
const pairAbi = parseAbi([
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function getReserves() view returns (uint112 reserve0,uint112 reserve1,uint32 blockTimestampLast)",
]);

function amount(value: unknown) {
  if (typeof value !== "string" || !/^[1-9][0-9]{0,77}$/.test(value) || BigInt(value) > maxUint256)
    throw new Error("Invalid unsigned amount");
  return BigInt(value);
}

function nonNegativeAmount(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^(0|[1-9][0-9]{0,77})$/.test(value) ||
    BigInt(value) > maxUint256
  )
    throw new Error("Invalid unsigned integer");
  return BigInt(value);
}

function positiveInt(value: unknown, min: number, max: number) {
  if (typeof value !== "string" || !/^[1-9][0-9]{0,8}$/.test(value))
    throw new Error("Invalid positive integer");
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error("Integer out of bounds");
  return n;
}

function address(value: unknown): Address {
  if (typeof value !== "string") throw new Error("Missing address");
  const result = getAddress(value.trim());
  if (result === zeroAddress) throw new Error("Zero address");
  return result;
}

export interface SettlementOrder {
  operator: Address;
  tokenIn: Address;
  amountIn: bigint;
  minWethOut: bigint;
  deadline: bigint;
}

export function readOrder(json: string): SettlementOrder {
  const row = JSON.parse(json);
  const keys = ["operator", "tokenIn", "amountIn", "minWethOut", "deadline"];
  if (
    !row ||
    Object.keys(row).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(row, key))
  )
    throw new Error("Invalid operator order fields");
  return {
    operator: address(row.operator),
    tokenIn: address(row.tokenIn),
    amountIn: amount(row.amountIn),
    minWethOut: amount(row.minWethOut),
    deadline: amount(row.deadline),
  };
}

export interface SettlementRiskState {
  day: string;
  realizedLossWei: string;
  salesLanded: number;
  revertedCount: number;
  consecutiveFailures: number;
  haltedReason: string | null;
  updatedAt: string;
}

export interface SettlementRiskSnapshot {
  utcDay: string;
  halted: boolean;
  reason: string | null;
  realizedLossWei: string;
  dailyLossLimitWei: string;
  maxLossPerSaleWei: string;
  salesLanded: number;
  revertedCount: number;
  consecutiveFailures: number;
  maxConsecutiveFailures: number;
}

export interface SettlementRiskStore {
  load(): { state: SettlementRiskState | null; corruptedReason: string | null };
  save(state: SettlementRiskState): void;
}

const utcDayOf = (now = new Date()) => now.toISOString().slice(0, 10);

export function fileSettlementRiskStore(file: string): SettlementRiskStore {
  return {
    load() {
      let text: string;
      try {
        text = fs.readFileSync(file, "utf8");
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT")
          return { state: null, corruptedReason: null };
        return { state: null, corruptedReason: "Unreadable settlement risk store" };
      }
      try {
        const s = JSON.parse(text) as SettlementRiskState;
        if (
          !s ||
          typeof s !== "object" ||
          typeof s.day !== "string" ||
          !/^\d{4}-\d{2}-\d{2}$/.test(s.day) ||
          typeof s.realizedLossWei !== "string" ||
          !/^(0|[1-9][0-9]*)$/.test(s.realizedLossWei) ||
          !Number.isInteger(s.salesLanded) ||
          s.salesLanded < 0 ||
          !Number.isInteger(s.revertedCount) ||
          s.revertedCount < 0 ||
          !Number.isInteger(s.consecutiveFailures) ||
          s.consecutiveFailures < 0 ||
          (s.haltedReason !== null && typeof s.haltedReason !== "string")
        )
          return { state: null, corruptedReason: "Corrupted settlement risk store" };
        return { state: s, corruptedReason: null };
      } catch {
        return { state: null, corruptedReason: "Corrupted settlement risk store" };
      }
    },
    save(state) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      const fd = fs.openSync(tmp, "w");
      try {
        fs.writeSync(fd, JSON.stringify(state));
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmp, file);
    },
  };
}

export class SettlementRiskGuard {
  private day: string;
  private lossWei = 0n;
  private salesLanded = 0;
  private revertedCount = 0;
  private consecutiveFailures = 0;
  private haltedReason: string | null = null;
  private corrupted = false;

  constructor(
    readonly maxLossPerSaleWei: bigint,
    readonly dailyLossLimitWei: bigint,
    readonly maxConsecutiveFailures: number,
    private readonly store?: SettlementRiskStore,
    now = new Date()
  ) {
    if (maxLossPerSaleWei <= 0n || dailyLossLimitWei <= 0n || maxConsecutiveFailures < 1)
      throw new Error("Settlement risk limits must be positive");
    this.day = utcDayOf(now);
    const loaded = store?.load();
    if (loaded?.corruptedReason) {
      this.corrupted = true;
      this.haltedReason = loaded.corruptedReason;
      return;
    }
    const saved = loaded?.state;
    if (saved && saved.day === this.day) {
      this.lossWei = BigInt(saved.realizedLossWei);
      this.salesLanded = saved.salesLanded;
      this.revertedCount = saved.revertedCount;
      this.consecutiveFailures = saved.consecutiveFailures;
      this.haltedReason = saved.haltedReason;
      this.evaluateLimits();
    }
    this.persist(now);
  }

  private persist(now = new Date()) {
    if (this.corrupted) return;
    this.store?.save({
      day: this.day,
      realizedLossWei: this.lossWei.toString(),
      salesLanded: this.salesLanded,
      revertedCount: this.revertedCount,
      consecutiveFailures: this.consecutiveFailures,
      haltedReason: this.haltedReason,
      updatedAt: now.toISOString(),
    });
  }

  private rollDay(now = new Date()) {
    if (this.corrupted) return;
    const next = utcDayOf(now);
    if (next === this.day) return;
    this.day = next;
    this.lossWei = 0n;
    this.salesLanded = 0;
    this.revertedCount = 0;
    this.consecutiveFailures = 0;
    this.haltedReason = null;
    this.persist(now);
  }

  private evaluateLimits() {
    if (this.haltedReason !== null) return;
    if (this.lossWei >= this.dailyLossLimitWei) {
      this.haltedReason = "Daily loss limit reached";
    } else if (this.consecutiveFailures >= this.maxConsecutiveFailures) {
      this.haltedReason = "Consecutive failure limit reached";
    }
  }

  checkPreSign(
    worstCaseSaleLossWei: bigint,
    expectedSaleLossWei = 0n,
    now = new Date()
  ): { allowed: boolean; reason: string | null } {
    if (worstCaseSaleLossWei < 0n || expectedSaleLossWei < 0n)
      return { allowed: false, reason: "Negative loss estimate" };
    this.rollDay(now);
    this.evaluateLimits();
    if (this.haltedReason !== null) return { allowed: false, reason: this.haltedReason };
    const saleRisk =
      worstCaseSaleLossWei > expectedSaleLossWei ? worstCaseSaleLossWei : expectedSaleLossWei;
    if (saleRisk > this.maxLossPerSaleWei)
      return { allowed: false, reason: "Per-sale loss limit exceeded" };
    if (this.lossWei + saleRisk > this.dailyLossLimitWei)
      return { allowed: false, reason: "Projected daily loss limit exceeded" };
    return { allowed: true, reason: null };
  }

  recordLanded(realizedLossWei: bigint, now = new Date()) {
    this.rollDay(now);
    this.salesLanded++;
    this.consecutiveFailures = 0;
    if (realizedLossWei > 0n) this.lossWei += realizedLossWei;
    this.evaluateLimits();
    this.persist(now);
  }

  recordReverted(gasLossWei: bigint, now = new Date()) {
    this.rollDay(now);
    this.revertedCount++;
    this.consecutiveFailures++;
    if (gasLossWei > 0n) this.lossWei += gasLossWei;
    this.evaluateLimits();
    this.persist(now);
  }

  recordSubmissionFailure(now = new Date()) {
    this.rollDay(now);
    this.consecutiveFailures++;
    this.evaluateLimits();
    this.persist(now);
  }

  snapshot(now = new Date()): SettlementRiskSnapshot {
    this.rollDay(now);
    return {
      utcDay: this.day,
      halted: this.haltedReason !== null,
      reason: this.haltedReason,
      realizedLossWei: this.lossWei.toString(),
      dailyLossLimitWei: this.dailyLossLimitWei.toString(),
      maxLossPerSaleWei: this.maxLossPerSaleWei.toString(),
      salesLanded: this.salesLanded,
      revertedCount: this.revertedCount,
      consecutiveFailures: this.consecutiveFailures,
      maxConsecutiveFailures: this.maxConsecutiveFailures,
    };
  }
}

export interface LiveSettlementConfig {
  contractAddress: Address;
  expectedCodeHash: Hex;
  operatorAddress: Address;
  approvedOperators: Address[];
  operatorAccount: PrivateKeyAccount;
  authAccount: PrivateKeyAccount;
  relayUrls: string[];
  tokenAllowlist: Address[];
  routerAddress: Address;
  maxAmountIn: bigint;
  maxLossPerSaleWei: bigint;
  dailyLossLimitWei: bigint;
  maxConsecutiveFailures: number;
  priorityFeeWei: bigint;
  bundleBlocks: number;
  dataDir: string;
}

function parseRelayUrls(raw: string | undefined, readRpcUrl: string | undefined): string[] {
  const entries = (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (entries.length === 0) throw new Error("SETTLEMENT_RELAY_URLS required");
  const readOrigin = readRpcUrl ? normalizeEndpoint(readRpcUrl) : null;
  const out: string[] = [];
  for (const entry of entries) {
    const parsed = new URL(entry);
    const isLocal =
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost");
    if (parsed.protocol !== "https:" && !isLocal)
      throw new Error("Private relay URL must use HTTPS");
    if (readOrigin && normalizeEndpoint(entry) === readOrigin)
      throw new Error("Private relay URL must not match public read RPC");
    if (!out.includes(entry)) out.push(entry);
  }
  return out;
}

function normalizeEndpoint(url: string): string {
  const u = new URL(url);
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}`.toLowerCase();
}

export function loadLiveSettlementConfig(env: NodeJS.ProcessEnv): LiveSettlementConfig {
  if (env.LIVE_CONFIRM !== "I_UNDERSTAND_LOSSES_ARE_POSSIBLE")
    throw new Error("LIVE_CONFIRM required");
  const contractAddress = address(env.OPERATOR_SETTLEMENT_ADDRESS);
  const expectedHash = env.OPERATOR_SETTLEMENT_CODE_HASH;
  if (!expectedHash || !/^0x[0-9a-fA-F]{64}$/.test(expectedHash))
    throw new Error("OPERATOR_SETTLEMENT_CODE_HASH required");
  const operatorAddress = address(env.SETTLEMENT_OPERATOR_ADDRESS);
  const approvedRaw = (env.SETTLEMENT_APPROVED_OPERATORS || APPROVED_MAINNET_OPERATORS.join(","))
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (approvedRaw.length === 0) throw new Error("Empty approved operator allowlist");
  const approvedOperators = approvedRaw.map((item) => address(item));
  if (!approvedOperators.some((op) => op === operatorAddress))
    throw new Error("SETTLEMENT_OPERATOR_ADDRESS is not in SETTLEMENT_APPROVED_OPERATORS");
  const operatorKey = env.OPERATOR_PRIVATE_KEY;
  if (!operatorKey || !/^0x[0-9a-fA-F]{64}$/.test(operatorKey))
    throw new Error("OPERATOR_PRIVATE_KEY required");
  const operatorAccount = privateKeyToAccount(operatorKey as Hex);
  if (operatorAccount.address !== operatorAddress)
    throw new Error("OPERATOR_PRIVATE_KEY does not match SETTLEMENT_OPERATOR_ADDRESS");
  const authKey = env.FLASHBOTS_AUTH_KEY || env.PBS_AUTH_PRIVATE_KEY;
  if (!authKey || !/^0x[0-9a-fA-F]{64}$/.test(authKey))
    throw new Error("FLASHBOTS_AUTH_KEY required");
  const authAccount = privateKeyToAccount(authKey as Hex);
  if (authAccount.address === operatorAddress)
    throw new Error("FLASHBOTS_AUTH_KEY must differ from operator key");
  const relayUrls = parseRelayUrls(
    env.SETTLEMENT_RELAY_URLS,
    env.BRACKET_RPC_URL || env.ETH_RPC_URL
  );
  const routerAddress = address(env.BRACKET_ROUTER || MAINNET_UNISWAP_V2_ROUTER);
  const allowlistRaw = (env.SETTLEMENT_TOKEN_ALLOWLIST || MAINNET_USDC)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (allowlistRaw.length === 0) throw new Error("Empty token allowlist");
  const tokenAllowlist = allowlistRaw.map((item) => {
    const token = address(item);
    if (token.toLowerCase() === MAINNET_WETH.toLowerCase())
      throw new Error("WETH cannot be in tokenIn allowlist");
    return token;
  });
  const maxAmountIn = amount(env.SETTLEMENT_MAX_AMOUNT_IN);
  const maxLossPerSaleWei = amount(env.SETTLEMENT_MAX_LOSS_PER_SALE_WEI);
  const dailyLossLimitWei = amount(env.SETTLEMENT_DAILY_LOSS_LIMIT_WEI);
  const maxConsecutiveFailures = positiveInt(
    env.SETTLEMENT_MAX_CONSECUTIVE_FAILURES ?? "3",
    1,
    100
  );
  const priorityFeeWei = nonNegativeAmount(env.SETTLEMENT_PRIORITY_FEE_WEI ?? "1000000000");
  if (priorityFeeWei > 50_000_000_000n) throw new Error("Priority fee exceeds cap");
  const bundleBlocks = positiveInt(env.SETTLEMENT_BUNDLE_BLOCKS ?? "5", 1, 10);
  return {
    contractAddress,
    expectedCodeHash: expectedHash.toLowerCase() as Hex,
    operatorAddress,
    approvedOperators,
    operatorAccount,
    authAccount,
    relayUrls,
    tokenAllowlist,
    routerAddress,
    maxAmountIn,
    maxLossPerSaleWei,
    dailyLossLimitWei,
    maxConsecutiveFailures,
    priorityFeeWei,
    bundleBlocks,
    dataDir: env.DATA_DIR || "data/atomic-bracketing",
  };
}

export async function flashbotsBundleSignature(
  auth: PrivateKeyAccount,
  body: string
): Promise<string> {
  const digest = keccak256(stringToHex(body));
  const signature = await auth.signMessage({ message: digest });
  return `${auth.address}:${signature}`;
}

export function computeSaleLossBounds(params: {
  amountIn: bigint;
  reserveToken: bigint;
  reserveWeth: bigint;
  minWethOut: bigint;
  simulatedReceived: bigint;
  simulatedGasUsed: bigint;
  gasLimit: bigint;
  expectedEffectiveGasPrice: bigint;
  maxFeePerGas: bigint;
}) {
  if (params.reserveToken <= 0n || params.reserveWeth <= 0n) throw new Error("Empty pair reserves");
  // Ceiling spot reference value in WETH wei so realized/projected loss is never underestimated.
  const referenceWethWei =
    (params.amountIn * params.reserveWeth + params.reserveToken - 1n) / params.reserveToken;
  const maxGasCostWei = params.gasLimit * params.maxFeePerGas;
  const expectedGasCostWei = params.simulatedGasUsed * params.expectedEffectiveGasPrice;
  const expectedLossWei =
    referenceWethWei + expectedGasCostWei > params.simulatedReceived
      ? referenceWethWei + expectedGasCostWei - params.simulatedReceived
      : 0n;
  const floorLossWei =
    referenceWethWei + maxGasCostWei > params.minWethOut
      ? referenceWethWei + maxGasCostWei - params.minWethOut
      : 0n;
  const worstCaseLossWei = floorLossWei > maxGasCostWei ? floorLossWei : maxGasCostWei;
  return { referenceWethWei, maxGasCostWei, expectedGasCostWei, expectedLossWei, worstCaseLossWei };
}

interface ExecutedOrderStore {
  orders: Record<string, { at: string; txHash: Hex; status: string }>;
}

function loadExecutedOrders(dataDir: string): ExecutedOrderStore {
  try {
    const parsed = JSON.parse(
      fs.readFileSync(path.join(dataDir, "operator-settlement-executed.json"), "utf8")
    ) as ExecutedOrderStore;
    if (parsed && typeof parsed === "object" && parsed.orders && typeof parsed.orders === "object")
      return parsed;
  } catch {
    // Missing file on first run.
  }
  return { orders: {} };
}

function saveExecutedOrders(dataDir: string, store: ExecutedOrderStore) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, "operator-settlement-executed.json");
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeSync(fd, JSON.stringify(store));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

export interface ExecuteSettlementOptions {
  riskGuard?: SettlementRiskGuard;
  fetchImpl?: typeof fetch;
  signTransaction?: (tx: {
    chainId: number;
    to: Address;
    data: Hex;
    value: bigint;
    nonce: number;
    gas: bigint;
    maxFeePerGas: bigint;
    maxPriorityFeePerGas: bigint;
    type: "eip1559";
  }) => Promise<`0x02${string}`>;
  now?: () => Date;
  pollIntervalMs?: number;
  maxWaitMs?: number;
}

function sanitizeRevertReason(err: unknown): string {
  const revert =
    err instanceof BaseError ? err.walk((e) => e instanceof ContractFunctionRevertedError) : null;
  if (revert instanceof ContractFunctionRevertedError) {
    return revert.reason === "UniswapV2Router: INSUFFICIENT_OUTPUT_AMOUNT"
      ? revert.reason
      : (revert.data?.errorName ?? "Contract reverted");
  }
  return "Preflight check failed";
}

let liveSettlementInFlight = false;

// Live operator-funded canary execution: hard per-sale and daily loss limits, private relay bundles only.
export async function executeOperatorSettlement(
  client: PublicClient,
  env: NodeJS.ProcessEnv,
  opts: ExecuteSettlementOptions = {}
) {
  if (liveSettlementInFlight) {
    return {
      observedAt: (opts.now?.() ?? new Date()).toISOString(),
      status: "rejected" as const,
      stage: "concurrency",
      reason: "Settlement already in flight",
    };
  }
  liveSettlementInFlight = true;
  const clock = opts.now ?? (() => new Date());
  const observedAt = clock().toISOString();
  let stage = "configuration";
  let riskGuard = opts.riskGuard;
  try {
    const config = loadLiveSettlementConfig(env);
    riskGuard ??= new SettlementRiskGuard(
      config.maxLossPerSaleWei,
      config.dailyLossLimitWei,
      config.maxConsecutiveFailures,
      fileSettlementRiskStore(path.join(config.dataDir, "settlement-risk.json")),
      clock()
    );

    stage = "risk";
    const initialGate = riskGuard.checkPreSign(0n, 0n, clock());
    if (!initialGate.allowed) {
      return {
        observedAt,
        status: "rejected" as const,
        stage,
        reason: initialGate.reason ?? "Risk limit reached",
        risk: riskGuard.snapshot(clock()),
      };
    }

    stage = "configuration";
    const order = readOrder(env.OPERATOR_SETTLEMENT_ORDER ?? "");
    if (order.operator !== config.operatorAddress) {
      return {
        observedAt,
        status: "rejected" as const,
        stage,
        reason: "Settlement operator mismatch",
        risk: riskGuard.snapshot(clock()),
      };
    }
    if (!config.tokenAllowlist.some((t) => t.toLowerCase() === order.tokenIn.toLowerCase())) {
      return {
        observedAt,
        status: "rejected" as const,
        stage,
        reason: "Token not in canary allowlist",
        risk: riskGuard.snapshot(clock()),
      };
    }
    if (order.amountIn > config.maxAmountIn) {
      return {
        observedAt,
        status: "rejected" as const,
        stage,
        reason: "Order exceeds canary maxAmountIn",
        risk: riskGuard.snapshot(clock()),
      };
    }

    const orderId = keccak256(
      stringToHex(
        JSON.stringify({
          contract: config.contractAddress,
          operator: order.operator,
          tokenIn: order.tokenIn,
          amountIn: order.amountIn.toString(),
          minWethOut: order.minWethOut.toString(),
          deadline: order.deadline.toString(),
        })
      )
    );
    const executedStore = loadExecutedOrders(config.dataDir);
    if (executedStore.orders[orderId]) {
      return {
        observedAt,
        status: "skipped" as const,
        stage: "idempotency",
        reason: "Order already executed",
        orderId,
        previousTxHash: executedStore.orders[orderId]!.txHash,
        risk: riskGuard.snapshot(clock()),
      };
    }

    stage = "deployment";
    if ((await client.getChainId()) !== 1) {
      return {
        observedAt,
        status: "rejected" as const,
        stage,
        reason: "Ethereum mainnet chain 1 required",
        risk: riskGuard.snapshot(clock()),
      };
    }
    const head = await client.getBlock();
    const blockNumber = head.number;
    if (head.baseFeePerGas == null) throw new Error("Missing baseFeePerGas");
    if (order.deadline <= head.timestamp) {
      return {
        observedAt,
        status: "rejected" as const,
        stage,
        reason: "Order deadline expired",
        risk: riskGuard.snapshot(clock()),
      };
    }
    const code = await client.getCode({ address: config.contractAddress, blockNumber });
    if (!code || code === "0x" || keccak256(code) !== config.expectedCodeHash) {
      return {
        observedAt,
        status: "rejected" as const,
        stage,
        reason: "Settlement bytecode mismatch",
        risk: riskGuard.snapshot(clock()),
      };
    }
    const [onChainOperator, isPaused] = await Promise.all([
      client.readContract({
        address: config.contractAddress,
        abi,
        functionName: "operator",
        blockNumber,
      }),
      client.readContract({
        address: config.contractAddress,
        abi,
        functionName: "paused",
        blockNumber,
      }),
    ]);
    if (getAddress(onChainOperator) !== config.operatorAddress) {
      return {
        observedAt,
        status: "rejected" as const,
        stage,
        reason: "Settlement operator mismatch",
        risk: riskGuard.snapshot(clock()),
      };
    }
    if (isPaused) {
      return {
        observedAt,
        status: "rejected" as const,
        stage: "simulation",
        reason: "SettlementPaused",
        risk: riskGuard.snapshot(clock()),
      };
    }

    stage = "valuation";
    const [factory, routerWeth] = await Promise.all([
      client.readContract({
        address: config.routerAddress,
        abi: routerAbi,
        functionName: "factory",
        blockNumber,
      }),
      client.readContract({
        address: config.routerAddress,
        abi: routerAbi,
        functionName: "WETH",
        blockNumber,
      }),
    ]);
    if (getAddress(routerWeth) !== MAINNET_WETH) throw new Error("Router WETH mismatch");
    const pair = await client.readContract({
      address: factory,
      abi: factoryAbi,
      functionName: "getPair",
      args: [order.tokenIn, MAINNET_WETH],
      blockNumber,
    });
    if (pair === zeroAddress) throw new Error("Missing Uniswap V2 pair");
    const [token0, token1, reserves] = await Promise.all([
      client.readContract({ address: pair, abi: pairAbi, functionName: "token0", blockNumber }),
      client.readContract({ address: pair, abi: pairAbi, functionName: "token1", blockNumber }),
      client.readContract({
        address: pair,
        abi: pairAbi,
        functionName: "getReserves",
        blockNumber,
      }),
    ]);
    const tokenIs0 = token0.toLowerCase() === order.tokenIn.toLowerCase();
    if ((tokenIs0 ? token1 : token0).toLowerCase() !== MAINNET_WETH.toLowerCase())
      throw new Error("Pair token mismatch");
    const reserveToken = reserves[tokenIs0 ? 0 : 1];
    const reserveWeth = reserves[tokenIs0 ? 1 : 0];

    stage = "simulation";
    const call = {
      address: config.contractAddress,
      abi,
      functionName: "settle",
      account: config.operatorAddress,
      args: [order.tokenIn, order.amountIn, order.minWethOut, order.deadline],
      blockNumber,
    } as const;
    const { result: received } = await client.simulateContract(call);
    if (received < order.minWethOut) throw new Error("Received below floor");
    const data = encodeFunctionData(call);

    stage = "gas estimate";
    const estimatedGas = await client.estimateGas({
      account: config.operatorAddress,
      to: config.contractAddress,
      data,
      blockNumber,
    });
    if (estimatedGas <= 0n) throw new Error("Zero gas estimate");
    const gasLimit = (estimatedGas * 12n + 9n) / 10n;
    const maxPriorityFeePerGas = config.priorityFeeWei;
    const maxFeePerGas = head.baseFeePerGas * 2n + maxPriorityFeePerGas;
    const nonce = await client.getTransactionCount({
      address: config.operatorAddress,
      blockNumber,
    });

    stage = "next block simulation";
    const simCall = {
      from: config.operatorAddress,
      to: config.contractAddress,
      value: 0n,
      data,
      gas: gasLimit,
      maxFeePerGas,
      maxPriorityFeePerGas,
      nonce,
    } as const;
    const [simBlock] = await client.simulateBlocks({
      blockNumber,
      validation: true,
      blocks: [{ calls: [simCall] }],
    });
    const simReceipt = simBlock?.calls[0];
    if (
      simBlock?.number !== blockNumber + 1n ||
      !simReceipt ||
      simReceipt.status !== "success" ||
      BigInt(simReceipt.data) !== received ||
      (await client.getBlock({ blockNumber })).hash !== head.hash
    )
      throw new Error("Next-block simulation mismatch");

    stage = "risk";
    const simBlockBaseFee = simBlock.baseFeePerGas ?? head.baseFeePerGas;
    const expectedEffectiveGasPrice =
      simBlockBaseFee + maxPriorityFeePerGas < maxFeePerGas
        ? simBlockBaseFee + maxPriorityFeePerGas
        : maxFeePerGas;
    const lossBounds = computeSaleLossBounds({
      amountIn: order.amountIn,
      reserveToken,
      reserveWeth,
      minWethOut: order.minWethOut,
      simulatedReceived: received,
      simulatedGasUsed: simReceipt.gasUsed,
      gasLimit,
      expectedEffectiveGasPrice,
      maxFeePerGas,
    });
    const preSignGate = riskGuard.checkPreSign(
      lossBounds.worstCaseLossWei,
      lossBounds.expectedLossWei,
      clock()
    );
    if (!preSignGate.allowed) {
      return {
        observedAt,
        status: "rejected" as const,
        stage: "risk",
        reason: preSignGate.reason ?? "Risk limit exceeded",
        referenceWethWei: lossBounds.referenceWethWei,
        simulatedReceivedWei: received,
        expectedLossWei: lossBounds.expectedLossWei,
        worstCaseLossWei: lossBounds.worstCaseLossWei,
        risk: riskGuard.snapshot(clock()),
      };
    }

    const ethBalance = await client.getBalance({
      address: config.operatorAddress,
      blockNumber,
    });
    if (ethBalance < lossBounds.maxGasCostWei) {
      return {
        observedAt,
        status: "rejected" as const,
        stage: "risk",
        reason: "Insufficient operator ETH balance for worst-case gas",
        risk: riskGuard.snapshot(clock()),
      };
    }

    stage = "signing";
    const signTx =
      opts.signTransaction ??
      ((tx) => config.operatorAccount.signTransaction(tx) as Promise<`0x02${string}`>);
    const finalSignGate = riskGuard.checkPreSign(
      lossBounds.worstCaseLossWei,
      lossBounds.expectedLossWei,
      clock()
    );
    if (!finalSignGate.allowed) {
      return {
        observedAt,
        status: "rejected" as const,
        stage: "risk",
        reason: finalSignGate.reason ?? "Risk limit exceeded",
        risk: riskGuard.snapshot(clock()),
      };
    }
    const signedTx = await signTx({
      type: "eip1559",
      chainId: 1,
      to: config.contractAddress,
      data,
      value: 0n,
      nonce,
      gas: gasLimit,
      maxFeePerGas,
      maxPriorityFeePerGas,
    });
    const recovered = await recoverTransactionAddress({ serializedTransaction: signedTx });
    const parsed = parseTransaction(signedTx);
    if (
      getAddress(recovered) !== config.operatorAddress ||
      parsed.chainId !== 1 ||
      !parsed.to ||
      getAddress(parsed.to) !== config.contractAddress ||
      parsed.data !== data ||
      parsed.nonce !== nonce
    )
      throw new Error("Signed transaction verification failed");
    const txHash = keccak256(signedTx);

    stage = "relay submission";
    const preSendGate = riskGuard.checkPreSign(
      lossBounds.worstCaseLossWei,
      lossBounds.expectedLossWei,
      clock()
    );
    if (!preSendGate.allowed) {
      return {
        observedAt,
        status: "rejected" as const,
        stage: "risk",
        reason: preSendGate.reason ?? "Risk limit exceeded",
        risk: riskGuard.snapshot(clock()),
      };
    }

    // Persist orderId before sending over the network so a crash mid-flight cannot double-submit.
    executedStore.orders[orderId] = {
      at: clock().toISOString(),
      txHash,
      status: "submitted",
    };
    saveExecutedOrders(config.dataDir, executedStore);

    const fetchImpl = opts.fetchImpl ?? fetch;
    const firstTargetBlock = blockNumber + 1n;
    const lastTargetBlock = blockNumber + BigInt(config.bundleBlocks);
    const relayJobs: Array<Promise<{ relay: string; block: bigint; ok: boolean }>> = [];
    for (let target = firstTargetBlock; target <= lastTargetBlock; target++) {
      const body = JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "eth_sendBundle",
        params: [{ txs: [signedTx], blockNumber: numberToHex(target) }],
      });
      for (const relayUrl of config.relayUrls) {
        relayJobs.push(
          (async () => {
            const host = new URL(relayUrl).host;
            const headers: Record<string, string> = { "content-type": "application/json" };
            if (!host.toLowerCase().includes("beaverbuild")) {
              headers["X-Flashbots-Signature"] = await flashbotsBundleSignature(
                config.authAccount,
                body
              );
            }
            try {
              const res = await fetchImpl(relayUrl, {
                method: "POST",
                headers,
                body,
                signal: AbortSignal.timeout(5_000),
              });
              const reply = (await res.json()) as { result?: unknown; error?: unknown } | null;
              return {
                relay: host,
                block: target,
                ok: res.ok && Boolean(reply?.result) && !reply?.error,
              };
            } catch {
              return { relay: host, block: target, ok: false };
            }
          })()
        );
      }
    }
    const relayResults = await Promise.all(relayJobs);
    const acceptedRelays = Array.from(
      new Set(relayResults.filter((r) => r.ok).map((r) => r.relay))
    );
    if (acceptedRelays.length === 0) {
      riskGuard.recordSubmissionFailure(clock());
      executedStore.orders[orderId] = {
        at: clock().toISOString(),
        txHash,
        status: "relay_rejected",
      };
      saveExecutedOrders(config.dataDir, executedStore);
      return {
        observedAt,
        status: "rejected" as const,
        stage,
        reason: "No private relay accepted bundle",
        orderId,
        txHash,
        risk: riskGuard.snapshot(clock()),
      };
    }

    stage = "reconciliation";
    const pollMs = opts.pollIntervalMs ?? 2_000;
    const deadlineMs = Date.now() + (opts.maxWaitMs ?? (config.bundleBlocks + 3) * 15_000);
    let receipt: Awaited<ReturnType<PublicClient["getTransactionReceipt"]>> | null = null;
    for (;;) {
      const currentHead = await client.getBlockNumber({ cacheTime: 0 });
      try {
        receipt = await client.getTransactionReceipt({ hash: txHash });
        break;
      } catch (err) {
        if (!(err instanceof TransactionReceiptNotFoundError)) {
          if (Date.now() >= deadlineMs) throw err;
        }
      }
      if (currentHead > lastTargetBlock || Date.now() >= deadlineMs) {
        try {
          receipt = await client.getTransactionReceipt({ hash: txHash });
        } catch {
          receipt = null;
        }
        break;
      }
      await new Promise((r) => setTimeout(r, pollMs));
    }

    if (!receipt) {
      executedStore.orders[orderId] = {
        at: clock().toISOString(),
        txHash,
        status: "not_included",
      };
      saveExecutedOrders(config.dataDir, executedStore);
      return {
        observedAt,
        status: "not_included" as const,
        orderId,
        txHash,
        firstTargetBlock,
        lastTargetBlock,
        acceptedRelays,
        gasCostWei: 0n,
        realizedLossWei: 0n,
        risk: riskGuard.snapshot(clock()),
      };
    }

    const gasCostWei = receipt.gasUsed * receipt.effectiveGasPrice;
    if (receipt.status !== "success") {
      riskGuard.recordReverted(gasCostWei, clock());
      executedStore.orders[orderId] = {
        at: clock().toISOString(),
        txHash,
        status: "reverted",
      };
      saveExecutedOrders(config.dataDir, executedStore);
      return {
        observedAt,
        status: "reverted" as const,
        orderId,
        txHash,
        includedBlock: receipt.blockNumber,
        acceptedRelays,
        gasUsed: receipt.gasUsed,
        effectiveGasPrice: receipt.effectiveGasPrice,
        gasCostWei,
        realizedLossWei: gasCostWei,
        risk: riskGuard.snapshot(clock()),
      };
    }

    let settledReceived: bigint | null = null;
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== config.contractAddress.toLowerCase()) continue;
      try {
        const decoded = decodeEventLog({ abi, data: log.data, topics: log.topics });
        if (
          decoded.eventName === "Settled" &&
          getAddress(decoded.args.operator) === config.operatorAddress &&
          getAddress(decoded.args.tokenIn) === order.tokenIn &&
          decoded.args.amountIn === order.amountIn
        ) {
          settledReceived = decoded.args.wethReceived;
          break;
        }
      } catch {
        // Ignore unrelated log entries.
      }
    }
    if (settledReceived === null || settledReceived < order.minWethOut) {
      riskGuard.recordReverted(gasCostWei, clock());
      return {
        observedAt,
        status: "rejected" as const,
        stage,
        reason: "Settled event missing or below floor",
        orderId,
        txHash,
        includedBlock: receipt.blockNumber,
        gasCostWei,
        risk: riskGuard.snapshot(clock()),
      };
    }

    const realizedLossWei =
      lossBounds.referenceWethWei + gasCostWei > settledReceived
        ? lossBounds.referenceWethWei + gasCostWei - settledReceived
        : 0n;
    riskGuard.recordLanded(realizedLossWei, clock());
    executedStore.orders[orderId] = {
      at: clock().toISOString(),
      txHash,
      status: "landed",
    };
    saveExecutedOrders(config.dataDir, executedStore);
    return {
      observedAt,
      status: "landed" as const,
      orderId,
      txHash,
      stateBlock: blockNumber,
      includedBlock: receipt.blockNumber,
      acceptedRelays,
      referenceWethWei: lossBounds.referenceWethWei,
      simulatedReceivedWei: received,
      simulatedGasUsed: simReceipt.gasUsed,
      estimatedGas,
      receivedDriftWei: settledReceived - received,
      gasUsedDrift: receipt.gasUsed - simReceipt.gasUsed,
      wethReceived: settledReceived,
      gasUsed: receipt.gasUsed,
      effectiveGasPrice: receipt.effectiveGasPrice,
      gasCostWei,
      netProceedsWei: settledReceived - gasCostWei,
      realizedLossWei,
      risk: riskGuard.snapshot(clock()),
    };
  } catch (err) {
    return {
      observedAt,
      status: "rejected" as const,
      stage,
      reason: sanitizeRevertReason(err),
      ...(riskGuard ? { risk: riskGuard.snapshot(clock()) } : {}),
    };
  } finally {
    liveSettlementInFlight = false;
  }
}

// One operator-supplied sale, simulated at one block. Only successful preflights return calldata.
export async function previewOperatorSettlement(client: PublicClient, env: NodeJS.ProcessEnv) {
  let stage = "configuration";
  const observedAt = new Date().toISOString();
  try {
    const to = address(env.OPERATOR_SETTLEMENT_ADDRESS);
    const expectedHash = env.OPERATOR_SETTLEMENT_CODE_HASH;
    if (!expectedHash || !/^0x[0-9a-fA-F]{64}$/.test(expectedHash)) throw new Error();
    const order = readOrder(env.OPERATOR_SETTLEMENT_ORDER ?? "");
    stage = "deployment";
    const head = await client.getBlock();
    const blockNumber = head.number;
    const code = await client.getCode({ address: to, blockNumber });
    if (!code || code === "0x" || keccak256(code) !== expectedHash.toLowerCase())
      return { observedAt, status: "rejected", stage, reason: "Settlement bytecode mismatch" };
    const operator = await client.readContract({
      address: to,
      abi,
      functionName: "operator",
      blockNumber,
    });
    if (getAddress(operator) !== order.operator)
      return { observedAt, status: "rejected", stage, reason: "Settlement operator mismatch" };

    stage = "simulation";
    const call = {
      address: to,
      abi,
      functionName: "settle",
      account: operator,
      args: [order.tokenIn, order.amountIn, order.minWethOut, order.deadline],
      blockNumber,
    } as const;
    const { result: received } = await client.simulateContract(call);
    if (received < order.minWethOut) throw new Error();
    const data = encodeFunctionData(call);
    stage = "gas estimate";
    const gas = await client.estimateGas({ account: operator, to, data, blockNumber });
    if (gas === 0n || head.baseFeePerGas == null) throw new Error();
    stage = "next block simulation";
    // Fixed rehearsal gas price allows exact fee reconciliation when replayed on the fork.
    const gasPrice = head.baseFeePerGas * 2n + 1_000_000_000n;
    const nonce = await client.getTransactionCount({ address: operator, blockNumber });
    const transaction = { from: operator, to, value: 0n, data, gas, gasPrice, nonce } as const;
    const [block] = await client.simulateBlocks({
      blockNumber,
      validation: true,
      blocks: [{ calls: [transaction] }],
    });
    const receipt = block?.calls[0];
    if (
      block?.number !== blockNumber + 1n ||
      !receipt ||
      receipt.status !== "success" ||
      BigInt(receipt.data) !== received ||
      (await client.getBlock({ blockNumber })).hash !== head.hash
    )
      throw new Error();
    return {
      observedAt,
      status: "simulated",
      blockNumber,
      blockHash: head.hash,
      received,
      targetBlock: blockNumber + 1n,
      simulatedGasUsed: receipt.gasUsed,
      netProceedsWei: received - receipt.gasUsed * gasPrice,
      transaction,
    };
  } catch (err) {
    return { observedAt, status: "rejected", stage, reason: sanitizeRevertReason(err) };
  }
}
