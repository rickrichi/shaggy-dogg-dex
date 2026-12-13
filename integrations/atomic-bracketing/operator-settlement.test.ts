import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  encodeAbiParameters,
  encodeEventTopics,
  type Hex,
  keccak256,
  numberToHex,
  parseAbi,
  type PublicClient,
  TransactionReceiptNotFoundError,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  APPROVED_MAINNET_OPERATOR,
  APPROVED_MAINNET_OPERATORS,
  DEFAULT_PRIVATE_RELAY_URLS,
  executeOperatorSettlement,
  fileSettlementRiskStore,
  loadLiveSettlementConfig,
  MAINNET_UNISWAP_V2_ROUTER,
  MAINNET_USDC,
  MAINNET_WETH,
  SettlementRiskGuard,
} from "./operator-settlement";

const settledAbi = parseAbi([
  "event Settled(address indexed operator,address indexed tokenIn,uint256 amountIn,uint256 wethReceived)",
]);

const tempDirs: string[] = [];
function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "settlement-risk-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("live settlement risk limits and private relay execution", () => {
  const operatorPk = generatePrivateKey();
  const operatorAccount = privateKeyToAccount(operatorPk);
  const authPk = generatePrivateKey();
  const contractAddress = "0x1111111111111111111111111111111111111111" as const;
  const factoryAddress = "0x5C69bEe701ef814a2B6a3EDD4B1652CB9cc5aA6f" as const;
  const pairAddress = "0xB4e16d0168e52d35CaCD2c6185b44281Ec28C9Dc" as const;
  const fakeBytecode = "0x6080604052" as const;
  const codeHash = keccak256(fakeBytecode);
  const headHash = `0x${"b".repeat(64)}` as const;

  function baseEnv(dataDir: string, overrides: Record<string, string | undefined> = {}) {
    return {
      BRACKET_RPC_URL: "https://ethereum-rpc.publicnode.com",
      BRACKET_ROUTER: MAINNET_UNISWAP_V2_ROUTER,
      SETTLEMENT_MODE: "live",
      LIVE_CONFIRM: "I_UNDERSTAND_LOSSES_ARE_POSSIBLE",
      OPERATOR_SETTLEMENT_ADDRESS: contractAddress,
      OPERATOR_SETTLEMENT_CODE_HASH: codeHash,
      SETTLEMENT_OPERATOR_ADDRESS: operatorAccount.address,
      SETTLEMENT_APPROVED_OPERATORS: operatorAccount.address,
      OPERATOR_PRIVATE_KEY: operatorPk,
      FLASHBOTS_AUTH_KEY: authPk,
      SETTLEMENT_RELAY_URLS: "https://relay.flashbots.net,https://rpc.titanbuilder.xyz",
      SETTLEMENT_TOKEN_ALLOWLIST: MAINNET_USDC,
      SETTLEMENT_MAX_AMOUNT_IN: "2000000", // 2 USDC
      SETTLEMENT_MAX_LOSS_PER_SALE_WEI: "300000000000000", // 0.0003 ETH
      SETTLEMENT_DAILY_LOSS_LIMIT_WEI: "500000000000000", // 0.0005 ETH
      SETTLEMENT_PRIORITY_FEE_WEI: "500000000", // 0.5 gwei
      SETTLEMENT_BUNDLE_BLOCKS: "2",
      DATA_DIR: dataDir,
      OPERATOR_SETTLEMENT_ORDER: JSON.stringify({
        operator: operatorAccount.address,
        tokenIn: MAINNET_USDC,
        amountIn: "1000000", // 1 USDC (~0.00066667 ETH at 1500 USDC/ETH)
        minWethOut: "663000000000000", // ~0.000663 ETH floor
        deadline: "2000000000",
      }),
      ...overrides,
    };
  }

  function mockClient(opts?: {
    received?: bigint;
    landedReceived?: bigint;
    landedGasUsed?: bigint;
    includeReceipt?: boolean;
    revertedReceipt?: boolean;
  }): PublicClient {
    // 1,500,000 USDC / 1,000 WETH => 1 USDC = 0.000666666666666667 ETH (666,666,666,666,667 wei)
    const reserveUsdc = 1_500_000n * 10n ** 6n;
    const reserveWeth = 1_000n * 10n ** 18n;
    const received = opts?.received ?? 664_666_000_000_000n;
    let blockReads = 0;
    return {
      getChainId: vi.fn(async () => 1),
      getBlock: vi.fn(async () => ({
        number: 26_596_250n,
        hash: headHash,
        timestamp: 1_900_000_000n,
        baseFeePerGas: 100_000_000n, // 0.1 gwei
      })),
      getCode: vi.fn(async () => fakeBytecode),
      readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
        if (functionName === "operator") return operatorAccount.address;
        if (functionName === "paused") return false;
        if (functionName === "factory") return factoryAddress;
        if (functionName === "WETH") return MAINNET_WETH;
        if (functionName === "getPair") return pairAddress;
        if (functionName === "token0") return MAINNET_USDC;
        if (functionName === "token1") return MAINNET_WETH;
        if (functionName === "getReserves") return [reserveUsdc, reserveWeth, 0];
        throw new Error(`Unexpected readContract: ${functionName}`);
      }),
      simulateContract: vi.fn(async () => ({ result: received })),
      estimateGas: vi.fn(async () => 130_000n),
      getTransactionCount: vi.fn(async () => 7),
      simulateBlocks: vi.fn(async () => [
        {
          number: 26_596_251n,
          baseFeePerGas: 100_000_000n,
          calls: [
            {
              status: "success",
              gasUsed: 128_000n,
              data: numberToHex(received, { size: 32 }),
            },
          ],
        },
      ]),
      getBalance: vi.fn(async () => 10_000_000_000_000_000n),
      getBlockNumber: vi.fn(async () => {
        blockReads++;
        return 26_596_250n + BigInt(blockReads * 2);
      }),
      getTransactionReceipt: vi.fn(async ({ hash }: { hash: Hex }) => {
        if (opts?.includeReceipt === false) {
          throw new TransactionReceiptNotFoundError({ hash });
        }
        const topics = encodeEventTopics({
          abi: settledAbi,
          eventName: "Settled",
          args: { operator: operatorAccount.address, tokenIn: MAINNET_USDC },
        });
        const data = encodeAbiParameters(
          [{ type: "uint256" }, { type: "uint256" }],
          [1_000_000n, opts?.landedReceived ?? received]
        );
        return {
          status: opts?.revertedReceipt ? "reverted" : "success",
          blockNumber: 26_596_251n,
          gasUsed: opts?.landedGasUsed ?? 128_000n,
          effectiveGasPrice: 600_000_000n, // 0.6 gwei => 76,800,000,000,000 wei gas
          logs: opts?.revertedReceipt ? [] : [{ address: contractAddress, topics, data }],
        };
      }),
    } as unknown as PublicClient;
  }

  it("exposes approved mainnet operator allowlist and private relay defaults", () => {
    expect(APPROVED_MAINNET_OPERATORS).toEqual([
      "0x804E445427A0B867278a838C2d81a93A3A3200Be",
      "0x9dC0a2E92cC1f08050D2c5F560A45229CcF47C98",
      "0x88D67A5fEAafd4501B0E3510ebb3533b7d8245f2",
      "0xb28f30A08dDC6B8B9F3D36349cC47EfbF51AB365",
      "0x317fC8aC8e5f912d020a7f708Aa3924F1007C71D",
      "0x9d59061818fA9c3Bc3EfB74cfC7cd7cB6897F335",
      "0x88315fb3A3dC6ce4c997caeCdc74637C72857d28",
      "0xCA49914DF14fD811eD2155f2454C4C04B2519e3a",
    ]);
    expect(APPROVED_MAINNET_OPERATOR).toBe("0x804E445427A0B867278a838C2d81a93A3A3200Be");
    expect(DEFAULT_PRIVATE_RELAY_URLS).toContain("https://relay.flashbots.net");
  });

  it("refuses to sign or submit when per-sale loss limit is exceeded", async () => {
    const dir = makeTempDir();
    const signSpy = vi.fn();
    const fetchSpy = vi.fn();
    // Loose floor minWethOut=100_000_000_000_000 => worst-case loss ~0.000676 ETH > 0.0003 ETH per-sale cap
    const env = baseEnv(dir, {
      OPERATOR_SETTLEMENT_ORDER: JSON.stringify({
        operator: operatorAccount.address,
        tokenIn: MAINNET_USDC,
        amountIn: "1000000",
        minWethOut: "100000000000000",
        deadline: "2000000000",
      }),
    });
    const res = await executeOperatorSettlement(mockClient(), env, {
      signTransaction: signSpy,
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(res.status).toBe("rejected");
    expect(res.stage).toBe("risk");
    expect(res.reason).toBe("Per-sale loss limit exceeded");
    expect(signSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("refuses to sign or submit once the daily loss limit is hit or projected to breach", async () => {
    const dir = makeTempDir();
    const store = fileSettlementRiskStore(path.join(dir, "settlement-risk.json"));
    const now = new Date("2026-12-10T01:00:00Z");
    const guard = new SettlementRiskGuard(
      300_000_000_000_000n,
      450_000_000_000_000n,
      3,
      store,
      now
    );

    // Record 0.00040 ETH loss today (below 0.00045 ETH daily cap, so not yet halted,
    // but next sale has ~0.000145 ETH worst-case loss -> projected 0.000545 ETH > 0.00045 ETH cap!)
    guard.recordLanded(400_000_000_000_000n, now);
    expect(guard.snapshot(now).halted).toBe(false);

    const signSpy = vi.fn();
    const fetchSpy = vi.fn();
    const projectedBlocked = await executeOperatorSettlement(
      mockClient(),
      baseEnv(dir, { SETTLEMENT_DAILY_LOSS_LIMIT_WEI: "450000000000000" }),
      {
        riskGuard: guard,
        signTransaction: signSpy,
        fetchImpl: fetchSpy as unknown as typeof fetch,
        now: () => now,
      }
    );
    expect(projectedBlocked.status).toBe("rejected");
    expect(projectedBlocked.reason).toBe("Projected daily loss limit exceeded");
    expect(signSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();

    // Once realized loss hits the daily cap, halts immediately at entry before even reading chain state
    guard.recordLanded(60_000_000_000_000n, now);
    expect(guard.snapshot(now).halted).toBe(true);
    const reloaded = new SettlementRiskGuard(
      300_000_000_000_000n,
      450_000_000_000_000n,
      3,
      store,
      now
    );
    const client = mockClient();
    const hardBlocked = await executeOperatorSettlement(
      client,
      baseEnv(dir, { SETTLEMENT_DAILY_LOSS_LIMIT_WEI: "450000000000000" }),
      {
        riskGuard: reloaded,
        signTransaction: signSpy,
        fetchImpl: fetchSpy as unknown as typeof fetch,
        now: () => now,
      }
    );
    expect(hardBlocked.status).toBe("rejected");
    expect(hardBlocked.reason).toBe("Daily loss limit reached");
    expect(signSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(client.getBlock).not.toHaveBeenCalled();

    // Rolling over to the next UTC day clears the daily counter
    const nextDay = new Date("2026-12-11T00:00:05Z");
    expect(reloaded.snapshot(nextDay).halted).toBe(false);
    expect(reloaded.snapshot(nextDay).realizedLossWei).toBe("0");
  });

  it("fails closed when the persisted risk state file is corrupted", async () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, "settlement-risk.json"), "{corrupted-json");
    const signSpy = vi.fn();
    const fetchSpy = vi.fn();
    const res = await executeOperatorSettlement(mockClient(), baseEnv(dir), {
      signTransaction: signSpy,
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(res.status).toBe("rejected");
    expect(res.stage).toBe("risk");
    expect(res.reason).toBe("Corrupted settlement risk store");
    expect(signSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects non-allowlisted tokens, oversized orders, and public RPC relay URLs", () => {
    const dir = makeTempDir();
    expect(() =>
      loadLiveSettlementConfig(
        baseEnv(dir, { SETTLEMENT_RELAY_URLS: "https://ethereum-rpc.publicnode.com" })
      )
    ).toThrow("must not match public read RPC");
    expect(() =>
      loadLiveSettlementConfig(baseEnv(dir, { FLASHBOTS_AUTH_KEY: operatorPk }))
    ).toThrow("must differ from operator key");
    expect(() =>
      loadLiveSettlementConfig(baseEnv(dir, { SETTLEMENT_APPROVED_OPERATORS: undefined }))
    ).toThrow("not in SETTLEMENT_APPROVED_OPERATORS");
  });

  it("submits via private relay eth_sendBundle with X-Flashbots-Signature, reconciles receipt, and persists loss", async () => {
    const dir = makeTempDir();
    const relayBodies: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const fetchSpy = vi.fn(async (url: string | URL, init?: RequestInit) => {
      relayBodies.push({
        url: String(url),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: String(init?.body ?? ""),
      });
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, result: { bundleHash: "0x123" } }),
        {
          status: 200,
        }
      );
    });
    const res = await executeOperatorSettlement(mockClient(), baseEnv(dir), {
      fetchImpl: fetchSpy as unknown as typeof fetch,
      pollIntervalMs: 10,
    });
    expect(res.status).toBe("landed");
    if (res.status !== "landed") throw new Error("expected landed");
    expect(res.acceptedRelays).toEqual(["relay.flashbots.net", "rpc.titanbuilder.xyz"]);
    expect(res.simulatedReceivedWei).toBe(664_666_000_000_000n);
    expect(res.simulatedGasUsed).toBe(128_000n);
    expect(res.estimatedGas).toBe(130_000n);
    expect(res.receivedDriftWei).toBe(0n);
    expect(res.gasUsedDrift).toBe(0n);
    // 2 target blocks * 2 private relays = 4 eth_sendBundle calls, zero eth_sendRawTransaction calls
    expect(relayBodies).toHaveLength(4);
    for (const call of relayBodies) {
      const parsed = JSON.parse(call.body);
      expect(parsed.method).toBe("eth_sendBundle");
      expect(call.headers["X-Flashbots-Signature"]).toMatch(/^0x[0-9a-fA-F]{40}:0x[0-9a-fA-F]+$/);
    }
    // referenceWethWei (666,666,666,666,667) + gasCostWei (76,800,000,000,000) - received (664,666,000,000,000)
    // = 78,800,666,666,667 wei realized loss persisted to settlement-risk.json
    expect(res.realizedLossWei).toBe(78_800_666_666_667n);
    expect(res.risk.realizedLossWei).toBe("78800666666667");
    expect(res.risk.salesLanded).toBe(1);

    // Repeating the exact same order is skipped idempotently without re-signing or re-submitting
    const signSpy = vi.fn();
    const duplicate = await executeOperatorSettlement(mockClient(), baseEnv(dir), {
      signTransaction: signSpy,
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(duplicate.status).toBe("skipped");
    expect(signSpy).not.toHaveBeenCalled();
  });

  it("records signed output and gas drift against the next-block simulation", async () => {
    const dir = makeTempDir();
    const fetchSpy = vi.fn(async () => new Response(
      JSON.stringify({ jsonrpc: "2.0", id: 1, result: { bundleHash: "0x123" } }),
      { status: 200 }
    ));
    const res = await executeOperatorSettlement(
      mockClient({ landedReceived: 664_665_999_999_000n, landedGasUsed: 127_000n }),
      baseEnv(dir),
      { fetchImpl: fetchSpy as unknown as typeof fetch, pollIntervalMs: 10 }
    );
    expect(res.status).toBe("landed");
    if (res.status !== "landed") throw new Error("expected landed");
    expect(res.simulatedReceivedWei).toBe(664_666_000_000_000n);
    expect(res.wethReceived).toBe(664_665_999_999_000n);
    expect(res.receivedDriftWei).toBe(-1_000n);
    expect(res.simulatedGasUsed).toBe(128_000n);
    expect(res.gasUsedDrift).toBe(-1_000n);
  });

  it("records zero gas loss when a private bundle expires without inclusion", async () => {
    const dir = makeTempDir();
    const fetchSpy = vi.fn(
      async () =>
        new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { bundleHash: "0x456" } }), {
          status: 200,
        })
    );
    const res = await executeOperatorSettlement(
      mockClient({ includeReceipt: false }),
      baseEnv(dir),
      {
        fetchImpl: fetchSpy as unknown as typeof fetch,
        pollIntervalMs: 5,
        maxWaitMs: 50,
      }
    );
    expect(res.status).toBe("not_included");
    if (res.status !== "not_included") throw new Error("expected not_included");
    expect(res.gasCostWei).toBe(0n);
    expect(res.realizedLossWei).toBe(0n);
    expect(res.risk.realizedLossWei).toBe("0");
  });
});
