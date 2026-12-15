/** Dedicated Base flash-loan worker. Defaults to shadow even when a key exists. */
import { spawn } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import {
  type Address,
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  erc20Abi,
  formatEther,
  formatUnits,
  type Hex,
  http,
  keccak256,
  parseAbi,
  parseEther,
  parseUnits,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { estimateL1Fee, estimateOperatorFee } from "viem/op-stack";

import {
  bestV3Cycle,
  flashPremium,
  readAavePremiumBps,
  v3ExactInputStep,
} from "../src/lib/amm/flash-routes";

import {
  ExecutorGuardError,
  type ExecutorState,
  newState,
  profitFloor,
  reserveAttempt,
  settleAttempt,
  stateSchema,
  validateProfile,
} from "./lib/flash-executor-risk";
import { verifyPrivateSubmission } from "./lib/private-submission";

const abi = parseAbi([
  "function admin() view returns (address)",
  "function aavePool() view returns (address)",
  "function isOperator(address) view returns (bool)",
  "function setOperator(address,bool)",
  "function executeGenericArbitrage(address asset,uint256 amount,uint256 minNetProfit,address recipient,(address target,address tokenIn,uint256 amountIn,bytes callData)[] steps)",
  "event ProfitPaidOut(address indexed asset,address indexed recipient,uint256 amount)",
]);
const poolAbi = parseAbi(["function ADDRESSES_PROVIDER() view returns (address)"]);
const providerAbi = parseAbi(["function getPriceOracle() view returns (address)"]);
const oracleAbi = parseAbi([
  "function BASE_CURRENCY_UNIT() view returns (uint256)",
  "function getAssetsPrices(address[]) view returns (uint256[])",
]);
const deadlineAbi = parseAbi([
  "function multicall(uint256 deadline,bytes[] data) payable returns (bytes[] results)",
]);
const gasAbi = parseAbi(["function getOperatorFee(uint256 gasUsed) view returns (uint256)"]);
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const WETH: Address = "0x4200000000000000000000000000000000000006";
const SWAP_ROUTER: Address = "0x2626664c2603336E57B271c5C0b26F421741e481";
const QUOTER: Address = "0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a";
const GAS_ORACLE: Address = "0x420000000000000000000000000000000000000F";
const CANDIDATES: readonly Address[] = [
  "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf",
  "0x940181a94A35A4569E4529A3CDfB74e38FD98631",
  "0x0b3e328455c4059EEb9e3f84b5543F74E24e7E1b",
];
const args = process.argv.slice(2);
const live = args.includes("--live");
const preflightOnly = args.includes("--preflight");
const once = args.includes("--once");
function option(name: string, fallback: string) {
  const index = args.indexOf(name);
  if (index < 0) return fallback;
  if (!args[index + 1] || args[index + 1].startsWith("--"))
    throw new ExecutorGuardError(`Missing ${name} value.`);
  return args[index + 1];
}
const profile = validateProfile(
  JSON.parse(readFileSync(option("--profile", "config/base-flash-executor.json"), "utf8")),
  live
);
const router = profile.router as Address;
const operator = profile.operator as Address;
const admin = profile.admin as Address;
const recipient = profile.recipient as Address;
const pool = profile.aavePool as Address;
const mode = live ? "live" : "shadow";
const stateDir = resolve(option("--state-dir", `.flash-executor-state/${mode}`));
const statePath = resolve(stateDir, "state.json");
const identity = `${profile.chainId}:${router.toLowerCase()}:${operator.toLowerCase()}`;
const log = (event: string, fields: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ at: new Date().toISOString(), mode, event, ...fields }));
const rpc = process.env.BASE_RPC_HTTP || process.env.PRIVATE_BASE_RPC_HTTP;
if (!rpc) throw new ExecutorGuardError("Set BASE_RPC_HTTP in the worker environment.");
const client = createPublicClient({
  chain: base,
  transport: http(rpc, { retryCount: 0, timeout: 15_000 }),
  batch: { multicall: true },
});
const account = (() => {
  if (!live) return undefined;
  const key = process.env.OPERATOR_PRIVATE_KEY;
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key))
    throw new ExecutorGuardError(
      "Configure a valid dedicated operator key in the server environment."
    );
  try {
    return privateKeyToAccount(key as Hex);
  } catch {
    throw new ExecutorGuardError("Dedicated operator key validation failed.");
  }
})();
if (account && account.address.toLowerCase() !== operator.toLowerCase())
  throw new ExecutorGuardError("Signing key does not match the configured operator.");
