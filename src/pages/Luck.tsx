// src/pages/Luck.tsx
// LuckMutt (LUCK) LP rewards: what the program pays, when staking opens, why early stakers get a
// bigger share, and the staking panel itself. Every figure is read live from Base.
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { useQuery } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowRight,
  Calculator,
  CalendarClock,
  Clover,
  Coins,
  Droplets,
  ExternalLink,
  Flame,
  Gift,
  Layers3,
  Lock,
  ShieldCheck,
  Sparkles,
  Timer,
  TriangleAlert,
  Users,
} from "lucide-react";
import { formatEther, parseAbi } from "viem";
import { usePublicClient } from "wagmi";

import { MrwdLpStakerPanel } from "@/components/MrwdLpStakerPanel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { LUCK_PROGRAM } from "@/lib/lp-reward-programs";
import {
  campaignFocus,
  type CampaignPeriod,
  countdownParts,
  estimateDailyReward,
  ethPerBillionLuck,
  fmtDay,
  fmtUtc,
  formatLuck,
  rewardPerDay,
} from "@/lib/luck-campaign";
import { MRWD_V3_STAKER } from "@/lib/mrwd-staker";
import { cn } from "@/lib/utils";

const WETH = "0x4200000000000000000000000000000000000006" as const;
const NPM = "0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1" as const;
/** The launch position, locked in the LuckMutt LP timelock until 2029-07-01; it cannot be staked. */
const LOCKED_LP_ID = 6_995_620n;

/** `luckMutt`: a LuckMutt contract, verified on Sourcify; the others are Uniswap's own. */
const CONTRACTS = [
  { label: "LUCK token", address: LUCK_PROGRAM.token, luckMutt: true },
  { label: "LUCK/WETH pool (0.30%)", address: LUCK_PROGRAM.pool, luckMutt: false },
  { label: "Incentive scheduler (600B)", address: LUCK_PROGRAM.scheduler, luckMutt: true },
  { label: "Uniswap V3 Staker", address: MRWD_V3_STAKER, luckMutt: false },
  { label: "LP timelock", address: "0x26C7fE401ba48a818dbbFe62af4381bB7d9Adcd4", luckMutt: true },
  {
    label: "Treasury vesting (150B)",
    address: "0x4E877850CE19d52F45F04FEDdBFCCB82D9D852d7",
    luckMutt: true,
  },
  {
    label: "Team vesting (50B)",
    address: "0x951F04C52B0369b5954bC9b227B90e04464fE533",
    luckMutt: true,
  },
  { label: "Pro staking", address: "0x3c6473162a92fba0f63B6715d6325B7161d129f9", luckMutt: true },
] as const;

const ALLOCATION = [
  {
    label: "LP rewards",
    pct: 60,
    luck: "600B",
    note: "16 quarters over 4 years, paid only to staked LUCK/WETH liquidity",
    color: "bg-emerald-500",
  },
  {
    label: "Launch allocation",
    pct: 20,
    luck: "200B",
    note: "0.2B paired in the locked launch position; 199.8B in the deployer wallet",
    color: "bg-amber-400",
  },
  {
    label: "Treasury",
    pct: 15,
    luck: "150B",
    note: "Nothing until 2027-12-20, then linear to 2030-12-19",
    color: "bg-sky-500",
  },
  {
    label: "Team",
    pct: 5,
    luck: "50B",
    note: "Nothing until 2027-12-20, then linear to 2030-12-19",
    color: "bg-violet-500",
  },
] as const;

const schedulerAbi = parseAbi([
  "function periodCount() view returns (uint256)",
  "function period(uint256 i) view returns ((uint128 amount, uint64 startTime, uint64 endTime) p, uint8 status)",
  "function incentiveId(uint256 i) view returns (bytes32)",
]);
const poolAbi = parseAbi([
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
  "function liquidity() view returns (uint128)",
]);
const erc20Abi = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const npmAbi = parseAbi([
  "function positions(uint256 tokenId) view returns (uint96 nonce, address operator, address token0, address token1, uint24 fee, int24 tickLower, int24 tickUpper, uint128 liquidity, uint256 feeGrowthInside0LastX128, uint256 feeGrowthInside1LastX128, uint128 tokensOwed0, uint128 tokensOwed1)",
]);
const stakerAbi = parseAbi([
  "function incentives(bytes32 incentiveId) view returns (uint256 totalRewardUnclaimed, uint160 totalSecondsClaimedX128, uint96 numberOfStakes)",
]);

