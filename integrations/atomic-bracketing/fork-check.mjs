// Rehearse one operator-funded sale through the installed MEV Authority host on a private Anvil fork.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  createPublicClient,
  createWalletClient,
  decodeFunctionData,
  http,
  keccak256,
  parseAbi,
  parseTransaction,
  recoverTransactionAddress,
  toHex,
} from "viem";
import { mainnet } from "viem/chains";

const [botRoot, contractsRoot] = process.argv.slice(2, 4).map((arg) => path.resolve(arg));
assert(botRoot && contractsRoot, "Pass the bot and reference project directories");
const mode = process.argv[4];
const multiple = /^--heads=([1-9][0-9]*)$/.exec(mode ?? "");
assert(
  mode === undefined || mode === "--head" || multiple,
  "Use --head or --heads=N for fresh snapshots"
);
const freshHead = mode === "--head" || Boolean(multiple);
const upstreamUrl = process.env.SETTLEMENT_FORK_RPC || "https://ethereum-rpc.publicnode.com";
const upstream = createPublicClient({ chain: mainnet, transport: http(upstreamUrl) });
const runs = multiple ? Number(multiple[1]) : 1;
assert(Number.isSafeInteger(runs), "Invalid sample count");
let previous = 0n;
for (let index = 0; index < runs; index++) {
  let head = freshHead ? await upstream.getBlock() : null;
  const waitUntil = Date.now() + 120_000;
  while (head && head.number <= previous) {
    assert(Date.now() < waitUntil, "Upstream head stopped advancing");
    await sleep(2_000);
    head = await upstream.getBlock();
  }
  await rehearse(head);
  previous = head?.number ?? 0n;
}