let state: ExecutorState;
let stopping = false;
let lockLost = false;
process.on("SIGINT", () => {
  stopping = true;
});
process.on("SIGTERM", () => {
  stopping = true;
});
function persist(next: ExecutorState) {
  const temp = `${statePath}.tmp`;
  const fd = openSync(temp, "w", 0o600);
  try {
    writeFileSync(fd, JSON.stringify(next, null, 2));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temp, statePath);
  // Persist the directory entry as well as the file before any broadcast.
  if (process.platform !== "win32") {
    const dir = openSync(dirname(statePath), "r");
    try {
      fsyncSync(dir);
    } finally {
      closeSync(dir);
    }
  }
  state = next;
}
function audit(event: string, fields: Record<string, unknown>) {
  appendFileSync(
    resolve(stateDir, "trades.jsonl"),
    `${JSON.stringify({ at: new Date().toISOString(), event, ...fields })}\n`,
    { mode: 0o600 }
  );
}
function stopped() {
  return stopping || lockLost || existsSync(resolve(stateDir, "STOP"));
}

async function preflight() {
  const [chain, code, actualAdmin, actualPool, authorized, balance, routerUsdc] = await Promise.all(
    [
      client.getChainId(),
      client.getCode({ address: router }),
      client.readContract({ address: router, abi, functionName: "admin" }),
      client.readContract({ address: router, abi, functionName: "aavePool" }),
      client.readContract({ address: router, abi, functionName: "isOperator", args: [operator] }),
      client.getBalance({ address: operator }),
      client.readContract({
        address: USDC,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [router],
      }),
    ]
  );
  if (
    chain !== 8453 ||
    !code ||
    keccak256(code) !== profile.routerCodeHash ||
    actualAdmin.toLowerCase() !== admin.toLowerCase() ||
    actualPool.toLowerCase() !== pool.toLowerCase()
  )
    throw new ExecutorGuardError(
      "Router identity, owner, pool, bytecode or chain verification failed."
    );
  // Total-balance profit checks could otherwise spend assets already held by this router.
  if (routerUsdc !== 0n)
    throw new ExecutorGuardError(
      "Router USDC balance must be zero; existing funds could subsidize an unprofitable route."
    );
  if (
    live &&
    (!authorized || !profile.maxFeePerTradeEth || balance < parseEther(profile.maxFeePerTradeEth))
  )
    throw new ExecutorGuardError("Operator authorization or fee balance is insufficient.");
  // Verify SwapRouter02's on-chain deadline wrapper, rather than assuming its ABI.
  await client.call({
    to: SWAP_ROUTER,
    data: encodeFunctionData({
      abi: deadlineAbi,
      functionName: "multicall",
      args: [BigInt(Math.floor(Date.now() / 1000) + 60), []],
    }),
  });
  const grant = {
    chainId: 8453,
    from: admin,
    to: router,
    value: "0x0",
    data: encodeFunctionData({ abi, functionName: "setOperator", args: [operator, true] }),
  };
  log("preflight", {
    router,
    operator,
    authorized,
    operatorBalanceEth: formatEther(balance),
    grantTransactionUnsigned: authorized ? null : grant,
  });
}