const basescan = (address: string) => `https://basescan.org/address/${address}`;
const sourcify = (address: string) => `https://repo.sourcify.dev/8453/${address}`;

function useLuckCampaign() {
  const client = usePublicClient({ chainId: 8453 });
  return useQuery({
    queryKey: ["luck-campaign"],
    enabled: !!client,
    refetchInterval: 30_000,
    queryFn: async () => {
      const c = client!;
      const S = LUCK_PROGRAM.scheduler;
      const [block, count, slot0, poolLiquidity, poolWeth, poolLuck, locked] = await Promise.all([
        c.getBlock(),
        c.readContract({ address: S, abi: schedulerAbi, functionName: "periodCount" }),
        c.readContract({ address: LUCK_PROGRAM.pool, abi: poolAbi, functionName: "slot0" }),
        c.readContract({ address: LUCK_PROGRAM.pool, abi: poolAbi, functionName: "liquidity" }),
        c.readContract({
          address: WETH,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [LUCK_PROGRAM.pool],
        }),
        c.readContract({
          address: LUCK_PROGRAM.token,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [LUCK_PROGRAM.pool],
        }),
        c.readContract({
          address: NPM,
          abi: npmAbi,
          functionName: "positions",
          args: [LOCKED_LP_ID],
        }),
      ]);
      const periods: CampaignPeriod[] = await Promise.all(
        Array.from({ length: Number(count) }, async (_, index) => {
          const [p, status] = await c.readContract({
            address: S,
            abi: schedulerAbi,
            functionName: "period",
            args: [BigInt(index)],
          });
          return { index, amount: p.amount, startTime: p.startTime, endTime: p.endTime, status };
        })
      );
      const focus = campaignFocus(periods, block.timestamp);
      let stakes = 0n;
      let unclaimed = 0n;
      if (focus && focus.period.status !== 0) {
        const id = await c.readContract({
          address: S,
          abi: schedulerAbi,
          functionName: "incentiveId",
          args: [BigInt(focus.period.index)],
        });
        const inc = await c.readContract({
          address: MRWD_V3_STAKER,
          abi: stakerAbi,
          functionName: "incentives",
          args: [id],
        });
        unclaimed = inc[0];
        stakes = BigInt(inc[2]);
      }
      const tick = slot0[1];
      const lockedInRange = tick >= locked[5] && tick < locked[6];
      // In-range liquidity that could be staked: everything active except the locked launch position.
      const stakable = poolLiquidity - (lockedInRange ? locked[7] : 0n);
      return {
        now: block.timestamp,
        periods,
        focus,
        sqrtPriceX96: slot0[0],
        tick,
        poolWeth,
        poolLuck,
        stakableLiquidity: stakable > 0n ? stakable : 0n,
        stakes,
        unclaimed,
      };
    },
  });
}

/** Seconds left to `target`, ticking every second on the local clock. */
function useSecondsUntil(target: bigint | undefined) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(id);
  }, []);
  return target === undefined ? 0 : Number(target) - now / 1000;
}

function CountdownTile({ value, label }: { value: number; label: string }) {
  return (
    <div className="flex min-w-[4.5rem] flex-col items-center rounded-2xl border border-white/30 bg-white/15 p-3 shadow-inner backdrop-blur-sm sm:min-w-[5.5rem]">
      <span className="font-mono text-3xl font-black tabular-nums text-white sm:text-5xl">
        {String(value).padStart(2, "0")}
      </span>
      <span className="mt-1 text-[10px] font-bold uppercase tracking-[0.2em] text-emerald-50/90">
        {label}
      </span>
    </div>
  );
}

function Stat({
  icon: Icon,
  label,
  value,
  sub,
  tone,
}: {
  icon: typeof Coins;
  label: string;
  value: string;
  sub: string;
  tone: string;
}) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md dark:border-slate-800 dark:bg-slate-900">
      <div className={cn("mb-3 flex size-9 items-center justify-center rounded-xl", tone)}>
        <Icon className="size-5" />
      </div>
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-1 font-mono text-xl font-black text-slate-900 dark:text-white">{value}</p>
      <p className="mt-0.5 text-xs text-slate-500">{sub}</p>
    </div>
  );
}

