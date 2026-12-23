import { type Address, decodeEventLog, formatUnits, type Hash, parseAbi, zeroAddress } from "viem";

import { NONFUNGIBLE_POSITION_MANAGER_BASE, WETH_BASE } from "@/lib/amm/uniswap-v3";

export const JOURNEY_EVENT = "shaggy:liquidity-journey-updated";

const PREFIX = "shaggy:liquidity-journey:v1:";

export const SUPPLY_STEPS = ["wrap", "approve-token", "approve-weth", "mint"] as const;

export type SupplyStep = (typeof SUPPLY_STEPS)[number];

export type StepStatus =
  | "ready"
  | "signature"
  | "submitted"
  | "confirmed"
  | "skipped"
  | "failed"
  | "cancelled"
  | "ambiguous";

export interface JourneyStep {
  id: SupplyStep;
  status: StepStatus;
  hash?: Hash;
  error?: string | undefined;
}

export interface JourneyAttempt {
  step: SupplyStep;

  hash: Hash;

  submittedAt: number;

  status: "submitted" | "confirmed" | "reverted" | "cancelled" | "replaced";

  feeWei?: string;

  feeComplete?: boolean;
}

export interface MintOutcome {
  tokenId: string;
  amount0: string;
  amount1: string;

  token0: Address;
  token1: Address;

  blockNumber: string;
  transactionHash: Hash;
}

export interface LiquidityJourney {
  version: 1;
  owner: Address;
  chainId: 8453;
  pairId: string;
  feeTier: number;

  tokenAddress: Address;
  tokenSymbol: string;
  tokenDecimals: number;

  tokenDesired: string;
  wethDesired: string;
  createdAt: number;
  updatedAt: number;

  steps: JourneyStep[];
  attempts: JourneyAttempt[];
  mint?: MintOutcome | undefined;
}

export interface ReceiptLike {
  status: "success" | "reverted";
  transactionHash: Hash;
  blockNumber: bigint;

  gasUsed: bigint;
  effectiveGasPrice: bigint;

  logs: ReadonlyArray<{
    address: Address;
    data: `0x${string}`;
    topics: ReadonlyArray<`0x${string}`>;
  }>;

  l1Fee?: bigint | string;
  operatorFee?: bigint | string;
  operatorFeeScalar?: bigint | string;
  operatorFeeConstant?: bigint | string;
  daFootprintGasScalar?: bigint | string | number | null;
  from?: Address;
  to?: Address | null;
}

const EVENTS = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",

  "event IncreaseLiquidity(uint256 indexed tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)",
]);

const address = (v: unknown): v is Address => typeof v === "string" && /^0x[0-9a-f]{40}$/i.test(v);

const hash = (v: unknown): v is Hash => typeof v === "string" && /^0x[0-9a-f]{64}$/i.test(v);

const uint = (v: unknown): v is string => typeof v === "string" && /^(0|[1-9]\d{0,77})$/.test(v);

const decimal = (v: unknown): v is string =>
  typeof v === "string" && /^\d{1,78}(\.\d{1,36})?$/.test(v);

const obj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

const stepStatuses: string[] = [
  "ready",
  "signature",
  "submitted",
  "confirmed",
  "skipped",
  "failed",
  "cancelled",
  "ambiguous",
];

const attemptStatuses: string[] = ["submitted", "confirmed", "reverted", "cancelled", "replaced"];

export function journeyStorageKey(owner: string, pairId: string, feeTier: number) {
  return `${PREFIX}8453:${owner.toLowerCase()}:${pairId}:${feeTier}`;
}

