// src/pages/Stake.tsx
import { Link, useSearchParams } from "react-router-dom";

import { ArrowRight, Award, Sparkles } from "lucide-react";
import { isAddress } from "viem";

import { LaunchpadNav } from "@/components/launchpad/LaunchpadNav";
import { LaunchStakingPanel } from "@/components/launchpad/LaunchStakingPanel";
import { MrwdLpStakerPanel } from "@/components/MrwdLpStakerPanel";
import { MrwdProStakingPanel } from "@/components/MrwdProStakingPanel";
import { RouterOperatorPanel } from "@/components/RouterOperatorPanel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { YieldVaultPanel } from "@/components/YieldVaultPanel";
import { LUCK_PROGRAM } from "@/lib/lp-reward-programs";

// Mutt Rewards (MRWD) staking for Equilnyxs Pro is live (whitepaper v2.0 §11.1); the DEX tools
// below are still planned.
const PRO_FEATURES = ["Live trading on Base", "Full bar history", "Token tools"];
const PLANNED_FEATURES = [
  "Advanced Auto-Pilot strategies",
  "Launch analytics and launchpad dashboards",
  "Liquidity monitoring and alerts",
];

/** A launched token's staking contract, opened from a link its creator shared. */
function SharedLaunchStaking({ contract }: { contract: string }) {
  return (
    <Card className="border-purple-200 shadow-sm">
      <CardHeader className="pb-3">
        <CardTitle className="text-lg">Launched token staking</CardTitle>
        <CardDescription>
          A token launched on the Shaggy Dogg launchpad. Staking uses ordinary Base transactions
          from your wallet.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isAddress(contract, { strict: false }) ? (
          <LaunchStakingPanel stakingAddress={contract} variant="page" />
        ) : (
          <p role="status" className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
            This link does not contain a valid contract address.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

export default function Stake() {
  const [searchParams] = useSearchParams();
  const sharedContract = searchParams.get("contract");
  return (
    <div className="min-h-[calc(100vh-80px)] space-y-6 p-4 duration-500 animate-in fade-in md:p-8">
      {/* Sub-Navigation Bar */}
      <LaunchpadNav />

      {/* Header */}
      <div className="flex flex-col items-start justify-between gap-4 md:flex-row md:items-center">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="bg-gradient-to-r from-purple-600 via-indigo-600 to-pink-600 bg-clip-text text-3xl font-black text-transparent">
              Staking & VIP Loyalty
            </h1>
            <Badge className="border-purple-200 bg-purple-100 text-purple-800">Base Mainnet</Badge>
          </div>
          <p className="mt-1 text-sm text-slate-500">
            Earn rewards on your positions and stake to unlock Pro tools. Premium DEX tools are
            planned.
          </p>
        </div>
      </div>

      {sharedContract !== null && <SharedLaunchStaking contract={sharedContract} />}

      {/* Cross-Link Banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-200 bg-gradient-to-r from-indigo-50/80 via-purple-50/60 to-white p-4 shadow-sm">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white">
            <Sparkles className="size-5" />
          </div>
          <div>
            <p className="text-sm font-bold text-gray-900">
              Protocol Hub &amp; Launchpad
            </p>
            <p className="text-xs text-gray-600">
              View deployed contracts and routing audits, or launch new tokens in Token Studio.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link to="/launchpad">
            <Button size="sm" variant="outline" className="border-indigo-300 text-indigo-700">
              Launchpad Studio
            </Button>
          </Link>
          <Link to="/protocol">
            <Button
              size="sm"
              className="bg-indigo-600 font-semibold text-white hover:bg-indigo-700"
            >
              Protocol Hub <ArrowRight className="ml-1.5 size-3.5" />
            </Button>
          </Link>
        </div>
      </div>

      <MrwdLpStakerPanel />
      <MrwdLpStakerPanel program={LUCK_PROGRAM} />
      <Card className="overflow-hidden border-indigo-200 shadow-sm">
        <CardContent className="flex flex-col items-start justify-between gap-4 bg-gradient-to-r from-indigo-50 via-purple-50/60 to-white p-5 sm:flex-row sm:items-center">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-indigo-600">
              Multi-DEX venue ledger
            </p>
            <h2 className="mt-1 text-lg font-black text-slate-950">
              Compare liquidity &amp; rewards
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              See which Base venues have a pool for your tokens, a rewards program, or trading fees
              only.
            </p>
          </div>
          <Button
            asChild
            className="shrink-0 bg-indigo-600 font-semibold text-white hover:bg-indigo-700"
          >
            <Link to="/stake/dexes">
              Compare venues <ArrowRight className="ml-2 size-4" />
            </Link>
          </Button>
        </CardContent>
      </Card>
      <YieldVaultPanel />
      <RouterOperatorPanel />

      {/* MRWD staking for Equilnyxs Pro */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <MrwdProStakingPanel />
        </div>

        <div className="space-y-4 lg:col-span-5">
          <Card className="border-purple-100 shadow-sm">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-lg text-gray-900">
                <Award className="size-5 text-amber-500" />
                What Staking Unlocks
              </CardTitle>
              <CardDescription>Equilnyxs Pro now; DEX tools later.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {PRO_FEATURES.map((feature) => (
                <div
                  key={feature}
                  className="flex items-center justify-between rounded-xl border border-emerald-100 bg-white p-3.5"
                >
                  <p className="font-bold text-gray-900">{feature}</p>
                  <p className="text-[10px] font-semibold text-emerald-600">EQUILNYXS PRO</p>
                </div>
              ))}
              {PLANNED_FEATURES.map((feature) => (
                <div
                  key={feature}
                  className="flex items-center justify-between rounded-xl border border-slate-100 bg-white p-3.5"
                >
                  <p className="font-bold text-gray-900">{feature}</p>
                  <p className="text-[10px] font-semibold text-gray-400">PLANNED</p>
                </div>
              ))}

              <div className="flex items-center justify-between rounded-lg border border-indigo-100 bg-indigo-50/50 p-2.5 text-xs text-indigo-900">
                <span>Looking to supply concentrated liquidity?</span>
                <Link
                  to="/liquidity?version=v3"
                  className="font-semibold text-indigo-700 underline hover:text-indigo-900"
                >
                  Uniswap V3 Portal ↗
                </Link>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