function ShareEstimator({
  sqrtPriceX96,
  competing,
  perDay,
  ethPerB,
}: {
  sqrtPriceX96: bigint;
  competing: bigint;
  perDay: bigint;
  ethPerB: number;
}) {
  const [eth, setEth] = useState("0.01");
  const wei = useMemo(() => {
    const n = Number(eth.replace(",", "."));
    return Number.isFinite(n) && n > 0 ? BigInt(Math.round(n * 1e9)) * 10n ** 9n : 0n;
  }, [eth]);
  const alone = estimateDailyReward(wei, sqrtPriceX96, 0n, perDay);
  const crowded = estimateDailyReward(wei, sqrtPriceX96, competing, perDay);
  const ethValue = (luckWei: bigint) => (Number(formatEther(luckWei)) / 1e9) * ethPerB;
  return (
    <Card className="overflow-hidden border-emerald-200 shadow-sm dark:border-emerald-900">
      <CardContent className="grid gap-6 p-6 lg:grid-cols-[1fr_1.3fr]">
        <div>
          <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400">
            <Calculator className="size-5" />
            <h2 className="text-lg font-black text-slate-900 dark:text-white">
              Estimate your daily LUCK
            </h2>
          </div>
          <p className="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-300">
            For a full-range position bought with this much ETH: half is paired as WETH, half
            swapped for LUCK. Each second&apos;s reward is split by in-range staked liquidity, so
            your share is your liquidity over everyone&apos;s.
          </p>
          <label className="mt-4 block text-xs font-semibold text-slate-600" htmlFor="luck-eth">
            ETH you add
          </label>
          <div className="mt-1 flex items-center gap-2">
            <Input
              id="luck-eth"
              value={eth}
              onChange={(e) => setEth(e.currentTarget.value)}
              inputMode="decimal"
              className="h-10 w-40 font-mono"
            />
            <span className="text-sm font-semibold text-slate-500">ETH</span>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {["0.005", "0.01", "0.05", "0.1"].map((v) => (
              <Button
                key={v}
                type="button"
                size="sm"
                variant={eth === v ? "default" : "outline"}
                onClick={() => setEth(v)}
              >
                {v}
              </Button>
            ))}
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 p-5 text-white shadow">
            <p className="text-xs font-bold uppercase tracking-wider text-emerald-50">
              If you stake alone
            </p>
            <p className="mt-2 font-mono text-3xl font-black">
              {formatLuck(alone.dailyWei)} <span className="text-base">LUCK/day</span>
            </p>
            <p className="mt-1 text-xs text-emerald-50/90">
              ≈ {ethValue(alone.dailyWei).toFixed(4)} ETH a day at today&apos;s price · 100% share
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-5 dark:border-slate-700 dark:bg-slate-800">
            <p className="text-xs font-bold uppercase tracking-wider text-slate-500">
              If all other in-range liquidity stakes too
            </p>
            <p className="mt-2 font-mono text-3xl font-black text-slate-900 dark:text-white">
              {formatLuck(crowded.dailyWei)} <span className="text-base">LUCK/day</span>
            </p>
            <p className="mt-1 text-xs text-slate-500">
              ≈ {ethValue(crowded.dailyWei).toFixed(4)} ETH a day ·{" "}
              {(Number(crowded.shareBps) / 100).toFixed(2)}% share
            </p>
          </div>
          <p className="text-[11px] leading-5 text-slate-500 sm:col-span-2">
            An estimate, not a promise. It ignores the swap&apos;s price impact and assumes the pool
            price stays in your range; new stakers shrink your share, and LUCK&apos;s price moves.
            Concentrated positions earn more per ETH while in range and nothing when out of it. The
            locked launch position cannot be staked, so it is left out of the competing liquidity.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

export default function Luck() {
  const q = useLuckCampaign();
  const data = q.data;
  const focus = data?.focus;
  const target = focus
    ? focus.phase === "running"
      ? focus.period.endTime
      : focus.period.startTime
    : undefined;
  const left = countdownParts(useSecondsUntil(target));
  const perDay = focus ? rewardPerDay(focus.period) : 0n;
  const ethPerB = data ? ethPerBillionLuck(data.sqrtPriceX96) : 0;
  const quarterName = focus ? `Quarter ${focus.period.index + 1}` : "Quarter 1";
  const maxAmount = data?.periods.reduce((m, p) => (p.amount > m ? p.amount : m), 0n) ?? 1n;
  const scrollToStake = () =>
    document.getElementById("luck-staking")?.scrollIntoView({ behavior: "smooth" });

  return (
    <div className="min-h-[calc(100vh-80px)] space-y-8 p-4 duration-500 animate-in fade-in md:p-8">
      {/* Hero */}
      <section className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-emerald-600 via-teal-600 to-emerald-800 p-6 text-white shadow-xl sm:p-10">
        <Clover className="pointer-events-none absolute -right-10 -top-10 size-64 rotate-12 text-white/10" />
        <Clover className="pointer-events-none absolute -bottom-12 left-1/3 size-40 -rotate-12 text-amber-300/15" />
        <div className="relative grid gap-8 lg:grid-cols-[1.2fr_1fr] lg:items-center">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge className="border-white/30 bg-white/15 text-white hover:bg-white/20">
                <Clover className="mr-1 size-3.5" /> LuckMutt · LUCK
              </Badge>
              <Badge className="border-amber-200/40 bg-amber-300/90 text-amber-950 hover:bg-amber-300">
                Live on Base
              </Badge>
            </div>
            <h1 className="mt-4 text-4xl font-black leading-tight tracking-tight sm:text-5xl">
              Feeling lucky?
              <span className="block bg-gradient-to-r from-amber-200 via-yellow-100 to-white bg-clip-text text-transparent">
                LP rewards {focus?.phase === "running" ? "are live" : "start soon"}.
              </span>
            </h1>
            <p className="mt-4 max-w-xl text-base leading-7 text-emerald-50">
              {data
                ? `${formatLuck(focus?.period.amount ?? 0n)} LUCK goes to LUCK/WETH liquidity providers in ${quarterName}, about ${formatLuck(perDay, 1)} every day. A fixed pot split among whoever is staked, so the earliest stakers take the biggest slices.`
                : "Reading the reward schedule from Base…"}
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <Button
                size="lg"
                className="bg-white font-bold text-emerald-800 shadow-lg hover:bg-emerald-50"
                onClick={scrollToStake}
              >
                Stake LP for LUCK <ArrowDown className="ml-1.5 size-4" />
              </Button>
              <Link to="/swap?input=ETH&output=LUCK">
                <Button
                  size="lg"
                  variant="outline"
                  className="border-white/50 bg-white/10 font-bold text-white hover:bg-white/20 hover:text-white"
                >
                  Buy LUCK <ArrowRight className="ml-1.5 size-4" />
                </Button>
              </Link>
              <Link to="/liquidity">
                <Button
                  size="lg"
                  variant="outline"
                  className="border-white/50 bg-white/10 font-bold text-white hover:bg-white/20 hover:text-white"
                >
                  Add liquidity
                </Button>
              </Link>
            </div>
          </div>

          <div className="rounded-3xl border border-white/20 bg-black/10 p-5 backdrop-blur-sm">
            <div className="flex items-center gap-2 text-sm font-bold text-emerald-50">
              <Timer className="size-4" />
              {focus?.phase === "running"
                ? `${quarterName} ends in`
                : focus?.phase === "over"
                  ? "The reward program has ended"
                  : `Staking opens in`}
            </div>
            <div className="mt-4 flex justify-between gap-2">
              <CountdownTile value={left.days} label="days" />
              <CountdownTile value={left.hours} label="hours" />
              <CountdownTile value={left.minutes} label="min" />
              <CountdownTile value={left.seconds} label="sec" />
            </div>
            <p className="mt-4 text-center font-mono text-xs text-emerald-50/90">
              {target !== undefined ? fmtUtc(target) : "…"}
            </p>
          </div>
        </div>
      </section>

      {q.isError && (
        <p
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700"
        >
          Could not read LuckMutt data from Base: {(q.error as Error).message}
        </p>
      )}

      {/* Live stats */}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat
          icon={Gift}
          label={`${quarterName} rewards`}
          value={data ? `${formatLuck(focus?.period.amount ?? 0n)}` : "…"}
          sub="LUCK, fixed on chain"
          tone="bg-emerald-100 text-emerald-700"
        />
        <Stat
          icon={Coins}
          label="Paid per day"
          value={data ? formatLuck(perDay, 1) : "…"}
          sub="LUCK, split by staked liquidity"
          tone="bg-amber-100 text-amber-700"
        />
        <Stat
          icon={Users}
          label="Positions staked"
          value={data ? data.stakes.toString() : "…"}
          sub={focus?.phase === "running" ? "in the running quarter" : "staking not open yet"}
          tone="bg-sky-100 text-sky-700"
        />
        <Stat
          icon={Droplets}
          label="Pool depth"
          value={data ? `${Number(formatEther(data.poolWeth)).toFixed(4)} WETH` : "…"}
          sub={data ? `+ ${formatLuck(data.poolLuck)} LUCK` : ""}
          tone="bg-teal-100 text-teal-700"
        />
        <Stat
          icon={Sparkles}
          label="Price"
          value={data ? `${ethPerB.toFixed(4)} ETH` : "…"}
          sub="per 1B LUCK, from the pool"
          tone="bg-violet-100 text-violet-700"
        />
      </section>

      {/* Why early */}
      <section>
        <h2 className="text-2xl font-black text-slate-900 dark:text-white">Why early matters</h2>
        <div className="mt-4 grid gap-4 md:grid-cols-3">
          {[
            {
              icon: Gift,
              title: "A fixed pot",
              body: `Each quarter's LUCK is set in the scheduler contract and cannot be changed by anyone. ${quarterName} pays ${data ? formatLuck(focus?.period.amount ?? 0n) : "…"} LUCK, no matter how many people stake.`,
              tone: "from-emerald-50 to-white border-emerald-200 text-emerald-700",
            },
            {
              icon: Users,
              title: "Split by the second",
              body: "Uniswap's staker pays each second's reward to staked positions in range, in proportion to their liquidity. Fewer stakers means each one earns more.",
              tone: "from-amber-50 to-white border-amber-200 text-amber-700",
            },
            {
              icon: Flame,
              title: "Unearned LUCK burns",
              body: "Rewards no one earned are refunded to 0x…dEaD when a quarter is finalized, and a quarter whose start window was missed burns the same way. Nothing returns to the team.",
              tone: "from-rose-50 to-white border-rose-200 text-rose-700",
            },
          ].map(({ icon: Icon, title, body, tone }) => (
            <div
              key={title}
              className={cn(
                "rounded-2xl border bg-gradient-to-b p-5 shadow-sm dark:from-slate-900 dark:to-slate-900",
                tone
              )}
            >
              <Icon className="size-6" />
              <h3 className="mt-3 font-black text-slate-900 dark:text-white">{title}</h3>
              <p className="mt-1.5 text-sm leading-6 text-slate-600 dark:text-slate-300">{body}</p>
            </div>
          ))}
        </div>
      </section>

      {data && focus && (
        <ShareEstimator
          sqrtPriceX96={data.sqrtPriceX96}
          competing={data.stakableLiquidity}
          perDay={perDay}
          ethPerB={ethPerB}
        />
      )}

      {/* How to */}
      <section>
        <h2 className="text-2xl font-black text-slate-900 dark:text-white">How to earn</h2>
        <ol className="mt-4 grid gap-4 md:grid-cols-4">
          {[
            ["Get ETH on Base", "Any wallet on Base Mainnet. Keep a little ETH for gas."],
            [
              "Add & stake in one flow",
              "The panel below swaps part of your ETH for LUCK, adds both as a full-range position and stakes it. Up to 4 confirmations.",
            ],
            [
              "Earn every second",
              "While the pool price is in your range, your position earns its share of the day's LUCK, plus 0.30% swap fees.",
            ],
            [
              "Claim or move on",
              "Claim any time; the position is re-staked in the same transaction. When a quarter ends, one click moves your position into the next.",
            ],
          ].map(([title, body], i) => (
            <li
              key={title}
              className="relative rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900"
            >
              <span className="flex size-8 items-center justify-center rounded-full bg-gradient-to-br from-emerald-500 to-teal-600 text-sm font-black text-white">
                {i + 1}
              </span>
              <h3 className="mt-3 font-black text-slate-900 dark:text-white">{title}</h3>
              <p className="mt-1.5 text-sm leading-6 text-slate-600 dark:text-slate-300">{body}</p>
            </li>
          ))}
        </ol>
      </section>

      {/* Schedule */}
      {data && data.periods.length > 0 && (
        <Card className="border-slate-200 shadow-sm dark:border-slate-800">
          <CardContent className="p-6">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div className="flex items-center gap-2">
                <CalendarClock className="size-5 text-emerald-600" />
                <h2 className="text-lg font-black text-slate-900 dark:text-white">
                  The 4-year schedule: 600B LUCK in 16 quarters
                </h2>
              </div>
              <p className="text-xs text-slate-500">
                Each quarter is 91.25 days and pays a little less than the one before.
              </p>
            </div>
            <div
              className="mt-6 flex h-48 items-end gap-1.5"
              role="img"
              aria-label="Rewards per quarter"
            >
              {data.periods.map((p) => {
                const isFocus = focus?.period.index === p.index;
                const done = p.endTime <= data.now;
                return (
                  <div key={p.index} className="group flex h-full flex-1 flex-col justify-end">
                    <div
                      className={cn(
                        "relative w-full rounded-t-md transition-all group-hover:opacity-90",
                        isFocus
                          ? "bg-gradient-to-t from-amber-500 to-yellow-300 shadow-[0_0_20px_rgba(251,191,36,0.5)]"
                          : done
                            ? "bg-slate-300 dark:bg-slate-700"
                            : "bg-gradient-to-t from-emerald-600 to-teal-400"
                      )}
                      style={{
                        height: `${Math.max(6, Number((p.amount * 1000n) / maxAmount) / 10)}%`,
                      }}
                      title={`Quarter ${p.index + 1}: ${formatLuck(p.amount)} LUCK from ${fmtDay(p.startTime)}`}
                    />
                  </div>
                );
              })}
            </div>
            <div className="mt-1.5 flex gap-1.5">
              {data.periods.map((p) => (
                <span
                  key={p.index}
                  className="flex-1 text-center font-mono text-[10px] text-slate-500"
                >
                  Q{p.index + 1}
                </span>
              ))}
            </div>
            <div className="mt-5 overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  <tr>
                    <th className="px-3 py-2 font-semibold">Quarter</th>
                    <th className="px-3 py-2 font-semibold">Starts (UTC)</th>
                    <th className="px-3 py-2 font-semibold">Ends (UTC)</th>
                    <th className="px-3 py-2 text-right font-semibold">LUCK</th>
                    <th className="px-3 py-2 text-right font-semibold">Per day</th>
                    <th className="px-3 py-2 font-semibold">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.periods.map((p) => {
                    const isFocus = focus?.period.index === p.index;
                    const status =
                      p.status === 3
                        ? "Missed (burned)"
                        : p.status === 2
                          ? "Finished"
                          : p.status === 1
                            ? p.startTime > data.now
                              ? "Funded, starts soon"
                              : p.endTime > data.now
                                ? "Running"
                                : "Ended"
                            : "Scheduled";
                    return (
                      <tr
                        key={p.index}
                        className={cn(
                          isFocus && "bg-amber-50/70 font-semibold dark:bg-amber-950/30"
                        )}
                      >
                        <td className="px-3 py-2">Q{p.index + 1}</td>
                        <td className="whitespace-nowrap px-3 py-2 font-mono">
                          {fmtDay(p.startTime)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 font-mono">
                          {fmtDay(p.endTime)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono">{formatLuck(p.amount)}</td>
                        <td className="px-3 py-2 text-right font-mono">
                          {formatLuck(rewardPerDay(p), 1)}
                        </td>
                        <td className="px-3 py-2">
                          <Badge
                            variant="outline"
                            className={cn(
                              p.status === 1 && "border-emerald-300 text-emerald-700",
                              p.status === 3 && "border-rose-300 text-rose-700"
                            )}
                          >
                            {status}
                          </Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Tokenomics + safety */}
      <section className="grid gap-6 lg:grid-cols-2">
        <Card className="border-slate-200 shadow-sm dark:border-slate-800">
          <CardContent className="p-6">
            <div className="flex items-center gap-2">
              <Layers3 className="size-5 text-emerald-600" />
              <h2 className="text-lg font-black text-slate-900 dark:text-white">
                1 trillion LUCK, minted once
              </h2>
            </div>
            <div className="mt-5 flex h-4 overflow-hidden rounded-full">
              {ALLOCATION.map((a) => (
                <div
                  key={a.label}
                  className={a.color}
                  style={{ width: `${a.pct}%` }}
                  title={a.label}
                />
              ))}
            </div>
            <ul className="mt-5 space-y-3">
              {ALLOCATION.map((a) => (
                <li key={a.label} className="flex gap-3">
                  <span className={cn("mt-1 size-3 shrink-0 rounded-full", a.color)} />
                  <div className="text-sm">
                    <p className="font-bold text-slate-900 dark:text-white">
                      {a.label} · {a.pct}% · {a.luck}
                    </p>
                    <p className="text-slate-500">{a.note}</p>
                  </div>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>

        <Card className="border-slate-200 shadow-sm dark:border-slate-800">
          <CardContent className="p-6">
            <div className="flex items-center gap-2">
              <ShieldCheck className="size-5 text-emerald-600" />
              <h2 className="text-lg font-black text-slate-900 dark:text-white">
                Built to be trusted
              </h2>
            </div>
            <ul className="mt-5 space-y-4 text-sm">
              {[
                [
                  Lock,
                  "Launch liquidity locked",
                  "The launch position (#6995620) sits in a timelock until 2029-07-01. It cannot be withdrawn before then.",
                ],
                [
                  ShieldCheck,
                  "No owner, no mint, no tax",
                  "The token has no administrator, pause, blacklist, transfer tax or way to mint more.",
                ],
                [
                  CalendarClock,
                  "Team and treasury vest",
                  "200B LUCK in vesting wallets releases nothing for a year, then streams over three.",
                ],
                [
                  Sparkles,
                  "Verified source",
                  "Every LuckMutt contract is an exact match on Sourcify, readable on Basescan.",
                ],
              ].map(([Icon, title, body]) => {
                const I = Icon as typeof Lock;
                return (
                  <li key={title as string} className="flex gap-3">
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-emerald-100 text-emerald-700">
                      <I className="size-4" />
                    </span>
                    <div>
                      <p className="font-bold text-slate-900 dark:text-white">{title as string}</p>
                      <p className="text-slate-500">{body as string}</p>
                    </div>
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      </section>

      {/* Staking panel */}
      <section id="luck-staking" className="scroll-mt-24 space-y-3">
        <div className="flex items-center gap-2">
          <Clover className="size-6 text-emerald-600" />
          <h2 className="text-2xl font-black text-slate-900 dark:text-white">Stake &amp; claim</h2>
        </div>
        <MrwdLpStakerPanel program={LUCK_PROGRAM} />
      </section>

      {/* Risks */}
      <section className="flex gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-5 text-sm leading-6 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
        <TriangleAlert className="mt-0.5 size-5 shrink-0" />
        <div>
          <p className="font-bold">Know the risks</p>
          <p>
            Providing liquidity exposes you to price changes in both LUCK and ETH, including
            impermanent loss. The pool is young and small, so prices can move sharply. Rewards are
            paid in LUCK, whose value can fall. Positions out of range earn neither rewards nor
            fees. Nothing here is financial advice; only add what you can afford to lose.
          </p>
        </div>
      </section>

      {/* Contracts */}
      <Card className="border-slate-200 shadow-sm dark:border-slate-800">
        <CardContent className="p-6">
          <h2 className="text-lg font-black text-slate-900 dark:text-white">Contracts on Base</h2>
          <ul className="mt-4 grid gap-2 sm:grid-cols-2">
            {CONTRACTS.map((c) => (
              <li
                key={c.address}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-800"
              >
                <span className="font-semibold text-slate-700 dark:text-slate-200">{c.label}</span>
                <span className="flex items-center gap-2 font-mono text-slate-500">
                  {c.address.slice(0, 6)}…{c.address.slice(-4)}
                  <a
                    href={basescan(c.address)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-0.5 text-emerald-700 hover:underline"
                  >
                    Basescan <ExternalLink className="size-3" />
                  </a>
                  {c.luckMutt && (
                    <a
                      href={sourcify(c.address)}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-0.5 text-emerald-700 hover:underline"
                    >
                      Source <ExternalLink className="size-3" />
                    </a>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
