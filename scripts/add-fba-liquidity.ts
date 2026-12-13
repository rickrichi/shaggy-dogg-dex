// Add liquidity to each configured token/WETH pool on Uniswap V2 (Base).
// Dry run by default (simulates only). Pass --send to broadcast.
// Key is read from env PRIVATE_KEY (put it in .env, which is gitignored). Never hardcode it.
import "dotenv/config";

import {
  type Address,
  createPublicClient,
  createWalletClient,
  formatEther,
  formatUnits,
  getAddress,
  type Hex,
  http,
  parseAbi,
  parseEther,
  zeroAddress,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";

const TOKENS: Address[] = [
  "0xb8f3d5143ffddb99688bb31e7c2c3894a1e17263", // FBA
  "0x9dC0a2E92cC1f08050D2c5F560A45229CcF47C98", // ShaggyDogg
  "0xCA49914DF14fD811eD2155f2454C4C04B2519e3a", // equilnynx
  "0xb28f30A08dDC6B8B9F3D36349cC47EfbF51AB365", // DoggyCakes Deployer
  "0x88315fb3A3dC6ce4c997caeCdc74637C72857d28", // AMUTT
  "0x317fC8aC8e5f912d020a7f708Aa3924F1007C71D", // LUMIORO
  // Add additional Base token contract addresses here.
];
const FACTORY: Address = "0x8909Dc15e40173Ff4699343b6eB8132c65e18eC6";
const ROUTER: Address = "0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24"; // Uniswap V2 Router02, Base
const WETH: Address = "0x4200000000000000000000000000000000000006";

const ETH_PER_POOL = parseEther("0.0005");
const SLIPPAGE_BPS = 100n; // 1%
const DEADLINE_SECS = 300n; // 5 min
const SEND = process.argv.includes("--send");

const erc20 = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
  "function decimals() view returns (uint8)",
]);
const factoryAbi = parseAbi(["function getPair(address,address) view returns (address)"]);
const pairAbi = parseAbi([
  "function getReserves() view returns (uint112,uint112,uint32)",
  "function token0() view returns (address)",
]);
const routerAbi = parseAbi([
  "function addLiquidityETH(address token,uint256 amountTokenDesired,uint256 amountTokenMin,uint256 amountETHMin,address to,uint256 deadline) payable returns (uint256,uint256,uint256)",
]);

function quoteDeposit(pair: Address, token0: Address, reserves: readonly [bigint, bigint, number]) {
  const wethFirst = token0.toLowerCase() === WETH.toLowerCase();
  const tokenReserve = wethFirst ? reserves[1] : reserves[0];
  const wethReserve = wethFirst ? reserves[0] : reserves[1];
  if (tokenReserve === 0n || wethReserve === 0n) throw new Error(`Empty reserves in ${pair}`);

  const tokenDesired = (ETH_PER_POOL * tokenReserve) / wethReserve;
  if (tokenDesired === 0n) throw new Error(`Deposit quote rounds to zero for ${pair}`);
  return { tokenReserve, wethReserve, tokenDesired };
}