async function reconcile() {
  if (!state.pending) return;
  const pending = state.pending;
  // Read raw receipt: viem's Base formatter does not preserve all operator-fee fields.
  const raw = await client.request({
    method: "eth_getTransactionReceipt",
    params: [pending.hash as Hex],
  });
  if (!raw) {
    log("pending", { hash: pending.hash, nonce: pending.nonce });
    if (Date.now() - pending.submittedAt > 180_000) {
      persist({
        ...state,
        halted: "Pending transaction unresolved; reconcile its hash and nonce before resuming.",
      });
    }
    return;
  }
  const receipt = await client.getTransactionReceipt({ hash: pending.hash as Hex });
  const safe = await client.getBlock({ blockTag: "safe" });
  if (safe.number < receipt.blockNumber) {
    log("awaiting_safe_block", { hash: pending.hash });
    return;
  }
  const canonical = await client.getBlock({ blockNumber: receipt.blockNumber });
  if (canonical.hash !== receipt.blockHash)
    throw new ExecutorGuardError("Receipt is not canonical.");
  if (
    receipt.from.toLowerCase() !== operator.toLowerCase() ||
    receipt.to?.toLowerCase() !== router.toLowerCase()
  )
    throw new ExecutorGuardError("Receipt identity mismatch.");
  const l1Fee = (raw as unknown as { l1Fee?: Hex }).l1Fee;
  if (!l1Fee)
    throw new ExecutorGuardError(
      "Receipt lacks the L1 data fee; refusing to guess actual spending."
    );
  const operatorFee = await client.readContract({
    address: GAS_ORACLE,
    abi: gasAbi,
    functionName: "getOperatorFee",
    args: [receipt.gasUsed],
    blockNumber: receipt.blockNumber,
  });
  const actualFee = receipt.gasUsed * receipt.effectiveGasPrice + BigInt(l1Fee) + operatorFee;
  const success = receipt.status === "success";
  const payouts = await client.getContractEvents({
    address: router,
    abi,
    eventName: "ProfitPaidOut",
    fromBlock: receipt.blockNumber,
    toBlock: receipt.blockNumber,
  });
  const paid = payouts
    .filter(
      (e) =>
        e.transactionHash === pending.hash &&
        e.args.asset?.toLowerCase() === USDC.toLowerCase() &&
        e.args.recipient?.toLowerCase() === recipient.toLowerCase()
    )
    .reduce((sum, e) => sum + (e.args.amount ?? 0n), 0n);
  const next = settleAttempt(state, profile, success, actualFee);
  if (success && paid <= 0n)
    next.halted = "Successful receipt has no expected profit payout; inspect before resuming.";
  audit("receipt", {
    hash: pending.hash,
    success,
    paidUsdc: formatUnits(paid, 6),
    actualFeeEth: formatEther(actualFee),
    reservationEth: formatEther(BigInt(pending.reservedWei)),
    block: String(receipt.blockNumber),
  });
  persist(next);
  log("settled", {
    hash: pending.hash,
    success,
    paidUsdc: formatUnits(paid, 6),
    actualFeeEth: formatEther(actualFee),
    halted: next.halted,
  });
}