async function rehearse(head) {
  const forkBlock = head?.number ?? 26596023n;
  const forkHash =
    head?.hash ?? "0x61a5f660697ff4e3a161555344a22be8422c387b6d552dfea0952d8b00ea0d32";
  const router = "0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D";
  const weth = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
  const token = freshHead
    ? "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
    : "0xdAC17F958D2ee523a2206206994597C13D831ec7";
  const tokenAbi = parseAbi([
    "function balanceOf(address) view returns (uint256)",
    "function approve(address,uint256)",
    "function allowance(address,address) view returns (uint256)",
    "function transfer(address,uint256)",
  ]);
  const routerAbi = parseAbi([
    "function getAmountsOut(uint256,address[]) view returns (uint256[])",
    "function swapExactETHForTokens(uint256,address[],address,uint256) payable returns (uint256[])",
  ]);
  const cwd = await mkdtemp(path.join(tmpdir(), "operator-settlement-fork-"));
  async function freePort() {
    const server = createServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = server.address().port;
    await new Promise((resolve) => server.close(resolve));
    return port;
  }
  function child(program, args, env) {
    const proc = spawn(program, args, { cwd, env, stdio: "ignore", windowsHide: true });
    proc.on("error", (error) => {
      proc.launchError = error;
    });
    return proc;
  }
  async function waitFor(proc, sample, label) {
    for (let i = 0; i < 240; i++) {
      if (proc.launchError) throw proc.launchError;
      assert(proc.exitCode === null && proc.signalCode === null, label + " process exited");
      const result = await sample();
      if (result) return result;
      await sleep(250);
    }
    throw new Error(label + " timed out");
  }
  async function stop(proc) {
    if (!proc || proc.exitCode !== null || proc.signalCode !== null || !proc.pid) return;
    const exit = once(proc, "exit");
    proc.kill();
    await exit;
  }

  const port = await freePort();
  const rpc = "http://127.0.0.1:" + port;
  const node = child(
    "anvil",
    [
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--accounts",
      "1",
      "--mnemonic-random",
      "--quiet",
      "--fork-url",
      process.env.SETTLEMENT_FORK_RPC || "https://ethereum-rpc.publicnode.com",
      "--fork-block-number",
      String(forkBlock),
    ],
    process.env
  );
  const client = createPublicClient({
    chain: mainnet,
    transport: http(rpc, { retryCount: 0 }),
    cacheTime: 0,
  });
  const allowed = new Set([
    "eth_chainId",
    "eth_getBlockByNumber",
    "eth_getCode",
    "eth_call",
    "eth_estimateGas",
    "eth_getTransactionCount",
    "eth_simulateV1",
  ]);
  const blocked = [],
    requests = [];
  // The harness alone can transact on its disposable node. Record and constrain all host RPC traffic.
  const rpcProxy = createServer(async (req, res) => {
    try {
      let body = "";
      for await (const chunk of req) body += chunk;
      const rpcBody = JSON.parse(body);
      for (const entry of [].concat(rpcBody)) {
        if (!allowed.has(entry.method)) {
          blocked.push(entry.method);
          throw new Error("unexpected RPC");
        }
        requests.push(entry);
      }
      const upstream = await fetch(rpc, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
      res
        .writeHead(upstream.status, { "content-type": "application/json" })
        .end(await upstream.text());
    } catch {
      res.writeHead(400).end();
    }
  });
  try {
    await waitFor(node, () => client.getChainId().catch(() => null), "Anvil startup");
    assert(
      (await client.request({ method: "web3_clientVersion" })).toLowerCase().includes("anvil")
    );
    assert.equal((await client.getBlock()).hash, forkHash);
    rpcProxy.listen(0, "127.0.0.1");
    await once(rpcProxy, "listening");
    const [account] = await client.request({ method: "eth_accounts" });
    const wallet = createWalletClient({ chain: mainnet, account, transport: http(rpc) });
    async function mine(hash) {
      const receipt = await client.waitForTransactionReceipt({
        hash: await hash,
        pollingInterval: 50,
      });
      assert.equal(receipt.status, "success");
      return receipt;
    }
    async function deploy(name, args) {
      const file = path.join(contractsRoot, "contracts", "out", name + ".sol", name + ".json");
      const { abi, bytecode } = JSON.parse(await readFile(file, "utf8"));
      const receipt = await mine(wallet.deployContract({ abi, bytecode: bytecode.object, args }));
      assert(receipt.contractAddress);
      return { address: receipt.contractAddress, abi };
    }
    const settlement = await deploy("OperatorSwapSettlement", []);
    const legacy = await deploy("BracketExecutor", [weth]);
    const deadline = (await client.getBlock()).timestamp + 3600n;
    await mine(
      wallet.writeContract({
        address: router,
        abi: routerAbi,
        functionName: "swapExactETHForTokens",
        args: [1n, [weth, token], account, deadline],
        value: 10n ** 17n,
      })
    );
    const balance = (asset, holder) =>
      client.readContract({
        address: asset,
        abi: tokenAbi,
        functionName: "balanceOf",
        args: [holder],
      });
    const inventory = await balance(token, account);
    let amount = inventory / 2n;
    let observedSwapBlock = null;
    if (freshHead) {
      // Sample a mined USDC-in sale on the canonical pair. Replay an operator-owned order of bounded size.
      const swap = parseAbi([
        "event Swap(address indexed sender,uint256 amount0In,uint256 amount1In,uint256 amount0Out,uint256 amount1Out,address indexed to)",
      ])[0];
      const logs = await upstream.getLogs({
        event: swap,
        address: "0xB4e16d0168e52d35CaCD2c6185b44281Ec28C9Dc",
        fromBlock: forkBlock - 255n,
        toBlock: forkBlock,
      });
      const trade = logs.findLast((log) => log.args.amount0In > 0n && log.args.amount1Out > 0n);
      assert(trade, "No recent confirmed USDC-in swap in the sample");
      assert.equal(
        (await upstream.getBlock({ blockNumber: forkBlock })).hash,
        forkHash,
        "Head changed during log sample"
      );
      observedSwapBlock = String(trade.blockNumber);
      amount = trade.args.amount0In < amount ? trade.args.amount0In : amount;
    }
    await mine(
      wallet.writeContract({
        address: token,
        abi: tokenAbi,
        functionName: "approve",
        args: [settlement.address, amount],
      })
    );
    const [, quote] = await client.readContract({
      address: router,
      abi: routerAbi,
      functionName: "getAmountsOut",
      args: [amount, [token, weth]],
    });
    const codeHash = keccak256(await client.getCode({ address: settlement.address }));
    async function hostPreview(label, min, target = settlement.address) {
      const dataRoot = path.join(cwd, label);
      const order = {
        operator: account,
        tokenIn: token,
        amountIn: String(amount),
        minWethOut: String(min),
        deadline: String(deadline),
      };
      const env = {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        AUTHORITY_PORT: String(await freePort()),
        AUTHORITY_EXTRA: "atomic-bracketing",
        AUTHORITY_INSTANCES: "atomic-bracketing",
        DATA_ROOT: dataRoot,
        BRACKET_MODE: "shadow",
        BRACKET_ROUTER: router,
        BRACKET_MAX_CAPITAL_WEI: "1",
        BRACKET_RPC_URL: "http://127.0.0.1:" + rpcProxy.address().port,
        OPERATOR_SETTLEMENT_ADDRESS: target,
        OPERATOR_SETTLEMENT_CODE_HASH: codeHash,
        OPERATOR_SETTLEMENT_ORDER: JSON.stringify(order),
      };
      const host = child(process.execPath, [path.join(botRoot, "dist", "host.js")], env);
      try {
        return await waitFor(
          host,
          async () => {
            try {
              return JSON.parse(
                await readFile(
                  path.join(dataRoot, "atomic-bracketing", "operator-settlement-preview.json"),
                  "utf8"
                )
              );
            } catch (err) {
              if (err.code !== "ENOENT") throw err;
            }
          },
          "Host " + label
        );
      } finally {
        await stop(host);
      }
    }
    const wrong = await hostPreview("legacy", quote, legacy.address);
    assert.equal(wrong.reason, "Settlement bytecode mismatch");
    assert.equal(wrong.transaction, undefined);
    assert(
      !requests.some(
        (req) =>
          ["eth_call", "eth_estimateGas"].includes(req.method) &&
          req.params?.[0]?.to?.toLowerCase() === legacy.address.toLowerCase()
      )
    );
    const floor = await hostPreview("floor", quote + 1n);
    assert.equal(floor.stage, "simulation");
    assert.equal(floor.reason, "UniswapV2Router: INSUFFICIENT_OUTPUT_AMOUNT");
    assert.equal(floor.transaction, undefined);
    const authorityCall = (functionName, args) =>
      wallet.writeContract({
        address: settlement.address,
        abi: settlement.abi,
        functionName,
        args,
      });
    const allowance = (owner, spender) =>
      client.readContract({
        address: token,
        abi: tokenAbi,
        functionName: "allowance",
        args: [owner, spender],
      });
    await mine(authorityCall("setPaused", [true]));
    const paused = await hostPreview("paused", quote);
    assert.equal(paused.reason, "SettlementPaused");
    assert.equal(paused.transaction, undefined);
    // Direct negative test on Anvil: an already-built call must revert if the operator pauses.
    const failedHash = await wallet.writeContract({
      address: settlement.address,
      abi: settlement.abi,
      functionName: "settle",
      args: [token, amount, quote, deadline],
      gas: 350000n,
    });
    const failed = await client.waitForTransactionReceipt({
      hash: failedHash,
      pollingInterval: 50,
    });
    assert.equal(failed.status, "reverted");
    assert.equal(await balance(token, settlement.address), 0n);
    assert.equal(await balance(weth, settlement.address), 0n);
    assert.equal(await allowance(settlement.address, router), 0n);
    assert.equal(await allowance(account, settlement.address), amount);
    const beforeRecovery = await balance(token, account);
    await mine(
      wallet.writeContract({
        address: token,
        abi: tokenAbi,
        functionName: "transfer",
        args: [settlement.address, 1n],
      })
    );
    await mine(authorityCall("recoverToken", [token, 1n]));
    assert.equal(await balance(token, account), beforeRecovery);
    assert.equal(await balance(token, settlement.address), 0n);
    await mine(authorityCall("setPaused", [false]));
    const initialNonce = await client.getTransactionCount({ address: account });
    const before = await balance(weth, account);
    const result = await hostPreview("valid", quote / 2n);
    assert.equal(result.status, "simulated", JSON.stringify(result));
    assert.equal(BigInt(result.received), quote);
    assert.equal(await client.getTransactionCount({ address: account }), initialNonce);
    const tx = result.transaction;
    assert.equal(tx.to.toLowerCase(), settlement.address.toLowerCase());
    assert.equal(tx.from.toLowerCase(), account.toLowerCase());
    assert.equal(tx.value, "0");
    const decoded = decodeFunctionData({ abi: settlement.abi, data: tx.data });
    assert.equal(decoded.functionName, "settle");
    assert.deepEqual(decoded.args, [token, amount, quote / 2n, deadline]);
    assert(
      requests.some((req) => req.method === "eth_estimateGas" && req.params[0].data === tx.data)
    );
    const simulated = requests.find((req) => req.method === "eth_simulateV1");
    assert.equal(simulated.params[0].blockStateCalls.length, 1);
    const calls = simulated.params[0].blockStateCalls[0].calls;
    assert.equal(calls.length, 1);
    assert.equal(calls[0].data, tx.data);
    assert.equal(calls[0].to.toLowerCase(), settlement.address.toLowerCase());
    assert.deepEqual(blocked, []);
    // Only the disposable Anvil signer constructs the private-relay simulation envelope.
    // Replay its sole signed sale locally. Keep raw signatures out of logs and host files.
    const signed = await wallet.signTransaction({
      to: tx.to,
      value: BigInt(tx.value),
      data: tx.data,
      gas: BigInt(tx.gas),
      gasPrice: BigInt(tx.gasPrice),
      nonce: tx.nonce,
      type: "legacy",
    });
    const simulationBundle = {
      txs: [signed],
      blockNumber: toHex(BigInt(result.targetBlock)),
      stateBlockNumber: toHex(BigInt(result.blockNumber)),
    };
    assert.equal(
      BigInt(simulationBundle.blockNumber),
      BigInt(simulationBundle.stateBlockNumber) + 1n
    );
    assert.equal(
      (await recoverTransactionAddress({ serializedTransaction: signed })).toLowerCase(),
      account.toLowerCase()
    );
    const parsed = parseTransaction(signed);
    assert.equal(parsed.chainId, 1);
    assert.equal(parsed.to.toLowerCase(), settlement.address.toLowerCase());
    assert.equal(parsed.data, calls[0].data);
    const receipt = await mine(
      wallet.sendRawTransaction({ serializedTransaction: simulationBundle.txs[0] })
    );
    assert.equal((await balance(weth, account)) - before, quote);
    assert.equal(receipt.blockNumber, BigInt(result.targetBlock));
    const realizedNet = quote - receipt.gasUsed * receipt.effectiveGasPrice;
    assert.equal(realizedNet, BigInt(result.netProceedsWei), "net proceeds drift");
    assert.equal(await balance(token, settlement.address), 0n);
    assert.equal(await balance(weth, settlement.address), 0n);
    assert.equal(await allowance(settlement.address, router), 0n);
    assert.equal(await allowance(account, settlement.address), 0n);
    console.log(
      JSON.stringify({
        forkBlock: String(forkBlock),
        forkHash,
        observedSwapBlock,
        inputBaseUnits: String(amount),
        estimatedGas: tx.gas,
        simulatedGas: String(result.simulatedGasUsed),
        receiptGas: String(receipt.gasUsed),
        receivedWei: result.received,
        netProceedsWei: String(realizedNet),
        legacy: wrong.reason,
        floor: floor.reason,
        paused: paused.reason,
        dustRecoveredBaseUnits: "1",
        hostWriteRequests: blocked.length,
      })
    );
  } finally {
    await stop(node);
    if (rpcProxy.listening) {
      rpcProxy.closeAllConnections();
      await new Promise((resolve) => rpcProxy.close(resolve));
    }
    await rm(cwd, { recursive: true, force: true });
  }
}