export function validateJourney(value: unknown): value is LiquidityJourney {
  if (
    !obj(value) ||
    value.version !== 1 ||
    value.chainId !== 8453 ||
    !address(value.owner) ||
    !address(value.tokenAddress) ||
    typeof value.pairId !== "string" ||
    !/^[a-z0-9-]{1,60}$/.test(value.pairId) ||
    ![100, 500, 3000, 10000].includes(Number(value.feeTier)) ||
    typeof value.tokenSymbol !== "string" ||
    value.tokenSymbol.length > 32 ||
    !Number.isInteger(value.tokenDecimals) ||
    Number(value.tokenDecimals) < 0 ||
    Number(value.tokenDecimals) > 36 ||
    !decimal(value.tokenDesired) ||
    !decimal(value.wethDesired) ||
    !Number.isFinite(value.createdAt) ||
    !Number.isFinite(value.updatedAt) ||
    !Array.isArray(value.steps) ||
    value.steps.length !== 4 ||
    !Array.isArray(value.attempts) ||
    value.attempts.length > 100
  )
    return false;

  if (
    !value.steps.every(
      (s, i) =>
        obj(s) &&
        s.id === SUPPLY_STEPS[i] &&
        stepStatuses.includes(String(s.status)) &&
        (s.hash === undefined || hash(s.hash)) &&
        (s.error === undefined || (typeof s.error === "string" && s.error.length <= 500))
    )
  )
    return false;

  if (
    !value.attempts.every(
      (a) =>
        obj(a) &&
        SUPPLY_STEPS.includes(a.step as SupplyStep) &&
        hash(a.hash) &&
        Number.isFinite(a.submittedAt) &&
        attemptStatuses.includes(String(a.status)) &&
        (a.feeWei === undefined || uint(a.feeWei)) &&
        (a.feeComplete === undefined || typeof a.feeComplete === "boolean")
    )
  )
    return false;

  if (value.mint !== undefined) {
    const m = value.mint;

    if (
      !obj(m) ||
      !uint(m.tokenId) ||
      !uint(m.amount0) ||
      !uint(m.amount1) ||
      !address(m.token0) ||
      !address(m.token1) ||
      !uint(m.blockNumber) ||
      !hash(m.transactionHash)
    )
      return false;
  }

  return true;
}

export function loadJourney(
  owner: string,
  pairId: string,
  feeTier: number
): LiquidityJourney | null {
  try {
    const raw = localStorage.getItem(journeyStorageKey(owner, pairId, feeTier));

    const parsed: unknown = raw ? JSON.parse(raw) : null;

    return validateJourney(parsed) &&
      parsed.owner.toLowerCase() === owner.toLowerCase() &&
      parsed.pairId === pairId &&
      parsed.feeTier === feeTier
      ? parsed
      : null;
  } catch {
    return null;
  }
}

export function saveJourney(journey: LiquidityJourney): boolean {
  try {
    const key = journeyStorageKey(journey.owner, journey.pairId, journey.feeTier);

    let previous: unknown = null;

    try {
      previous = JSON.parse(localStorage.getItem(key) ?? "null");
    } catch {
      /* Replace malformed state. */
    }

    if (validateJourney(previous) && previous.createdAt !== journey.createdAt)
      localStorage.setItem(`${key}:archive:${previous.createdAt}`, JSON.stringify(previous));

    localStorage.setItem(key, JSON.stringify(journey));

    window.dispatchEvent(new Event(JOURNEY_EVENT));

    return true;
  } catch {
    return false;
  }
}

export function listLiquidityJourneyTransactions(
  owner: string
): Array<{ hash: Hash; chainId: 8453; submittedAt: number }> {
  try {
    const found = new Map<string, { hash: Hash; chainId: 8453; submittedAt: number }>();

    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);

      if (!key?.startsWith(`${PREFIX}8453:${owner.toLowerCase()}:`)) continue;

      const candidate: unknown = JSON.parse(localStorage.getItem(key) ?? "null");

      if (!validateJourney(candidate) || candidate.owner.toLowerCase() !== owner.toLowerCase())
        continue;

      for (const attempt of candidate.attempts)
        found.set(attempt.hash.toLowerCase(), {
          hash: attempt.hash,
          chainId: 8453,
          submittedAt: attempt.submittedAt,
        });
    }

    return [...found.values()];
  } catch {
    return [];
  }
}