async function main() {
  const pk = process.env.PRIVATE_KEY as Hex | undefined;
  if (!pk) throw new Error("PRIVATE_KEY not set in .env");
  const account = privateKeyToAccount(pk.startsWith("0x") ? pk : (`0x${pk}` as Hex));

  const rpc = process.env.BASE_RPC_URL || "https://mainnet.base.org";
  const pub = createPublicClient({ chain: base, transport: http(rpc) });

  const wallet = createWalletClient({ account, chain: base, transport: http(rpc) });
  const tokens = new Set(TOKENS.map((token) => getAddress(token)));
  let dryRunPlannedEth = 0n;
  console.log(`Wallet: ${account.address} | ${formatEther(ETH_PER_POOL)} ETH per pool`);

  async function addLiquidity(token: Address) {
    const pair = await pub.readContract({
      address: FACTORY, abi: factoryAbi, functionName: "getPair", args: [token, WETH],
    });
    if (pair === zeroAddress) {
      const reason = `No Uniswap V2 WETH pair for ${token}`;
      if (SEND) throw new Error(reason);
      console.log(`DRY RUN: skipping. ${reason}`);
      return;
    }
    console.log(`\nToken ${token} | WETH pair ${pair}`);

    const [decimals, token0, reserves, tokenBalance, ethBalance, allowance] = await Promise.all([
      pub.readContract({ address: token, abi: erc20, functionName: "decimals" }),
      pub.readContract({ address: pair, abi: pairAbi, functionName: "token0" }),
      pub.readContract({ address: pair, abi: pairAbi, functionName: "getReserves" }),
      pub.readContract({ address: token, abi: erc20, functionName: "balanceOf", args: [account.address] }),
      pub.getBalance({ address: account.address }),
      pub.readContract({ address: token, abi: erc20, functionName: "allowance", args: [account.address, ROUTER] }),
    ]);
    const { tokenReserve, wethReserve, tokenDesired } = quoteDeposit(pair, token0, reserves);
    const tokenMin = (tokenDesired * (10_000n - SLIPPAGE_BPS)) / 10_000n;
    const ethMin = (ETH_PER_POOL * (10_000n - SLIPPAGE_BPS)) / 10_000n;
    console.log(`Reserves: ${formatUnits(tokenReserve, decimals)} tokens / ${formatEther(wethReserve)} WETH`);
    console.log(`Deposit: ${formatUnits(tokenDesired, decimals)} tokens + ${formatEther(ETH_PER_POOL)} ETH`);
    console.log(`Mins (1%): ${formatUnits(tokenMin, decimals)} tokens, ${formatEther(ethMin)} ETH`);
    console.log(`Balances: ${formatUnits(tokenBalance, decimals)} tokens, ${formatEther(ethBalance)} ETH`);
    console.log(`Allowance: ${formatUnits(allowance, decimals)} tokens`);

    if (tokenBalance < tokenDesired) {
      console.log(`Skipping ${token}: insufficient token balance for the configured deposit.`);
      return;
    }
    if (ethBalance < dryRunPlannedEth + ETH_PER_POOL) {
      throw new Error(`Insufficient ETH for the deposit to ${pair}`);
    }
    if (!SEND) dryRunPlannedEth += ETH_PER_POOL;
    let depositTokens = tokenDesired;
    if (allowance < tokenDesired) {
      if (!SEND) {
        console.log("DRY RUN: approval needed before addLiquidityETH can be simulated.");
        return;
      }
      const hash = await wallet.writeContract({
        address: token, abi: erc20, functionName: "approve", args: [ROUTER, tokenDesired],
      });
      console.log(`approve tx: ${hash}`);
      const receipt = await pub.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error(`Approval reverted for ${token}: ${hash}`);

      const freshReserves = await pub.readContract({ address: pair, abi: pairAbi, functionName: "getReserves" });
      const refreshed = quoteDeposit(pair, token0, freshReserves);
      if (refreshed.tokenDesired < tokenMin) throw new Error(`Quote moved beyond 1% slippage for ${pair}`);
      // Keep the exact approval as the cap. The router can reduce ETH down to ethMin.
      if (refreshed.tokenDesired < depositTokens) depositTokens = refreshed.tokenDesired;
      console.log(`After approval, offering up to ${formatUnits(depositTokens, decimals)} tokens`);
    }

    const deadline = BigInt(Math.floor(Date.now() / 1000)) + DEADLINE_SECS;
    const { request } = await pub.simulateContract({
      account, address: ROUTER, abi: routerAbi, functionName: "addLiquidityETH",
      args: [token, depositTokens, tokenMin, ethMin, account.address, deadline], value: ETH_PER_POOL,
    });
    if (!SEND) {
      console.log("DRY RUN OK: addLiquidityETH simulation succeeded.");
      return;
    }
    const hash = await wallet.writeContract(request);
    console.log(`addLiquidityETH tx: ${hash}`);
    const receipt = await pub.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`Liquidity deposit reverted for ${pair}: ${hash}`);
    console.log(`Deposit confirmed for ${pair}`);
  }

  for (const token of tokens) {
    await addLiquidity(token);
  }
}

main().catch((e) => {
  console.error(e.shortMessage || e.message);
  if (e.details) console.error("details:", e.details);
  if (e.cause?.message) console.error("cause:", e.cause.message);
  process.exit(1);
});
