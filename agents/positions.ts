// Staking and liquidity positions for get_positions. Discovery reuses the Portfolio page's
// readers (src/lib/staked-positions.ts); this adds the amounts the page shows per panel.
import { formatUnits, getAddress, parseAbi } from 'viem';

import { getTokensForChain } from '../src/config/tokens.js';
import { getAmountsForLiquidity, getSqrtPriceAtTick } from '../src/lib/amm/v4-math.js';
import { MRWD, MRWD_PRO_STAKING, proStakingAbi } from '../src/lib/mrwd-pro.js';
import { MRWD_V3_STAKER, selectPeriods } from '../src/lib/mrwd-staker.js';
import { discoverV3Positions, knownStakingSources } from '../src/lib/staked-positions.js';

import type { Address, PublicClient } from 'viem';
import type { StakerIncentiveKey } from '../src/lib/mrwd-staker.js';
import type { PositionReader, StakingSource } from '../src/lib/staked-positions.js';

// Same contracts as src/components/MrwdLpStakerPanel.tsx.
const SCHEDULER: Address = '0xCAbf284806b800d9A771B55857B9fCF735ea7109';
const schedulerAbi = parseAbi([
  'function periodCount() view returns (uint256)',
  'function period(uint256 i) view returns ((uint128 amount, uint64 startTime, uint64 endTime) p, uint8 status)',
  'function incentiveKey(uint256 i) view returns ((address rewardToken, address pool, uint256 startTime, uint256 endTime, address refundee))',
  'function incentiveId(uint256 i) view returns (bytes32)',
]);
const stakerAbi = parseAbi([
  'function getRewardInfo((address rewardToken, address pool, uint256 startTime, uint256 endTime, address refundee) key, uint256 tokenId) view returns (uint256 reward, uint160 secondsInsideX128)',
  'function stakes(uint256 tokenId, bytes32 incentiveId) view returns (uint160 secondsPerLiquidityInsideInitialX128, uint128 liquidity)',
  'function rewards(address rewardToken, address owner) view returns (uint256)',
]);
const stakeAbi = parseAbi([
  'function stakedBalance(address) view returns (uint256)',
  'function stakedOf(address) view returns (uint256)',
  'function sharesOf(address) view returns (uint256)',
  'function token() view returns (address)',
  'function underlyingAsset() view returns (address)',
]);
const erc20Meta = parseAbi(['function symbol() view returns (string)', 'function decimals() view returns (uint8)']);
const poolAbi = parseAbi(['function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16, uint16, uint16, uint8, bool)']);
const BALANCE_READ = { staking: 'stakedBalance', 'pro-staking': 'stakedOf', vault: 'sharesOf' } as const;
const LABEL = { staking: 'Staking', 'pro-staking': 'Pro staking (MRWD)', vault: 'Yield vault' } as const;

type Multicall = Array<{ status: 'success' | 'failure'; result?: unknown }>;
const ok = <T>(r: Multicall[number] | undefined): T | undefined => (r?.status === 'success' ? (r.result as T) : undefined);