export function createJourney(
  input: Omit<
    LiquidityJourney,
    "version" | "chainId" | "createdAt" | "updatedAt" | "steps" | "attempts"
  >
): LiquidityJourney {
  return {
    ...input,
    version: 1,
    chainId: 8453,
    createdAt: Date.now(),
    updatedAt: Date.now(),

    steps: SUPPLY_STEPS.map((id) => ({ id, status: "ready" })),
    attempts: [],
  };
}

export function patchStep(
  journey: LiquidityJourney,
  id: SupplyStep,
  patch: Partial<JourneyStep>
): LiquidityJourney {
  return {
    ...journey,
    updatedAt: Date.now(),
    steps: journey.steps.map((s) => (s.id === id ? { ...s, ...patch } : s)),
  };
}

/** Include Base L1 data cost once, in addition to L2 execution. Missing L1 cost is marked partial. */

export function receiptFee(
  receipt: Pick<
    ReceiptLike,
    | "gasUsed"
    | "effectiveGasPrice"
    | "l1Fee"
    | "operatorFee"
    | "operatorFeeScalar"
    | "operatorFeeConstant"
    | "daFootprintGasScalar"
  >,
  rawL1Fee?: string | bigint
): { feeWei: string; feeComplete: boolean } {
  const l1 = rawL1Fee ?? receipt.l1Fee;
  const execution = receipt.gasUsed * receipt.effectiveGasPrice;
  let operator = 0n;
  let complete = l1 !== undefined;
  if (receipt.operatorFee !== undefined) operator = BigInt(receipt.operatorFee);
  else if (receipt.operatorFeeScalar !== undefined && receipt.operatorFeeConstant !== undefined) {
    const scalar = BigInt(receipt.operatorFeeScalar);
    operator = BigInt(receipt.operatorFeeConstant);
    if (receipt.daFootprintGasScalar !== undefined && receipt.daFootprintGasScalar !== null)
      operator += receipt.gasUsed * scalar * 100n;
    else if (scalar !== 0n) complete = false;
  } else if (receipt.operatorFeeScalar !== undefined || receipt.operatorFeeConstant !== undefined)
    complete = false;
  return {
    feeWei: (execution + (l1 === undefined ? 0n : BigInt(l1)) + operator).toString(),
    feeComplete: complete,
  };
}

export function journeyFees(journey: LiquidityJourney) {
  const charged = journey.attempts.filter(
    (a) => a.status !== "submitted" && a.status !== "replaced"
  );

  return {
    total: charged.reduce((sum, a) => sum + BigInt(a.feeWei ?? "0"), 0n),

    complete:
      charged.length > 0 && charged.every((a) => a.feeWei !== undefined && a.feeComplete === true),
  };
}

/** The actual spend comes from NPM IncreaseLiquidity, paired with its NFT mint to this wallet. */

export function decodeMintOutcome(
  receipt: ReceiptLike,
  journey: LiquidityJourney
): MintOutcome | undefined {
  if (
    receipt.status !== "success" ||
    (receipt.from && receipt.from.toLowerCase() !== journey.owner.toLowerCase()) ||
    (receipt.to && receipt.to.toLowerCase() !== NONFUNGIBLE_POSITION_MANAGER_BASE.toLowerCase())
  )
    return undefined;

  const logs = receipt.logs.filter(
    (l) => l.address.toLowerCase() === NONFUNGIBLE_POSITION_MANAGER_BASE.toLowerCase()
  );

  const minted = new Set<string>();

  const amounts = new Map<string, { amount0: bigint; amount1: bigint }>();

  for (const log of logs) {
    try {
      const event = decodeEventLog({
        abi: EVENTS,
        data: log.data,
        topics: log.topics as [`0x${string}`, ...Array<`0x${string}`>],
      });

      if (
        event.eventName === "Transfer" &&
        event.args.from === zeroAddress &&
        event.args.to.toLowerCase() === journey.owner.toLowerCase()
      )
        minted.add(event.args.tokenId.toString());

      if (event.eventName === "IncreaseLiquidity")
        amounts.set(event.args.tokenId.toString(), event.args);
    } catch {
      /* Ignore unrelated or malformed logs. */
    }
  }

  const tokenId = [...minted].find((id) => amounts.has(id));

  const deposited = tokenId ? amounts.get(tokenId) : undefined;

  if (!tokenId || !deposited) return undefined;

  const [token0, token1] = [journey.tokenAddress, WETH_BASE].sort((a, b) =>
    a.toLowerCase().localeCompare(b.toLowerCase())
  );

  return {
    tokenId,
    amount0: deposited.amount0.toString(),
    amount1: deposited.amount1.toString(),

    token0: token0!,
    token1: token1!,
    blockNumber: receipt.blockNumber.toString(),
    transactionHash: receipt.transactionHash,
  };
}

