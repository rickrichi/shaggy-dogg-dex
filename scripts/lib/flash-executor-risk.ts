import { type Hex, parseEther, parseUnits } from "viem";
import { z } from "zod";

const amount = (decimals: number) =>
  z
    .string()
    .max(80)
    .regex(new RegExp(`^(0|[1-9]\\d*)(\\.\\d{1,${decimals}})?$`));
export class ExecutorGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExecutorGuardError";
  }
}
const address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .refine((value) => !/^0x0{40}$/.test(value), "Zero addresses are not allowed.");
export const profileSchema = z
  .object({
    version: z.literal(1),
    mode: z.enum(["shadow", "live"]),
    chainId: z.literal(8453),
    router: address,
    routerCodeHash: z.string().regex(/^0x[0-9a-f]{64}$/),
    admin: address,
    operator: address,
    recipient: address,
    aavePool: address,
    quoteSizesUsdc: z.array(amount(6)).min(1).max(4),
    maxBorrowUsdc: amount(6).nullable(),
    minNetProfitUsd: amount(6).nullable(),
    dailyGasBudgetEth: amount(18).nullable(),
    maxFeePerTradeEth: amount(18).nullable(),
    maxGasGwei: amount(9),
    maxSlippageBps: z.number().int().min(0).max(100),
    pollSeconds: z.number().int().min(15).max(3600),
    maxQuoteAgeSeconds: z.number().int().min(5).max(60),
    maxTradesPerHour: z.number().int().min(1).max(60),
    maxConsecutiveReverts: z.number().int().min(1).max(3),
  })
  .strict();
export type FlashProfile = z.infer<typeof profileSchema>;

export function validateProfile(input: unknown, live = false): FlashProfile {
  const p = profileSchema.parse(input);
  if (p.operator.toLowerCase() === p.admin.toLowerCase())
    throw new ExecutorGuardError("Use a dedicated operator, not the admin wallet.");
  if (p.recipient.toLowerCase() === p.router.toLowerCase())
    throw new ExecutorGuardError("Profit recipient must not be the flash router.");
  const sizes = p.quoteSizesUsdc.map((s) => parseUnits(s, 6));
  if (sizes.some((s) => s <= 0n))
    throw new ExecutorGuardError("Quote sizes must be positive USDC amounts.");
  if (p.maxBorrowUsdc !== null && sizes.some((s) => s > parseUnits(p.maxBorrowUsdc!, 6)))
    throw new ExecutorGuardError("Every quote size must fit the approved borrowing limit.");
  if (parseUnits(p.maxGasGwei, 9) <= 0n)
    throw new ExecutorGuardError("Gas price cap must be positive.");
  if (live) {
    if (p.mode !== "live")
      throw new ExecutorGuardError("Live execution requires a live profile AND --live.");
    for (const key of [
      "maxBorrowUsdc",
      "minNetProfitUsd",
      "dailyGasBudgetEth",
      "maxFeePerTradeEth",
    ] as const)
      if (p[key] === null || parseUnits(p[key]!, key.includes("Eth") ? 18 : 6) <= 0n)
        throw new ExecutorGuardError(`An approved positive ${key} is required for live execution.`);
    if (parseEther(p.maxFeePerTradeEth!) > parseEther(p.dailyGasBudgetEth!))
      throw new ExecutorGuardError("Per-trade fee limit exceeds the daily gas budget.");
  }
  return p;
}

export const ceilDiv = (n: bigint, d: bigint) => {
  if (n < 0n || d <= 0n) throw new ExecutorGuardError("Invalid nonnegative conversion.");
  return (n + d - 1n) / d;
};
export function profitFloor(
  targetUsdMicros: bigint,
  feeWei: bigint,
  ethPrice: bigint,
  usdcPrice: bigint,
  priceUnit: bigint
) {
  if (ethPrice <= 0n || usdcPrice <= 0n || priceUnit <= 0n)
    throw new ExecutorGuardError("Oracle prices must be positive.");
  return (
    ceilDiv(targetUsdMicros * priceUnit, usdcPrice) +
    ceilDiv(feeWei * ethPrice * 1_000_000n, 10n ** 18n * usdcPrice)
  );
}

const pendingSchema = z.object({
  hash: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  nonce: z.number().int().nonnegative(),
  reservedWei: z.string().regex(/^\d+$/),
  submittedAt: z.number().int().nonnegative(),
  day: z.string(),
});
export const stateSchema = z
  .object({
    version: z.literal(1),
    identity: z.string(),
    day: z.string(),
    chargedWei: z.string().regex(/^\d+$/),
    attempts: z.array(z.number().int().nonnegative()),
    consecutiveReverts: z.number().int().nonnegative(),
    halted: z.string().nullable(),
    pending: pendingSchema.nullable(),
  })
  .strict();
export type ExecutorState = z.infer<typeof stateSchema>;
export function newState(identity: string, now: number): ExecutorState {
  return {
    version: 1,
    identity,
    day: new Date(now).toISOString().slice(0, 10),
    chargedWei: "0",
    attempts: [],
    consecutiveReverts: 0,
    halted: null,
    pending: null,
  };
}
export function reserveAttempt(
  state: ExecutorState,
  p: FlashProfile,
  now: number,
  fee: bigint,
  hash: Hex,
  nonce: number
): ExecutorState {
  if (state.pending || state.halted)
    throw new ExecutorGuardError("Executor has a pending transaction or is halted.");
  if (!p.dailyGasBudgetEth || !p.maxFeePerTradeEth)
    throw new ExecutorGuardError("Approved gas budgets are required.");
  if (fee <= 0n || fee > parseEther(p.maxFeePerTradeEth))
    throw new ExecutorGuardError("Per-trade fee budget exceeded.");
  const day = new Date(now).toISOString().slice(0, 10);
  const charged = state.day === day ? BigInt(state.chargedWei) : 0n;
  if (charged + fee > parseEther(p.dailyGasBudgetEth))
    throw new ExecutorGuardError("Daily gas budget exhausted.");
  const attempts = state.attempts.filter((t) => t > now - 3_600_000);
  if (attempts.length >= p.maxTradesPerHour)
    throw new ExecutorGuardError("Hourly transaction limit reached.");
  // Keep the full reservation charged, including after reverts and lower actual fees.
  return {
    ...state,
    day,
    chargedWei: String(charged + fee),
    attempts: [...attempts, now],
    pending: { hash, nonce, reservedWei: String(fee), submittedAt: now, day },
  };
}
export function settleAttempt(
  state: ExecutorState,
  p: FlashProfile,
  success: boolean,
  actualFee: bigint
): ExecutorState {
  if (!state.pending) throw new ExecutorGuardError("No pending attempt to settle.");
  const reverts = success ? 0 : state.consecutiveReverts + 1;
  const overrun = actualFee > BigInt(state.pending.reservedWei);
  return {
    ...state,
    pending: null,
    consecutiveReverts: reverts,
    halted: overrun
      ? "Actual fee exceeded its conservative reservation; review before resuming."
      : reverts >= p.maxConsecutiveReverts
        ? "Consecutive revert limit reached; review before resuming."
        : state.halted,
  };
}