export async function discoverPositions(client: PublicClient, wallet: string) {
  const owner = getAddress(wallet);
  const call = (contracts: readonly unknown[]) => (contracts.length ? client.multicall({ contracts, allowFailure: true } as never) as Promise<Multicall> : Promise.resolve([] as Multicall));
  const registry = new Map(getTokensForChain(8453).map(t => [t.address.toLowerCase(), t]));
  const describe = async (addresses: Address[]) => {
    const unknown = [...new Set(addresses.map(a => a.toLowerCase()))].filter(a => !registry.has(a)) as Address[];
    const meta = await call(unknown.flatMap(address => [{ address, abi: erc20Meta, functionName: 'symbol' }, { address, abi: erc20Meta, functionName: 'decimals' }]));
    const found = new Map<string, { symbol: string; decimals: number }>();
    unknown.forEach((a, i) => { const symbol = ok<string>(meta[i * 2]), decimals = ok<number>(meta[i * 2 + 1]); if (symbol !== undefined && decimals !== undefined) found.set(a, { symbol, decimals: Number(decimals) }); });
    return (address: Address) => { const t = registry.get(address.toLowerCase()) ?? found.get(address.toLowerCase()); return { address: getAddress(address), symbol: t?.symbol ?? `${address.slice(0, 6)}…${address.slice(-4)}`, decimals: t?.decimals ?? 18 }; };
  };
  let incomplete = false;

  // 1. Single-token staking and vaults this DEX offers.
  const sources: StakingSource[] = knownStakingSources([]);
  const balances = await call(sources.map(s => ({ address: s.address, abi: stakeAbi, functionName: BALANCE_READ[s.kind], args: [owner] })));
  incomplete ||= balances.some(b => b.status === 'failure');
  const active = sources.flatMap((s, i) => { const amount = ok<bigint>(balances[i]); return amount && amount > 0n ? [{ source: s, amount }] : []; });
  const assets = await call(active.map(({ source }) => ({ address: source.address, abi: stakeAbi, functionName: source.kind === 'vault' ? 'underlyingAsset' : 'token' })));
  const stakeTokens = active.map(({ source }, i) => ok<Address>(assets[i]) ?? (source.kind === 'pro-staking' ? MRWD : undefined));
  const tokenOf = await describe(stakeTokens.filter((t): t is Address => !!t));
  const staking = active.map(({ source, amount }, i) => {
    const token = stakeTokens[i] ? tokenOf(stakeTokens[i]) : null;
    const shares = source.kind === 'vault';
    return { contract: source.address, kind: LABEL[source.kind], token, amount, formatted: token && !shares ? formatUnits(amount, token.decimals) : null, unit: shares ? 'vault shares' : 'tokens' };
  });

  // 2. Pro staking locks: each deposit unlocks on its own date.
  const [deposits, matured] = await call([
    { address: MRWD_PRO_STAKING, abi: proStakingAbi, functionName: 'depositsOf', args: [owner] },
    { address: MRWD_PRO_STAKING, abi: proStakingAbi, functionName: 'maturedOf', args: [owner] },
  ]);
  const proDeposits = ok<ReadonlyArray<{ amount: bigint; unlockAt: bigint }>>(deposits) ?? [];
  incomplete ||= deposits?.status !== 'success';
  const proStaking = proDeposits.length ? {
    deposits: proDeposits.map(d => ({ amount: d.amount, formatted: formatUnits(d.amount, 18), unlockAt: new Date(Number(d.unlockAt) * 1000).toISOString() })),
    withdrawableNow: formatUnits(ok<bigint>(matured) ?? 0n, 18),
  } : null;

  // 3. Uniswap V3 positions held in the wallet, staked in the MRWD staker, or locked.
  const v3 = await discoverV3Positions(client as unknown as PositionReader, owner);
  incomplete ||= v3.incomplete;
  const slots = await call(v3.positions.map(p => ({ address: p.pool, abi: poolAbi, functionName: 'slot0' })));
  const staked = v3.positions.filter(p => p.custody === 'staker');
  const rewards = staked.length ? await stakerRewards(client, owner, staked.map(p => BigInt(p.tokenId))) : { pending: new Map<string, bigint>(), banked: 0n, failed: false };
  incomplete ||= rewards.failed;
  const liquidity = v3.positions.map((p, i) => {
    const slot = ok<readonly [bigint, number]>(slots[i]);
    const amounts = slot ? getAmountsForLiquidity(slot[0], getSqrtPriceAtTick(p.tickLower), getSqrtPriceAtTick(p.tickUpper), BigInt(p.liquidity)) : null;
    const reward = rewards.pending.get(p.tokenId);
    return {
      tokenId: p.tokenId, custody: p.custody, pool: p.pool, feeTier: `${p.fee / 10000}%`,
      token0: { address: p.token0, symbol: p.token0Symbol, amount: amounts ? formatUnits(amounts.amount0, p.token0Decimals) : null },
      token1: { address: p.token1, symbol: p.token1Symbol, amount: amounts ? formatUnits(amounts.amount1, p.token1Decimals) : null },
      inRange: slot ? p.tickLower <= slot[1] && slot[1] < p.tickUpper : null,
      ...(reward === undefined ? {} : { pendingRewardMrwd: formatUnits(reward, 18) }),
    };
  });

  return {
    chainId: 8453, wallet: owner, observedAt: new Date().toISOString(), source: 'Lumsian RPC',
    coverage: 'DEX staking contracts, MRWD Pro staking, yield vaults and Uniswap V3 positions in the wallet, the MRWD staker or the LP timelock. Excludes staking contracts of individual launchpad tokens, other DEXes\' LP tokens and uncollected trading fees. Token amounts in LP positions are at the current pool price.',
    staking, proStaking, liquidity,
    lpRewards: staked.length || rewards.banked > 0n ? { claimableMrwd: formatUnits(rewards.banked, 18), pendingMrwd: formatUnits([...rewards.pending.values()].reduce((a, b) => a + b, 0n), 18) } : null,
    complete: !incomplete,
  };
}

/** Pending MRWD per staked position (current quarter, or the ended one it is parked in) plus credited rewards. */
async function stakerRewards(client: PublicClient, owner: Address, tokenIds: bigint[]) {
  const pending = new Map<string, bigint>();
  try {
    const count = Number(await client.readContract({ address: SCHEDULER, abi: schedulerAbi, functionName: 'periodCount' }));
    const periods = await Promise.all(Array.from({ length: count }, async (_, index) => {
      const [p, status] = await client.readContract({ address: SCHEDULER, abi: schedulerAbi, functionName: 'period', args: [BigInt(index)] });
      return { index, startTime: p.startTime, endTime: p.endTime, status };
    }));
    const { current, previous } = selectPeriods(periods, BigInt(Math.floor(Date.now() / 1000)));
    const incentives = await Promise.all([current, previous].flatMap(period => period ? [period.index] : []).map(async index => ({
      key: await client.readContract({ address: SCHEDULER, abi: schedulerAbi, functionName: 'incentiveKey', args: [BigInt(index)] }) as StakerIncentiveKey,
      id: await client.readContract({ address: SCHEDULER, abi: schedulerAbi, functionName: 'incentiveId', args: [BigInt(index)] }),
    })));
    for (const tokenId of tokenIds) {
      for (const incentive of incentives) {
        const [, stakedLiquidity] = await client.readContract({ address: MRWD_V3_STAKER, abi: stakerAbi, functionName: 'stakes', args: [tokenId, incentive.id] });
        if (stakedLiquidity === 0n) continue;
        const [reward] = await client.readContract({ address: MRWD_V3_STAKER, abi: stakerAbi, functionName: 'getRewardInfo', args: [incentive.key, tokenId] });
        pending.set(tokenId.toString(), reward);
        break;
      }
    }
    const banked = await client.readContract({ address: MRWD_V3_STAKER, abi: stakerAbi, functionName: 'rewards', args: [MRWD, owner] });
    return { pending, banked, failed: false };
  } catch {
    return { pending, banked: 0n, failed: true };
  }
}
