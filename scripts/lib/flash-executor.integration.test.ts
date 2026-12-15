// @vitest-environment node
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { build } from "esbuild";
import {
  decodeFunctionData,
  encodeFunctionResult,
  type Hex,
  keccak256,
  parseAbi,
  parseTransaction,
  toHex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import draft from "../../config/base-flash-executor.json";

const callsAbi = parseAbi([
  "function aggregate3((address target,bool allowFailure,bytes callData)[] calls) payable returns ((bool success,bytes returnData)[])",
  "function multicall(uint256 deadline,bytes[] data) payable returns (bytes[])",
  "function getEthBalance(address) view returns (uint256)",
  "function admin() view returns (address)",
  "function aavePool() view returns (address)",
  "function isOperator(address) view returns (bool)",
  "function balanceOf(address) view returns (uint256)",
  "function ADDRESSES_PROVIDER() view returns (address)",
  "function getPriceOracle() view returns (address)",
  "function BASE_CURRENCY_UNIT() view returns (uint256)",
  "function getAssetsPrices(address[]) view returns (uint256[])",
  "function FLASHLOAN_PREMIUM_TOTAL() view returns (uint128)",
  "function getL1Fee(bytes) view returns (uint256)",
  "function getOperatorFee(uint256) view returns (uint256)",
  "function quoteExactInput(bytes path,uint256 amountIn) returns (uint256 amountOut,uint160[] sqrtPriceX96AfterList,uint32[] initializedTicksCrossedList,uint256 gasEstimate)",
  "function executeGenericArbitrage(address asset,uint256 amount,uint256 minNetProfit,address recipient,(address target,address tokenIn,uint256 amountIn,bytes callData)[] steps)",
]);
const code = "0x60006000" as Hex;
const root = mkdtempSync(join(tmpdir(), "flash-worker-test-"));
let server: Server;
let endpoint: string;
let profitable = false;
let simulationFails = false;
let methods: string[] = [];
let authorized = false;
let submitFails = false;
let expectedStatePath = "";
const fixtureKey = `0x${"0".repeat(63)}1` as Hex;
const fixtureOperator = privateKeyToAccount(fixtureKey).address;
let mockErrors: string[] = [];
let simulatedArgs: readonly unknown[] | undefined;

function call(data: Hex): Hex {
  const decoded = decodeFunctionData({ abi: callsAbi, data });
  const name = decoded.functionName;
  if (name === "aggregate3") {
    const results = decoded.args[0].map((item) => {
      try {
        return { success: true, returnData: call(item.callData) };
      } catch {
        return { success: false, returnData: "0x" as Hex };
      }
    });
    return encodeFunctionResult({ abi: callsAbi, functionName: name, result: results });
  }
  if (name === "executeGenericArbitrage") {
    simulatedArgs = decoded.args;
    if (simulationFails) throw new Error("provider-credential-must-never-appear-in-logs");
    return "0x";
  }
  let result: unknown;
  switch (name) {
    case "admin":
      result = draft.admin;
      break;
    case "aavePool":
      result = draft.aavePool;
      break;
    case "isOperator":
      result = authorized;
      break;
    case "balanceOf":
      result = 0n;
      break;
    case "getEthBalance":
      result = 10n ** 18n;
      break;
    case "ADDRESSES_PROVIDER":
    case "getPriceOracle":
      result = draft.aavePool;
      break;
    case "BASE_CURRENCY_UNIT":
      result = 100_000000n;
      break;
    case "getAssetsPrices":
      result = [3000_00000000n, 100_000000n];
      break;
    case "FLASHLOAN_PREMIUM_TOTAL":
      result = 5n;
      break;
    case "getL1Fee":
    case "getOperatorFee":
      result = 1_000_000n;
      break;
    case "quoteExactInput":
      result = [profitable ? 1100_000000n : 999_000000n, [], [], 500_000n];
      break;
    case "multicall":
      result = [];
      break;
    default:
      throw new Error("Unexpected mocked contract call");
  }
  return encodeFunctionResult({ abi: callsAbi, functionName: name, result } as Parameters<
    typeof encodeFunctionResult
  >[0]);
}

beforeAll(async () => {
  await build({
    entryPoints: ["scripts/base-flash-executor.ts"],
    outfile: join(root, "worker.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    tsconfig: "scripts/tsconfig.json",
    legalComments: "none",
  });
  server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const rpc = JSON.parse(body);
    const respond = (request: { id: number; method: string; params: unknown[] }) => {
      methods.push(request.method);
      let result: unknown;
      try {
        switch (request.method) {
          case "eth_sendRawTransaction": {
            const serialized = request.params[0] as Hex;
            const hash = keccak256(serialized);
            const saved = JSON.parse(readFileSync(expectedStatePath, "utf8"));
            if (saved.pending?.hash !== hash || BigInt(saved.chargedWei) <= 0n)
              throw new Error("reservation-not-persisted-before-broadcast");
            const tx = parseTransaction(serialized);
            if (
              tx.chainId !== 8453 ||
              tx.to?.toLowerCase() !== draft.router.toLowerCase() ||
              (tx.value ?? 0n) !== 0n
            )
              throw new Error("invalid-signed-transaction");
            if (submitFails) throw new Error("submission-timeout-after-node-may-have-accepted");
            result = hash;
            break;
          }
          case "eth_getTransactionCount":
            result = "0x0";
            break;
          case "eth_getTransactionReceipt":
            result = null;
            break;
          case "eth_blockNumber":
            result = "0x100";
            break;
          case "eth_chainId":
            result = "0x2105";
            break;
          case "eth_getCode":
            result = code;
            break;
          case "eth_getBalance":
            result = toHex(10n ** 18n);
            break;
          case "eth_gasPrice":
            result = toHex(1_000_000n);
            break;
          case "eth_estimateGas":
            result = toHex(500_000n);
            break;
          case "eth_getBlockByNumber":
            result = {
              number: "0x100",
              timestamp: toHex(BigInt(Math.floor(Date.now() / 1000))),
              hash: `0x${"ab".repeat(32)}`,
              parentHash: `0x${"cd".repeat(32)}`,
              gasLimit: toHex(30_000_000n),
              gasUsed: "0x0",
              transactions: [],
              baseFeePerGas: "0x1",
              extraData: "0x",
            };
            break;
          case "eth_call":
            result = call((request.params[0] as { data: Hex }).data);
            break;
          default:
            throw new Error(`Unexpected RPC method ${request.method}`);
        }
        return { jsonrpc: "2.0", id: request.id, result };
      } catch (error) {
        mockErrors.push((error as Error).message);
        return {
          jsonrpc: "2.0",
          id: request.id,
          error: { code: -32000, message: (error as Error).message },
        };
      }
    };
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(Array.isArray(rpc) ? rpc.map(respond) : respond(rpc)));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}, 30_000);
afterAll(async () => {
  await new Promise<void>((done, reject) =>
    server.close((error) => (error ? reject(error) : done()))
  );
});

async function run(name: string, liveMode = false) {
  methods = [];
  mockErrors = [];
  simulatedArgs = undefined;
  const profile = join(root, `${name}.json`);
  const p = {
    ...draft,
    routerCodeHash: keccak256(code),
    ...(liveMode
      ? {
          mode: "live",
          operator: fixtureOperator,
          maxBorrowUsdc: "1000",
          minNetProfitUsd: "2",
          dailyGasBudgetEth: "0.0003",
          maxFeePerTradeEth: "0.0001",
        }
      : {}),
  };
  authorized = liveMode;
  expectedStatePath = join(root, name, "state.json");
  writeFileSync(profile, JSON.stringify(p));
  // Redirect ONLY the fixture provider URL; fail any unexpected external request.
  const preload = join(root, "mock-fetch.mjs");
  writeFileSync(
    preload,
    `const realFetch=globalThis.fetch;globalThis.fetch=(input,init)=>{const request=new Request(input,init);const url=request.url;const local=new URL(${JSON.stringify(endpoint)}).href;if(url==='https://base-mainnet.g.alchemy.com/v2/fixture')return realFetch(new Request(local,request));if(url!==local)throw new Error('external-network-forbidden-in-test');return realFetch(request)};`
  );
  const child = spawn(
    process.execPath,
    [
      "--import",
      pathToFileURL(preload).href,
      join(root, "worker.mjs"),
      "--profile",
      profile,
      "--state-dir",
      join(root, name),
      "--once",
      ...(liveMode ? ["--live"] : []),
    ],
    {
      cwd: resolve("."),
      env: {
        ...process.env,
        BASE_RPC_HTTP: endpoint,
        PRIVATE_BASE_RPC_HTTP: liveMode ? "https://base-mainnet.g.alchemy.com/v2/fixture" : "",
        PRIVATE_BASE_RPC_PROVIDER: "alchemy",
        OPERATOR_PRIVATE_KEY: liveMode ? fixtureKey : "intentionally-invalid-shadow-must-ignore-it",
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  const exitCode = await new Promise<number | null>((done, reject) => {
    child.on("error", reject);
    child.on("close", done);
  });
  if (exitCode !== 0) throw new Error(output + JSON.stringify({ methods, mockErrors }));
  expect(exitCode).toBe(0);
  if (!liveMode) {
    expect(methods.some((m) => /send|sign/i.test(m))).toBe(false);
    expect(JSON.parse(readFileSync(join(root, name, "state.json"), "utf8")).pending).toBeNull();
  }
  expect(mockErrors).not.toContain("reservation-not-persisted-before-broadcast");
  expect(mockErrors).not.toContain("invalid-signed-transaction");
  return output;
}

describe("unattended worker mocked RPC execution", () => {
  it("scans an unprofitable market without constructing a signing client", async () => {
    profitable = false;
    simulationFails = false;
    const output = await run("no-edge");
    expect(output).toContain("no_profitable_quote");
    expect(simulatedArgs).toBeUndefined();
  });
  it("simulates a profitable route with repayment, full fee floor, recipient and deadline guards", async () => {
    profitable = true;
    simulationFails = false;
    const output = await run("profitable-shadow");
    expect(output).toContain("simulated_candidate");
    const [, principal, minimum, recipient, steps] = simulatedArgs as readonly [
      string,
      bigint,
      bigint,
      string,
      ReadonlyArray<{ callData: Hex }>,
    ];
    expect(principal).toBe(1000_000000n);
    expect(minimum).toBeGreaterThanOrEqual(1_300000n); // Draft $1 + full 0.0001 ETH allowance at $3,000/ETH.
    expect(recipient.toLowerCase()).toBe(draft.recipient.toLowerCase());
    const wrapper = decodeFunctionData({ abi: callsAbi, data: steps[0].callData });
    expect(wrapper.functionName).toBe("multicall");
    expect((wrapper.args as readonly [bigint, readonly Hex[]])[0]).toBeGreaterThan(
      BigInt(Math.floor(Date.now() / 1000))
    );
  });
  it("persists the exact signed Base transaction hash before a mocked submission", async () => {
    profitable = true;
    simulationFails = false;
    submitFails = false;
    const output = await run("live-fixture", true);
    expect(output).toContain('"event":"submitted"');
    const saved = JSON.parse(readFileSync(expectedStatePath, "utf8"));
    expect(saved.pending).not.toBeNull();
    expect(saved.attempts).toHaveLength(1);
    // Restart with the same journal: reconcile instead of signing another nonce.
    const restart = await run("live-fixture", true);
    expect(restart).toContain('"event":"pending"');
    expect(methods).not.toContain("eth_sendRawTransaction");
  });
  it("retains the pending hash and halts after an uncertain mocked submission", async () => {
    profitable = true;
    simulationFails = false;
    submitFails = true;
    const output = await run("uncertain-fixture", true);
    expect(output).toContain("submission_uncertain");
    const saved = JSON.parse(readFileSync(expectedStatePath, "utf8"));
    expect(saved.pending).not.toBeNull();
    expect(saved.halted).toContain("uncertain");
    expect(saved.attempts).toHaveLength(1);
    submitFails = false;
    await run("uncertain-fixture", true);
    expect(methods).not.toContain("eth_sendRawTransaction");
  });
  it("holds a failing simulation and redacts credential-bearing provider errors", async () => {
    profitable = true;
    simulationFails = true;
    const output = await run("failed-simulation");
    expect(output).toContain("scan_failed");
    expect(output).not.toContain("provider-credential");
    expect(output).not.toContain("simulated_candidate");
  });
});