export function hasUnresolvedTransactions(journey: LiquidityJourney | null) {
  return Boolean(
    journey &&
      (journey.attempts.some((a) => a.status === "submitted") ||
        journey.steps.some((s) => s.status === "signature" || s.status === "ambiguous"))
  );
}

export function supplyStepLabels(symbol: string): Record<SupplyStep, string> {
  return {
    wrap: "Wrap ETH",
    "approve-token": `Approve ${symbol}`,
    "approve-weth": "Approve WETH",
    mint: "Create position",
  };
}

export function buildLiquidityReceiptExport(
  journey: LiquidityJourney,
  verified: boolean
): { filename: string; markdown: string } {
  const fee = journeyFees(journey);
  const mint = journey.mint;
  const hasFee = journey.attempts.some(
    (a) => a.status !== "submitted" && a.status !== "replaced" && a.feeWei !== undefined
  );
  const names = supplyStepLabels(journey.tokenSymbol);
  const exactFee = formatUnits(fee.total, 18);
  const wethIsToken0 = mint?.token0.toLowerCase() === WETH_BASE.toLowerCase();

  const lines = [
    "# Liquidity transaction receipt",
    "",
    `Recorded: ${new Date(journey.updatedAt).toISOString()}`,
    `Wallet: ${journey.owner}`,
    "Network: Base (8453)",
    `Pair: ${journey.tokenSymbol} / WETH`,
    `Fee tier: ${journey.feeTier / 10000}%`,
    `Position NFT: ${mint?.tokenId ?? "Details unavailable"}`,
    `Receipt verification this session: ${verified ? "Confirmed" : "Not fully verified"}`,
    "",
    ...(mint
      ? [
          `Actual ${journey.tokenSymbol} deposited: ${formatUnits(BigInt(wethIsToken0 ? mint.amount1 : mint.amount0), journey.tokenDecimals)}`,
          `Actual WETH deposited: ${formatUnits(BigInt(wethIsToken0 ? mint.amount0 : mint.amount1), 18)}`,
          `Mint block: ${mint.blockNumber}`,
          `Mint transaction: https://basescan.org/tx/${mint.transactionHash}`,
        ]
      : []),
    "",
    `${fee.complete ? "Total recorded gas cost" : "Known gas cost (partial)"}: ${hasFee ? `${exactFee} ETH` : "Unavailable"}`,
    "Covers recorded supply steps; excludes any separate V2 withdrawal.",
    "",
    "| Step | Status | Transaction | Fee (ETH) |",
    "|---|---|---|---|",
    ...journey.attempts.map(
      (a) =>
        `| ${names[a.step]} | ${a.status} | https://basescan.org/tx/${a.hash} | ${a.feeWei !== undefined ? formatUnits(BigInt(a.feeWei), 18) + (a.feeComplete ? "" : " (partial)") : "Unavailable"} |`
    ),
  ];

  return {
    filename: `liquidity-${mint?.tokenId ?? "journey"}-${new Date(journey.updatedAt).toISOString().replace(/[:.]/g, "-")}.md`,
    markdown: lines.join("\n"),
  };
}