let scan = 0;
async function cycle() {
  if (state.pending) {
    await reconcile();
    return;
  }
  if (state.halted || stopped()) {
    log("paused", { reason: state.halted || "STOP file or shutdown signal" });
    return;
  }
  // All loops are awaited: one scan, one prepared transaction, one pending nonce at a time.
  const block = await client.getBlock();
  if (Math.abs(Date.now() / 1000 - Number(block.timestamp)) > profile.maxQuoteAgeSeconds)
    throw new ExecutorGuardError("RPC head is stale.");
  const sizes = profile.quoteSizesUsdc;
  const routeIndex = Math.floor(scan / sizes.length) % (CANDIDATES.length * 2);
  const principal = parseUnits(sizes[scan % sizes.length], 6);
  scan++;
  const mid = CANDIDATES[Math.floor(routeIndex / 2)];
  const tokens: readonly Address[] =
    routeIndex % 2 === 0 ? [USDC, mid, WETH, USDC] : [USDC, WETH, mid, USDC];
  const quoteStartedAt = Date.now();
  const [quote, premiumBps, provider, gasPrice] = await Promise.all([
    bestV3Cycle(client, QUOTER, tokens, principal),
    readAavePremiumBps(client, pool),
    client.readContract({ address: pool, abi: poolAbi, functionName: "ADDRESSES_PROVIDER" }),
    client.getGasPrice(),
  ]);
  const owed = principal + flashPremium(principal, premiumBps);
  if (!quote || quote.amountOut <= owed) {
    log("no_profitable_quote", {
      principalUsdc: formatUnits(principal, 6),
      mid,
      reverse: routeIndex % 2 === 1,
      outputUsdc: quote ? formatUnits(quote.amountOut, 6) : null,
      premiumBps,
    });
    return;
  }
  const oracle = await client.readContract({
    address: provider,
    abi: providerAbi,
    functionName: "getPriceOracle",
  });
  const [prices, unit] = await Promise.all([
    client.readContract({
      address: oracle,
      abi: oracleAbi,
      functionName: "getAssetsPrices",
      args: [[WETH, USDC]],
    }),
    client.readContract({ address: oracle, abi: oracleAbi, functionName: "BASE_CURRENCY_UNIT" }),
  ]);
  // Aave's configured prices are used without assuming USDC is worth exactly one USD.
  if (unit !== 100_000_000n) throw new ExecutorGuardError("Unexpected Aave oracle quote currency.");
  const [ethPrice, usdcPrice] = prices;
  const target = parseUnits(profile.minNetProfitUsd ?? "1", 6); // Shadow screening assumption only.
  const maxFee = profile.maxFeePerTradeEth
    ? parseEther(profile.maxFeePerTradeEth)
    : parseEther("0.0001");
  const maxFeePerGas = gasPrice * 2n;
  if (maxFeePerGas > parseUnits(profile.maxGasGwei, 9)) {
    log("gas_price_cap");
    return;
  }
  let minimumProfit = profitFloor(target, maxFee, ethPrice, usdcPrice, unit);
  const slippageMinimum = (quote.amountOut * BigInt(10_000 - profile.maxSlippageBps)) / 10_000n;
  if (slippageMinimum > owed + minimumProfit) minimumProfit = slippageMinimum - owed;
  if (quote.amountOut < owed + minimumProfit) {
    log("edge_below_cost_floor");
    return;
  }
  const deadline = block.timestamp + BigInt(profile.maxQuoteAgeSeconds);
  const step = v3ExactInputStep(
    SWAP_ROUTER,
    quote.tokens,
    quote.fees,
    principal,
    owed + minimumProfit,
    router
  );
  // Wrap exactInput with an on-chain inclusion deadline.
  const steps = [
    {
      ...step,
      callData: encodeFunctionData({
        abi: deadlineAbi,
        functionName: "multicall",
        args: [deadline, [step.callData]],
      }),
    },
  ];
  const callArgs = [USDC, principal, minimumProfit, recipient, steps] as const;
  const data = encodeFunctionData({ abi, functionName: "executeGenericArbitrage", args: callArgs });
  // Shadow simulates from the authorized admin address and never constructs a signing client.
  const sender = live ? operator : admin;
  await client.simulateContract({
    account: sender,
    address: router,
    abi,
    functionName: "executeGenericArbitrage",
    args: callArgs,
  });
  const [estimatedGas, l1Fee, operatorFee] = await Promise.all([
    client.estimateGas({ account: sender, to: router, data }),
    estimateL1Fee(client, { account: sender, to: router, data, chain: base }),
    estimateOperatorFee(client, { account: sender, to: router, data, chain: base }),
  ]);
  const gas = (estimatedGas * 125n + 99n) / 100n;
  // 3x L1/operator estimate is a reservation, not a protocol-enforced L1 fee ceiling.
  const reserved = gas * maxFeePerGas + (l1Fee + operatorFee) * 3n;
  if (reserved > maxFee) {
    log("fee_cap", { reservedEth: formatEther(reserved) });
    return;
  }
  log("simulated_candidate", {
    principalUsdc: formatUnits(principal, 6),
    minProfitBeforeGasUsdc: formatUnits(minimumProfit, 6),
    reservedEth: formatEther(reserved),
    quoteAgeMs: Date.now() - quoteStartedAt,
  });
  if (!live || !account) return;
  // Refresh critical state immediately before signing. No funds/approval transactions are generated.
  await preflight();
  const [nonce, latestNonce, balance, latestBlock] = await Promise.all([
    client.getTransactionCount({ address: operator, blockTag: "pending" }),
    client.getTransactionCount({ address: operator, blockTag: "latest" }),
    client.getBalance({ address: operator }),
    client.getBlock(),
  ]);
  if (nonce !== latestNonce)
    throw new ExecutorGuardError("Dedicated operator has an externally pending transaction.");
  if (
    balance < reserved ||
    stopped() ||
    Date.now() - quoteStartedAt > profile.maxQuoteAgeSeconds * 1000 ||
    latestBlock.timestamp >= deadline
  )
    return;
  // Verify the limit once before signing and again against current time before persisting.
  reserveAttempt(state, profile, Date.now(), reserved, `0x${"0".repeat(64)}`, nonce);
  const request = {
    chainId: 8453,
    type: "eip1559" as const,
    to: router,
    data,
    value: 0n,
    nonce,
    gas,
    maxFeePerGas,
    maxPriorityFeePerGas: gasPrice / 10n,
  };
  const serialized = await account.signTransaction(request);
  const hash = keccak256(serialized);
  const next = reserveAttempt(state, profile, Date.now(), reserved, hash, nonce);
  if (stopped() || Date.now() - quoteStartedAt > profile.maxQuoteAgeSeconds * 1000) return;
  persist(next); // Hash + reservation reach disk BEFORE broadcasting, including uncertain RPC failures.
  audit("reserved", {
    hash,
    nonce,
    reservedWei: String(reserved),
    principalUsdc: formatUnits(principal, 6),
    minimumProfitUsdc: formatUnits(minimumProfit, 6),
  });
  const submission = await verifyPrivateSubmission(process.env);
  const wallet = createWalletClient({ chain: base, transport: submission.transport });
  try {
    const returnedHash = await wallet.sendRawTransaction({ serializedTransaction: serialized });
    if (returnedHash !== hash) throw new ExecutorGuardError("Submission hash mismatch.");
    log("submitted", { hash, nonce });
  } catch {
    persist({
      ...state,
      halted:
        "Submission result is uncertain; reconcile the saved hash before any further signing.",
    });
    log("submission_uncertain", { hash });
  }
}

async function acquireLock(): Promise<() => void> {
  const path = resolve(stateDir, "worker.lock");
  if (process.platform !== "win32") {
    // Kernel flock survives PID namespace changes and is released after crashes.
    // A helper holds it while the parent's stdin pipe stays open. Never remove this file.
    const child = spawn(
      "flock",
      [
        "-n",
        path,
        process.execPath,
        "-e",
        'process.stdout.write("LOCKED\\n"); process.stdin.resume()',
      ],
      {
        stdio: ["pipe", "pipe", "ignore"],
        env: { PATH: process.env.PATH },
      }
    );
    let released = false;
    child.on("exit", () => {
      if (!released) lockLost = true;
    });
    await new Promise<void>((done, reject) => {
      const timeout = setTimeout(() => {
        child.kill();
        reject(new ExecutorGuardError("Timed out obtaining the kernel process lock."));
      }, 5000);
      child.once("error", () => {
        clearTimeout(timeout);
        reject(
          new ExecutorGuardError("Install flock (util-linux) before starting the Linux worker.")
        );
      });
      child.once("exit", () => {
        clearTimeout(timeout);
        reject(new ExecutorGuardError("Another worker owns this state directory."));
      });
      child.stdout.once("data", () => {
        clearTimeout(timeout);
        done();
      });
    });
    return () => {
      released = true;
      child.stdin.end();
    };
  }
  // Windows PIDs share a namespace; stale locks are removed only for absent PIDs.
  if (existsSync(path)) {
    const pid = Number(readFileSync(path, "utf8"));
    if (!Number.isSafeInteger(pid) || pid <= 0)
      throw new ExecutorGuardError("Invalid lock; inspect before resuming.");
    try {
      process.kill(pid, 0);
      throw new ExecutorGuardError("Another worker owns this state directory.");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
    unlinkSync(path);
  }
  const fd = openSync(path, "wx", 0o600);
  writeFileSync(fd, String(process.pid));
  closeSync(fd);
  return () => {
    unlinkSync(path);
  };
}

async function main() {
  await preflight();
  if (preflightOnly) return;
  if (live) await verifyPrivateSubmission(process.env);
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const releaseLock = await acquireLock();
  try {
    state = existsSync(statePath)
      ? stateSchema.parse(JSON.parse(readFileSync(statePath, "utf8")))
      : newState(identity, Date.now());
    if (state.identity !== identity)
      throw new ExecutorGuardError("State belongs to a different router/operator.");
    persist(state);
    log("started", {
      router,
      operator,
      stateDir,
      signingEnabled: live,
      costTargetIsDraft: profile.minNetProfitUsd === null,
    });
    do {
      try {
        await cycle();
      } catch (error) {
        log("scan_failed", {
          errorType: error instanceof Error ? error.name : "Unknown",
          reason: error instanceof ExecutorGuardError ? error.message : undefined,
          detail:
            "RPC, simulation, or risk check stopped this scan; inspect saved pending state before retrying.",
        });
      }
      if (once || stopping) break;
      await sleep(profile.pollSeconds * 1000);
    } while (!stopping);
  } finally {
    releaseLock();
  }
}
main().catch((error) => {
  // Provider errors may embed credentials. Do not print error messages, stacks or URLs.
  log("startup_failed", {
    errorType: error instanceof Error ? error.name : "Unknown",
    reason: error instanceof ExecutorGuardError ? error.message : undefined,
    detail:
      "Check profile, router identity, operator authorization, environment and state permissions.",
  });
  process.exitCode = 1;
});
