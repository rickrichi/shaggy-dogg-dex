// src/pages/Launchpad.tsx
import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";

import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Coins,
  ExternalLink,
  Layers,
  Loader2,
  RefreshCw,
  Rocket,
  ShieldCheck,
  Sparkles,
  Vault,
} from "lucide-react";
import { toast } from "sonner";
import { formatUnits } from "viem";
import {
  useAccount,
  usePublicClient,
  useReadContract,
  useSwitchChain,
  useWalletClient,
} from "wagmi";

import { LaunchpadNav } from "@/components/launchpad/LaunchpadNav";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { WalletConnect } from "@/components/WalletConnect";
import {
  CANONICAL_BASE_CONTRACTS,
  DEX_VENUES,
  LAUNCHPAD_ARCHETYPES,
  LAUNCHPAD_FEES_ABI,
} from "@/lib/launchpad/constants";
import { executeLaunchpadDeployment } from "@/lib/launchpad/deployEngine";
import { clearFormDraft, loadFormDraft, saveFormDraft } from "@/lib/launchpad/formDraft";
import {
  isTokenIdentityValid,
  MAX_WHOLE_TOKEN_SUPPLY,
  tokenIdentityErrors,
  tokenIdentityProblem,
} from "@/lib/launchpad/identity";
import { reportLaunch } from "@/lib/launchpad/reportLaunch";
import { impliedLaunchPricing, MIN_SEED_ETH, seedingProblem } from "@/lib/launchpad/seeding";
import {
  deploysStaking,
  deploysYieldVault,
  launchSettingsProblem,
  MAX_PERFORMANCE_FEE_BPS,
  MAX_STAKING_LOCK_DAYS,
  MAX_UNSTAKE_FEE_BPS,
  STAKING_TIER_SCHEDULE,
} from "@/lib/launchpad/settings";
import { launchStakingLink } from "@/lib/launchpad/stakingContract";
import { saveLaunchedToken } from "@/lib/launchpad/storage";
import { tradeLinkFor } from "@/lib/launchpad/tradeLink";

import NotFound from "./NotFound";

import type { Hash } from "viem";
import type {
  DeployedEcosystemResult,
  DexVenueId,
  LaunchpadFormState,
} from "@/lib/launchpad/types";

const stepTabs: Record<string, string> = {
  identity: "identity",
  purpose: "archetype",
  liquidity: "liquidity",
  review: "review",
};

/** What the recipient keeps after seeding, which moves part of the supply into the pool. */
export function walletSupplyLabel(form: LaunchpadFormState) {
  const supply = Number(form.initialSupply);
  if (!(supply > 0)) return "—";
  const seededPercent = form.enableDexSeeding ? form.initialTokenLiquidityPercent : 0;
  const kept = (supply * (100 - seededPercent)) / 100;
  const amount = `${kept.toLocaleString(undefined, { maximumFractionDigits: 6 })} ${form.tokenSymbol}`;
  return seededPercent ? `${amount} (${seededPercent}% seeded)` : amount;
}

export function liquidityOwnershipLabel(selectedDex: DexVenueId) {
  return selectedDex === "uniswap_v3"
    ? "Immediately pair your new token with ETH and mint the Uniswap V3 NFT liquidity position into your wallet."
    : "Immediately pair your new token with ETH and mint 100% of the initial fungible LP tokens into your wallet.";
}

export function stakingTierSummary(archetype: LaunchpadFormState["selectedArchetype"]) {
  const tiers = STAKING_TIER_SCHEDULE.map(
    (tier) => `stake ${tier.supplyLabel} of supply for a ${tier.discountBps / 100}% tier signal`
  ).join(", ");

  if (archetype === "staking_rewards") {
    return `On-chain tiers: ${tiers}. Compatible integrations may read these signals; this staking-only package does not apply a discount by itself.`;
  }

  return `VIP tiers: ${STAKING_TIER_SCHEDULE.map(
    (tier) => `stake ${tier.supplyLabel} of supply for ${tier.discountBps / 100}% off`
  ).join(", ")} vault performance fees.`;
}

export default function Launchpad() {
  const { address, isConnected, chainId, chain } = useAccount();
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient();
  const { data: launchFee } = useReadContract({
    address: CANONICAL_BASE_CONTRACTS.LaunchpadFees,
    abi: LAUNCHPAD_FEES_ABI,
    functionName: "feeAmount",
    chainId: 8453,
  });
  const { switchChain, isPending: isSwitchingChain } = useSwitchChain();

  const { step } = useParams<{ step?: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const activeTab = stepTabs[step || "identity"];
  const setActiveTab = (tab: string) => {
    const nextStep = Object.keys(stepTabs).find((key) => stepTabs[key] === tab);
    if (nextStep && nextStep !== step) {
      navigate({ pathname: `/launchpad/${nextStep}`, search: location.search });
    }
  };

  useEffect(() => {
    if (!step) {
      navigate({ pathname: "/launchpad/identity", search: location.search }, { replace: true });
    }
  }, [step, navigate, location.search]);
  const [isDeploying, setIsDeploying] = useState<boolean>(false);
  const [deploymentLog, setDeploymentLog] = useState<string[]>([]);
  const [deployedResult, setDeployedResult] = useState<DeployedEcosystemResult | null>(null);

  // Kept in session storage so a reload mid-wizard does not lose what was entered.
  const [form, setForm] = useState<LaunchpadFormState>(() =>
    loadFormDraft({
      tokenName: "",
      tokenSymbol: "",
      decimals: 18,
      initialSupply: "",
      description: "",
      selectedArchetype: "standard_governance",
      performanceFeeBps: 1000, // 10%
      stakingLockDays: 7,
      earlyUnstakeFeeBps: 100, // 1%
      enableDexSeeding: true,
      selectedDex: "uniswap_v3",
      pairAsset: "ETH",
      initialEthLiquidity: MIN_SEED_ETH,
      initialTokenLiquidityPercent: 50,
      executionMode: "metamask",
      recipientAdminAddress: "",
    })
  );
  useEffect(() => saveFormDraft(form), [form]);

  const selectedArchetypeDef =
    LAUNCHPAD_ARCHETYPES.find((a) => a.id === form.selectedArchetype) ?? LAUNCHPAD_ARCHETYPES[0]!;
  const showStakingSettings = deploysStaking(form.selectedArchetype);
  const showVaultSettings = deploysYieldVault(form.selectedArchetype);
  const selectedDexDef = DEX_VENUES.find((d) => d.id === form.selectedDex) ?? DEX_VENUES[0]!;
  const identityErrors = tokenIdentityErrors(form);
  const identityValid = isTokenIdentityValid(form);

  // Steps 2-4 need a valid token identity. A direct link, bookmark or reload of a later step
  // without one goes back to step 1 instead of letting the user configure a launch with no token.
  useEffect(() => {
    if (step && step !== "identity" && stepTabs[step] && !identityValid) {
      toast.info("Start with the token identity: name, ticker and supply.");
      navigate({ pathname: "/launchpad/identity", search: location.search }, { replace: true });
    }
  }, [step, identityValid, navigate, location.search]);

  const continueFromIdentity = () => {
    const problem = tokenIdentityProblem(form);
    if (problem) {
      toast.error(problem);
      return;
    }
    setActiveTab("archetype");
  };

  const handleLaunch = async () => {
    if (!isConnected || !address) {
      toast.error("Please connect your wallet first.");
      return;
    }
    if (chainId !== 8453) {
      toast.error("Please switch to Base Mainnet before launching.");
      try {
        await switchChain({ chainId: 8453 });
      } catch (err) {
        console.error("Failed to switch chain:", err);
      }
      return;
    }
    const identityProblem = tokenIdentityProblem(form);
    if (identityProblem) {
      toast.error(identityProblem);
      setActiveTab("identity");
      return;
    }
    const seedProblem = seedingProblem(form);
    if (seedProblem) {
      toast.error(seedProblem);
      setActiveTab("liquidity");
      return;
    }
    const settingsProblem = launchSettingsProblem(form);
    if (settingsProblem) {
      toast.error(settingsProblem);
      setActiveTab("archetype");
      return;
    }
    if (!walletClient || !publicClient) {
      toast.error(
        "Wallet client is initializing. Please ensure your wallet is unlocked and connected."
      );
      return;
    }

    try {
      setIsDeploying(true);
      setDeploymentLog([]);
      setDeployedResult(null);

      const addLog = (msg: string) => {
        setDeploymentLog((prev) => [...prev, `[${new Date().toLocaleTimeString()}] ${msg}`]);
      };

      addLog(`Initiating deployment for ${form.tokenName} (${form.tokenSymbol})...`);
      addLog(`Selected Archetype: ${selectedArchetypeDef.name}`);
      addLog(`Risk Isolation Model: ${selectedArchetypeDef.riskContagionModel}`);

      const result = await executeLaunchpadDeployment(
        walletClient,
        publicClient,
        {
          ...form,
          recipientAdminAddress: form.recipientAdminAddress.trim() || address,
        },
        address
      );

      addLog(`Token successfully deployed at ${result.tokenAddress}`);
      if (result.stakingAddress) addLog(`Staking vault deployed at ${result.stakingAddress}`);
      if (result.vaultAddress) addLog(`Aave v3 vault deployed at ${result.vaultAddress}`);
      if (result.compoundVaultAddress)
        addLog(`Compound v3 vault deployed at ${result.compoundVaultAddress}`);
      if (result.borrowerAddress)
        addLog(`Flash arbitrage router deployed at ${result.borrowerAddress}`);
      if (form.enableDexSeeding && !result.liquiditySeedingError)
        addLog(`Liquidity seeded on ${selectedDexDef.name}.`);

      setDeployedResult(result);
      clearFormDraft();
      saveLaunchedToken({
        tokenAddress: result.tokenAddress,
        tokenName: form.tokenName,
        tokenSymbol: form.tokenSymbol,
        decimals: form.decimals || 18,
        initialSupply: form.initialSupply,
        description: form.description,
        archetype: form.selectedArchetype,
        stakingAddress: result.stakingAddress,
        vaultAddress: result.vaultAddress,
        borrowerAddress: result.borrowerAddress,
        compoundVaultAddress: result.compoundVaultAddress,
        pairAddress: result.pairAddress,
        creatorAddress: address,
        chainId: chainId || 8453,
        deployedAt: Date.now(),
        txHash: result.txHash,
      });
      void reportLaunch(result.txHash as Hash).then((report) =>
        addLog(
          report.recorded
            ? "Launch verified on Base and counted in launchpad statistics."
            : `Launch not counted in launchpad statistics (${report.reason}); your token is unaffected.`
        )
      );
      if (result.liquiditySeedingError) {
        setDeploymentLog((prev) => [...prev, `[LIQUIDITY FAILED] ${result.liquiditySeedingError}`]);
        toast.warning(
          `Contracts deployed; liquidity seeding failed: ${result.liquiditySeedingError}`
        );
      } else {
        toast.success("Ecosystem deployed successfully on Base Mainnet!");
      }
    } catch (err: unknown) {
      console.error(err);
      const msg = err instanceof Error ? err.message : "Deployment failed";
      toast.error(msg);
      setDeploymentLog((prev) => [...prev, `[ERROR] ${msg}`]);
    } finally {
      setIsDeploying(false);
    }
  };

  if (!activeTab) return <NotFound />;

  return (
    <div className="space-y-6 pb-12">
      {/* Sub-Navigation Bar */}
      <LaunchpadNav />

      {/* Hero Header */}
      <div className="relative overflow-hidden rounded-2xl bg-gradient-to-r from-purple-900 via-indigo-900 to-blue-900 p-5 text-white shadow-xl sm:p-8">
        <div className="relative z-10 max-w-3xl space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Badge className="border-purple-400/40 bg-purple-500/30 text-purple-200">
              <Sparkles className="mr-1 size-3 shrink-0 text-purple-300" />
              Base Mainnet Protocol Studio
            </Badge>
            <Badge className="whitespace-normal border-emerald-400/40 bg-emerald-500/30 text-left text-emerald-200">
              <ShieldCheck className="mr-1 size-3 shrink-0 text-emerald-300" />
              Open to any wallet · you sign, pay gas and the launch fee, and own what you deploy
            </Badge>
            <Badge className="border-blue-400/40 bg-blue-500/30 text-blue-200">
              Aave v3 & Compound v3 Yield Vaults
            </Badge>
          </div>
          <h1 className="text-3xl font-extrabold tracking-tight sm:text-4xl">
            Shaggy Mutt Token & Protocol Launchpad
          </h1>
          <p className="text-sm leading-relaxed text-purple-100/90 sm:text-base">
            Create, deploy, and seed liquidity for sovereign tokens, staking ecosystems, and yield
            vaults (Aave v3, Compound v3) on Base in one unified pipeline.
          </p>
        </div>
      </div>

      {/* Network Warning if not on Base */}
      {isConnected && chainId !== 8453 && (
        <Alert className="border-blue-300 bg-blue-50 text-blue-950">
          <AlertTitle className="font-semibold">Switch to Base Mainnet Required</AlertTitle>
          <AlertDescription className="mt-2 flex items-center justify-between">
            <span>
              You are connected to {chain?.name || `Chain ${chainId}`}. The Launchpad Studio
              operates live on Base.
            </span>
            <Button
              size="sm"
              onClick={() => switchChain({ chainId: 8453 })}
              disabled={isSwitchingChain}
              className="bg-blue-600 text-white hover:bg-blue-700"
            >
              {isSwitchingChain ? "Switching..." : "Switch to Base"}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {/* Managing Deployed Protocol Banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-200 bg-gradient-to-r from-indigo-50/80 via-purple-50/60 to-white p-4 shadow-sm">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white">
            <Sparkles className="size-5" />
          </div>
          <div>
            <p className="text-sm font-bold text-gray-900">Managing a Live Ecosystem?</p>
            <p className="text-xs text-gray-600">
              Access contracts, VIP staking tiers, LP pools, and 1-click token import in the
              dedicated Protocol Hub.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link to="/stake">
            <Button
              size="sm"
              variant="outline"
              className="border-indigo-300 text-indigo-700 hover:bg-indigo-50"
            >
              Stake & VIP Tiers
            </Button>
          </Link>
          <Link to="/protocol">
            <Button
              size="sm"
              className="bg-indigo-600 font-semibold text-white hover:bg-indigo-700"
            >
              Open Protocol Hub <ArrowRight className="ml-1.5 size-3.5" />
            </Button>
          </Link>
        </div>
      </div>

      {/* Main Studio Pipeline */}
      <Tabs
        value={activeTab}
        onValueChange={setActiveTab}
        activationMode="manual"
        className="space-y-6"
      >
        <TabsList className="grid h-auto w-full grid-cols-1 gap-1 border border-purple-100 bg-white/70 p-1 shadow-sm backdrop-blur min-[380px]:grid-cols-2 sm:grid-cols-4">
          <TabsTrigger value="identity" className="flex h-auto items-center gap-2 whitespace-normal py-2">
            <Coins className="size-4 shrink-0 text-purple-600" />
            <span className="font-semibold">1. Token Identity</span>
          </TabsTrigger>
          <TabsTrigger
            value="archetype"
            disabled={!identityValid}
            className="flex h-auto items-center gap-2 whitespace-normal py-2"
          >
            <Layers className="size-4 shrink-0 text-indigo-600" />
            <span className="font-semibold">2. Purpose & Lending</span>
          </TabsTrigger>
          <TabsTrigger
            value="liquidity"
            disabled={!identityValid}
            className="flex h-auto items-center gap-2 whitespace-normal py-2"
          >
            <Rocket className="size-4 shrink-0 text-blue-600" />
            <span className="font-semibold">3. Multi-DEX Seeder</span>
          </TabsTrigger>
          <TabsTrigger value="review" disabled={!identityValid} className="flex h-auto items-center gap-2 whitespace-normal py-2">
            <ShieldCheck className="size-4 shrink-0 text-emerald-600" />
            <span className="font-semibold">4. Review & Deploy</span>
          </TabsTrigger>
        </TabsList>

        {/* ── STEP 1: TOKEN IDENTITY ── */}
        <TabsContent value="identity" className="space-y-4">
          <Card className="border-purple-100 shadow-sm">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-xl text-gray-900">
                <Coins className="size-5 text-purple-600" />
                Token Core Identity & Supply
              </CardTitle>
              <CardDescription>
                Define the name, ticker symbol, and hard-capped total supply for your new
                cryptocurrency.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="tokenName">Token Name</Label>
                  <Input
                    id="tokenName"
                    placeholder="e.g. My Token"
                    value={form.tokenName}
                    onChange={(e) => setForm({ ...form, tokenName: e.target.value })}
                    aria-invalid={Boolean(identityErrors.tokenName)}
                    aria-describedby={identityErrors.tokenName ? "tokenName-error" : undefined}
                  />
                  {identityErrors.tokenName && (
                    <p id="tokenName-error" className="text-xs font-medium text-red-600">
                      {identityErrors.tokenName}
                    </p>
                  )}
                  <p className="text-xs text-gray-500">
                    The public descriptive name of your token.
                  </p>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="tokenSymbol">Token Symbol (Ticker)</Label>
                  <Input
                    id="tokenSymbol"
                    placeholder="e.g. MYTKN"
                    maxLength={6}
                    value={form.tokenSymbol}
                    onChange={(e) =>
                      setForm({ ...form, tokenSymbol: e.target.value.toUpperCase() })
                    }
                    aria-invalid={Boolean(identityErrors.tokenSymbol)}
                    aria-describedby={identityErrors.tokenSymbol ? "tokenSymbol-error" : undefined}
                  />
                  {identityErrors.tokenSymbol && (
                    <p id="tokenSymbol-error" className="text-xs font-medium text-red-600">
                      {identityErrors.tokenSymbol}
                    </p>
                  )}
                  <p className="text-xs text-gray-500">
                    Short 2–6 character uppercase exchange ticker.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="initialSupply">Total Hard-Capped Supply</Label>
                  <Input
                    id="initialSupply"
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    placeholder="e.g. 1000000"
                    value={form.initialSupply}
                    onChange={(e) => setForm({ ...form, initialSupply: e.target.value })}
                    aria-invalid={Boolean(identityErrors.initialSupply)}
                    aria-describedby={
                      identityErrors.initialSupply ? "initialSupply-error" : undefined
                    }
                  />
                  {identityErrors.initialSupply && (
                    <p id="initialSupply-error" className="text-xs font-medium text-red-600">
                      {identityErrors.initialSupply}
                    </p>
                  )}
                  <p className="text-xs text-gray-500">
                    100% of this positive whole-number supply will be minted on deployment. Maximum:{" "}
                    <span className="break-all">{MAX_WHOLE_TOKEN_SUPPLY.toString()}</span>.
                  </p>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="decimals">Decimals</Label>
                  <Input id="decimals" value={form.decimals} disabled className="bg-gray-100" />
                  <p className="text-xs text-gray-500">
                    Standard 18 decimals for EVM and DEX compatibility.
                  </p>
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="description">Token Purpose & Mission</Label>
                <Textarea
                  id="description"
                  rows={3}
                  placeholder="Describe what your token is designed for (e.g. DAO governance, staking discounts, yield vaults)..."
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                />
                <p className="text-xs text-gray-500">
                  Not stored on-chain. After launch, this text is saved in this browser and shown on
                  Explore Launches on this device.
                </p>
              </div>

              <div className="flex justify-end pt-4">
                <Button
                  onClick={continueFromIdentity}
                  disabled={!identityValid}
                  className="bg-purple-600 text-white hover:bg-purple-700"
                >
                  Continue to Purpose & Lending <ArrowRight className="ml-2 size-4" />
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── STEP 2: PURPOSE & LENDING ARCHETYPE ── */}
        <TabsContent value="archetype" className="space-y-4">
          <Card className="border-indigo-100 shadow-sm">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-xl text-gray-900">
                <Layers className="size-5 text-indigo-600" />
                Select Protocol Purpose & DeFi Money Market Archetype
              </CardTitle>
              <CardDescription>
                Choose the smart contract architecture for your token. From a standalone token to
                staking and Aave v3 or Compound v3 yield vaults.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {LAUNCHPAD_ARCHETYPES.map((arch) => {
                  const isSelected = form.selectedArchetype === arch.id;
                  return (
                    <button
                      type="button"
                      key={arch.id}
                      onClick={() => setForm({ ...form, selectedArchetype: arch.id })}
                      aria-pressed={isSelected}
                      className={`rounded-xl border p-4 text-left transition-all duration-200 ${
                        isSelected
                          ? "border-indigo-600 bg-indigo-50/50 shadow-md ring-2 ring-indigo-500/20"
                          : "border-gray-200 bg-white hover:border-indigo-300 hover:bg-gray-50/50"
                      }`}
                    >
                      <div className="flex items-start justify-between">
                        <div>
                          <Badge variant={isSelected ? "default" : "secondary"} className="mb-2">
                            {arch.badge}
                          </Badge>
                          <h4 className="font-bold text-gray-900">{arch.name}</h4>
                        </div>
                        {isSelected && <CheckCircle2 className="size-5 text-indigo-600" />}
                      </div>

                      <p className="mt-2 text-xs leading-relaxed text-gray-600">
                        {arch.description}
                      </p>

                      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-3 text-[11px] text-gray-500">
                        <span className="font-medium text-indigo-700">
                          Risk Model: <strong>{arch.riskContagionModel}</strong>
                        </span>
                        <span className="text-gray-400">{arch.contractsDeployed.join(" + ")}</span>
                      </div>
                      {arch.riskDescription && (
                        <p className="mt-2 text-[11px] leading-relaxed text-gray-500">
                          {arch.riskDescription}
                        </p>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Archetype Customization Details */}
              {(showStakingSettings || showVaultSettings) && (
                <div className="space-y-4 rounded-xl border border-indigo-100 bg-indigo-50/30 p-5">
                  <h4 className="flex items-center gap-2 text-sm font-semibold text-indigo-950">
                    <Vault className="size-4 text-indigo-600" />
                    Parameters for {selectedArchetypeDef.name}
                  </h4>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    {showStakingSettings && (
                      <>
                        <div className="space-y-1">
                          <Label htmlFor="stakingLockDays" className="text-xs">
                            Staking Lock Duration
                          </Label>
                          <div className="flex items-center gap-2">
                            <Input
                              id="stakingLockDays"
                              type="number"
                              min={0}
                              max={MAX_STAKING_LOCK_DAYS}
                              step={1}
                              value={form.stakingLockDays}
                              onChange={(e) =>
                                setForm({ ...form, stakingLockDays: Number(e.target.value) })
                              }
                              className="bg-white"
                            />
                            <span className="text-xs text-gray-500">days</span>
                          </div>
                          <p className="text-xs text-gray-500">No unstaking before this ends.</p>
                        </div>

                        <div className="space-y-1">
                          <Label htmlFor="unstakeFee" className="text-xs">
                            Unstake Fee
                          </Label>
                          <div className="flex items-center gap-2">
                            <Input
                              id="unstakeFee"
                              type="number"
                              min={0}
                              max={MAX_UNSTAKE_FEE_BPS / 100}
                              step={0.01}
                              value={form.earlyUnstakeFeeBps / 100}
                              onChange={(e) =>
                                setForm({
                                  ...form,
                                  earlyUnstakeFeeBps: Math.round(Number(e.target.value) * 100),
                                })
                              }
                              className="bg-white"
                            />
                            <span className="text-xs text-gray-500">%</span>
                          </div>
                          <p className="text-xs text-gray-500">
                            Charged on every unstake, including existing positions if the admin
                            changes it later. The admin can withdraw collected fees from My Tokens.
                          </p>
                        </div>
                      </>
                    )}

                    {showVaultSettings && (
                      <div className="space-y-1">
                        <Label htmlFor="performanceFee" className="text-xs">
                          Vault Performance Fee
                        </Label>
                        <div className="flex items-center gap-2">
                          <Input
                            id="performanceFee"
                            type="number"
                            min={0}
                            max={MAX_PERFORMANCE_FEE_BPS / 100}
                            step={0.01}
                            value={form.performanceFeeBps / 100}
                            onChange={(e) =>
                              setForm({
                                ...form,
                                performanceFeeBps: Math.round(Number(e.target.value) * 100),
                              })
                            }
                            className="bg-white"
                          />
                          <span className="text-xs text-gray-500">%</span>
                        </div>
                        <p className="text-xs text-gray-500">
                          Taken from vault yield on withdrawal. While shares exist, the admin may
                          lower this fee but cannot raise it; a higher fee can be set only after the
                          vault is empty. The admin can change the receiving treasury.
                        </p>
                      </div>
                    )}
                  </div>
                  {showStakingSettings && (
                    <div className="space-y-2 text-xs text-gray-600">
                      <p>{stakingTierSummary(form.selectedArchetype)}</p>
                      <p>
                        Sovereign controls: the recipient wallet can change tiers, the lock for
                        future stakes (maximum 365 days), and the unstake fee after launch. Admin
                        changes cannot extend an existing unlock time. Adding stake resets the lock
                        for the entire position.
                      </p>
                    </div>
                  )}
                </div>
              )}

              <div className="flex justify-between pt-4">
                <Button variant="outline" onClick={() => setActiveTab("identity")}>
                  Back
                </Button>
                <Button
                  onClick={() => setActiveTab("liquidity")}
                  className="bg-indigo-600 text-white hover:bg-indigo-700"
                >
                  Continue to DEX Seeder <ArrowRight className="ml-2 size-4" />
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── STEP 3: MULTI-DEX LIQUIDITY SEEDER ── */}
        <TabsContent value="liquidity" className="space-y-4">
          <Card className="border-blue-100 shadow-sm">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-xl text-gray-900">
                <Rocket className="size-5 text-blue-600" />
                Multi-DEX Automated Liquidity Seeder
              </CardTitle>
              <CardDescription>
                Optionally seed public trading liquidity on Base DEXs (Uniswap V3, Uniswap V2,
                PancakeSwap V2, Aerodrome) right as the token is created.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="flex items-center justify-between rounded-xl border border-blue-100 bg-blue-50/40 p-4">
                <div className="space-y-1">
                  <h4 className="text-sm font-semibold text-gray-900">
                    Enable Automated Liquidity Seeding
                  </h4>
                  <p className="text-xs text-gray-600">
                    {liquidityOwnershipLabel(form.selectedDex)}
                  </p>
                </div>
                <Switch
                  checked={form.enableDexSeeding}
                  onCheckedChange={(checked) => setForm({ ...form, enableDexSeeding: checked })}
                />
              </div>

              {form.enableDexSeeding && (
                <div className="space-y-5 rounded-xl border border-gray-200 p-5">
                  <div className="space-y-2">
                    <Label>Select DEX Venue on Base</Label>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      {DEX_VENUES.map((venue) => {
                        const isSelected = form.selectedDex === venue.id;
                        return (
                          <button
                            type="button"
                            key={venue.id}
                            onClick={() => setForm({ ...form, selectedDex: venue.id })}
                            aria-pressed={isSelected}
                            className={`rounded-lg border p-3 text-left transition-all ${
                              isSelected
                                ? "border-blue-600 bg-blue-50/50 shadow-sm ring-2 ring-blue-500/20"
                                : "border-gray-200 hover:border-blue-200"
                            }`}
                          >
                            <p className="text-xs font-bold text-gray-900">{venue.name}</p>
                            <p className="mt-1 line-clamp-2 text-[11px] text-gray-500">
                              {venue.description}
                            </p>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor="ethLiquidity">Initial ETH Deposit</Label>
                      <Input
                        id="ethLiquidity"
                        placeholder={`at least ${MIN_SEED_ETH}`}
                        value={form.initialEthLiquidity}
                        onChange={(e) => setForm({ ...form, initialEthLiquidity: e.target.value })}
                      />
                      <p className="text-xs text-gray-500">
                        Amount of ETH to seed into the pool (minimum {MIN_SEED_ETH} ETH).
                      </p>
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="tokenPercent">% of Total Supply to Seed</Label>
                      <Input
                        id="tokenPercent"
                        type="number"
                        min="1"
                        max="100"
                        value={form.initialTokenLiquidityPercent}
                        onChange={(e) =>
                          setForm({ ...form, initialTokenLiquidityPercent: Number(e.target.value) })
                        }
                      />
                      <p className="text-xs text-gray-500">
                        Deposits{" "}
                        {(
                          (Number(form.initialSupply || 0) * form.initialTokenLiquidityPercent) /
                          100
                        ).toLocaleString()}{" "}
                        {form.tokenSymbol || "tokens"} into the pool.
                      </p>
                    </div>
                  </div>

                  <SeedSummary form={form} />
                </div>
              )}

              <div className="flex justify-between pt-4">
                <Button variant="outline" onClick={() => setActiveTab("archetype")}>
                  Back
                </Button>
                <Button
                  onClick={() => setActiveTab("review")}
                  className="bg-blue-600 text-white hover:bg-blue-700"
                >
                  Continue to Review & Deploy <ArrowRight className="ml-2 size-4" />
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── STEP 4: REVIEW & DEPLOY ── */}
        <TabsContent value="review" className="space-y-4">
          <Card className="border-emerald-100 shadow-sm">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-xl text-gray-900">
                <ShieldCheck className="size-5 text-emerald-600" />
                Review & Launch Ecosystem
              </CardTitle>
              <CardDescription>
                Confirm your protocol specifications before executing deployment on Base Mainnet.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              {/* Summary Matrix */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="space-y-3 rounded-xl border border-gray-200 bg-gray-50/50 p-4">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-500">
                    Token Specification
                  </h4>
                  <div className="space-y-1 text-sm">
                    <p className="flex justify-between">
                      <span className="text-gray-500">Name & Symbol:</span>
                      <strong className="text-gray-900">
                        {form.tokenName} ({form.tokenSymbol})
                      </strong>
                    </p>
                    <p className="flex justify-between">
                      <span className="text-gray-500">Total Supply:</span>
                      <strong className="text-gray-900">
                        {Number(form.initialSupply).toLocaleString()}
                      </strong>
                    </p>
                    <p className="flex justify-between">
                      <span className="text-gray-500">Decimals:</span>
                      <strong className="text-gray-900">{form.decimals}</strong>
                    </p>
                    <p className="flex justify-between">
                      <span className="text-gray-500">Network:</span>
                      <strong className="font-semibold text-blue-600">Base Mainnet (8453)</strong>
                    </p>
                  </div>
                  <div className="border-t border-gray-200 pt-3">
                    <p className="text-xs text-gray-500">Purpose & Mission:</p>
                    <p className="mt-1 whitespace-pre-wrap text-sm text-gray-900">
                      {form.description.trim() || "Not provided"}
                    </p>
                    <p className="mt-2 text-[11px] leading-relaxed text-gray-500">
                      This is not stored on-chain. After launch, it is saved in this browser and
                      displayed on Explore Launches on this device.
                    </p>
                  </div>
                </div>

                <div className="space-y-3 rounded-xl border border-gray-200 bg-gray-50/50 p-4">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-500">
                    DeFi & DEX Configuration
                  </h4>
                  <div className="space-y-1 text-sm">
                    <p className="flex justify-between">
                      <span className="text-gray-500">Archetype:</span>
                      <strong className="text-indigo-600">{selectedArchetypeDef.name}</strong>
                    </p>
                    <p className="flex justify-between">
                      <span className="text-gray-500">Risk Model:</span>
                      <strong className="text-gray-900">
                        {selectedArchetypeDef.riskContagionModel}
                      </strong>
                    </p>
                    {selectedArchetypeDef.riskDescription && (
                      <p className="pt-1 text-xs leading-relaxed text-gray-500">
                        {selectedArchetypeDef.riskDescription}
                      </p>
                    )}
                    {showStakingSettings && (
                      <p className="flex justify-between">
                        <span className="text-gray-500">Staking:</span>
                        <strong className="text-gray-900">
                          {form.stakingLockDays}-day lock, {form.earlyUnstakeFeeBps / 100}% unstake
                          fee
                        </strong>
                      </p>
                    )}
                    {showVaultSettings && (
                      <p className="flex justify-between">
                        <span className="text-gray-500">Performance Fee:</span>
                        <strong className="text-gray-900">{form.performanceFeeBps / 100}%</strong>
                      </p>
                    )}
                    <p className="flex justify-between">
                      <span className="text-gray-500">DEX Seeding:</span>
                      <strong className="text-gray-900">
                        {form.enableDexSeeding
                          ? `${selectedDexDef.name} (${form.initialEthLiquidity} ETH)`
                          : "Disabled"}
                      </strong>
                    </p>
                    <p className="flex justify-between">
                      <span className="text-gray-500">To Your Wallet:</span>
                      <strong className="text-gray-900">{walletSupplyLabel(form)}</strong>
                    </p>
                    <p className="flex justify-between">
                      <span className="text-gray-500">Launch Fee:</span>
                      <strong className="text-gray-900">
                        {launchFee === undefined
                          ? "Checking..."
                          : launchFee === 0n
                            ? "None"
                            : `${formatUnits(launchFee, 6)} USDC, paid from your wallet`}
                      </strong>
                    </p>
                    <p className="flex justify-between">
                      <span className="text-gray-500">Root Admin:</span>
                      <strong className="font-mono text-xs text-gray-900">
                        {(form.recipientAdminAddress || address || "Connected Wallet").slice(0, 8)}
                        ...
                      </strong>
                    </p>
                  </div>
                </div>
              </div>

              {/* Recipient Address Override */}
              <div className="space-y-2">
                <Label htmlFor="recipient">
                  Root Admin & Initial Supply Recipient Address (Optional)
                </Label>
                <Input
                  id="recipient"
                  placeholder={address || "0x..."}
                  value={form.recipientAdminAddress}
                  onChange={(e) => setForm({ ...form, recipientAdminAddress: e.target.value })}
                />
                <p className="text-xs text-gray-500">
                  Leave empty to default to your currently connected MetaMask wallet.
                </p>
              </div>

              {/* Pre-launch Status Checklist */}
              <div className="space-y-2.5 rounded-xl border border-gray-200 bg-gray-50/80 p-4">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-500">
                  Launch Readiness Status
                </h4>
                <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
                  <div className="flex items-center space-x-2">
                    {isConnected ? (
                      <CheckCircle2 className="size-4 shrink-0 text-emerald-600" />
                    ) : (
                      <AlertCircle className="size-4 shrink-0 text-amber-500" />
                    )}
                    <span className={isConnected ? "font-medium text-gray-900" : "text-amber-800"}>
                      {isConnected
                        ? `Wallet: ${address?.slice(0, 6)}...${address?.slice(-4)}`
                        : "Wallet Not Connected"}
                    </span>
                  </div>

                  <div className="flex items-center space-x-2">
                    {chainId === 8453 ? (
                      <CheckCircle2 className="size-4 shrink-0 text-emerald-600" />
                    ) : (
                      <AlertCircle className="size-4 shrink-0 text-amber-500" />
                    )}
                    <span
                      className={chainId === 8453 ? "font-medium text-gray-900" : "text-amber-800"}
                    >
                      {chainId === 8453
                        ? "Base Mainnet Active"
                        : `Network: ${chain?.name || `Chain ${chainId || "Unknown"}`}`}
                    </span>
                  </div>

                  <div className="flex items-center space-x-2">
                    {identityValid ? (
                      <CheckCircle2 className="size-4 shrink-0 text-emerald-600" />
                    ) : (
                      <AlertCircle className="size-4 shrink-0 text-amber-500" />
                    )}
                    <span
                      className={identityValid ? "font-medium text-gray-900" : "text-amber-800"}
                    >
                      {identityValid ? `${form.tokenSymbol} Configured` : "Identity Invalid"}
                    </span>
                  </div>
                </div>
              </div>

              {/* Launch Action */}
              <div className="flex flex-col items-center justify-between gap-4 border-t border-gray-100 pt-4 sm:flex-row">
                <Button
                  variant="outline"
                  onClick={() => setActiveTab("liquidity")}
                  disabled={isDeploying}
                >
                  Back
                </Button>

                {!identityValid ? (
                  <Button
                    onClick={() => setActiveTab("identity")}
                    className="w-full bg-amber-600 px-6 font-bold text-white hover:bg-amber-700 sm:w-auto"
                  >
                    Fix Token Identity
                  </Button>
                ) : !isConnected ? (
                  <div className="flex flex-col items-center gap-3 sm:flex-row">
                    <p className="text-xs font-medium text-amber-700">
                      Connect your wallet to deploy on Base:
                    </p>
                    <WalletConnect />
                  </div>
                ) : chainId !== 8453 ? (
                  <Button
                    onClick={() => switchChain({ chainId: 8453 })}
                    disabled={isSwitchingChain}
                    className="w-full bg-blue-600 px-6 font-bold text-white shadow-md hover:bg-blue-700 sm:w-auto"
                  >
                    {isSwitchingChain ? (
                      <>
                        <Loader2 className="mr-2 size-4 animate-spin" />
                        Switching to Base...
                      </>
                    ) : (
                      <>
                        <RefreshCw className="mr-2 size-4" />
                        Switch to Base Mainnet ({chain?.name || "Current"} ➔ Base)
                      </>
                    )}
                  </Button>
                ) : (
                  <Button
                    onClick={handleLaunch}
                    disabled={isDeploying || !identityValid}
                    className="w-full bg-gradient-to-r from-purple-600 via-indigo-600 to-blue-600 px-8 font-bold text-white shadow-lg hover:from-purple-700 hover:to-blue-700 sm:w-auto"
                  >
                    {isDeploying ? (
                      <>
                        <Loader2 className="mr-2 size-4 animate-spin" />
                        Deploying Ecosystem to Base...
                      </>
                    ) : (
                      <>
                        <Rocket className="mr-2 size-4" />
                        Launch Token Ecosystem Now
                      </>
                    )}
                  </Button>
                )}
              </div>

              {/* Real-Time Deployment Log */}
              {deploymentLog.length > 0 && (
                <div className="space-y-1 rounded-xl border border-gray-800 bg-gray-950 p-4 font-mono text-xs text-green-400">
                  <p className="mb-2 flex items-center gap-2 font-semibold text-gray-400">
                    <Loader2 className={`size-3 ${isDeploying ? "animate-spin" : "hidden"}`} />
                    Live Deployment Console:
                  </p>
                  {deploymentLog.map((log, i) => (
                    <p key={i}>{log}</p>
                  ))}
                </div>
              )}

              {/* Deployed Result View */}
              {deployedResult && (
                <Alert className="border-emerald-300 bg-emerald-50 text-emerald-950">
                  <CheckCircle2 className="size-5 text-emerald-600" />
                  <AlertTitle className="text-lg font-bold text-emerald-900">
                    Ecosystem Successfully Live on Base Mainnet!
                  </AlertTitle>
                  <AlertDescription className="mt-3 space-y-2 text-xs">
                    <p>
                      <strong>Token Address:</strong>{" "}
                      <a
                        href={`https://basescan.org/address/${deployedResult.tokenAddress}`}
                        target="_blank"
                        rel="noreferrer"
                        className="font-mono text-emerald-700 underline"
                      >
                        {deployedResult.tokenAddress}
                      </a>
                    </p>
                    {deployedResult.vaultAddress && (
                      <p>
                        <strong>Aave v3 Vault:</strong>{" "}
                        <a
                          href={`https://basescan.org/address/${deployedResult.vaultAddress}`}
                          target="_blank"
                          rel="noreferrer"
                          className="font-mono text-emerald-700 underline"
                        >
                          {deployedResult.vaultAddress}
                        </a>
                      </p>
                    )}
                    {deployedResult.stakingAddress && (
                      <p>
                        <strong>Staking Contract:</strong>{" "}
                        <a
                          href={`https://basescan.org/address/${deployedResult.stakingAddress}`}
                          target="_blank"
                          rel="noreferrer"
                          className="font-mono text-emerald-700 underline"
                        >
                          {deployedResult.stakingAddress}
                        </a>
                        <br />
                        <strong>Staking page for holders:</strong>{" "}
                        <a
                          href={launchStakingLink(deployedResult.stakingAddress)}
                          target="_blank"
                          rel="noreferrer"
                          className="break-all font-mono text-emerald-700 underline"
                        >
                          {launchStakingLink(deployedResult.stakingAddress)}
                        </a>
                      </p>
                    )}
                    {deployedResult.compoundVaultAddress && (
                      <p>
                        <strong>Compound v3 Vault:</strong>{" "}
                        <a
                          href={`https://basescan.org/address/${deployedResult.compoundVaultAddress}`}
                          target="_blank"
                          rel="noreferrer"
                          className="font-mono text-emerald-700 underline"
                        >
                          {deployedResult.compoundVaultAddress}
                        </a>
                      </p>
                    )}
                    {deployedResult.borrowerAddress && (
                      <p>
                        <strong>Flash Arbitrage Router:</strong>{" "}
                        <a
                          href={`https://basescan.org/address/${deployedResult.borrowerAddress}`}
                          target="_blank"
                          rel="noreferrer"
                          className="font-mono text-emerald-700 underline"
                        >
                          {deployedResult.borrowerAddress}
                        </a>
                      </p>
                    )}
                    <div className="flex gap-3 pt-3">
                      {/* A new token is not on Swap's list, so this usually opens Uniswap. */}
                      <a
                        href={tradeLinkFor(deployedResult.tokenAddress).href}
                        {...(tradeLinkFor(deployedResult.tokenAddress).external
                          ? { target: "_blank", rel: "noopener noreferrer" }
                          : {})}
                      >
                        <Button
                          size="sm"
                          className="bg-emerald-600 text-white hover:bg-emerald-700"
                        >
                          {tradeLinkFor(deployedResult.tokenAddress).label}{" "}
                          <ExternalLink className="ml-1 size-3" />
                        </Button>
                      </a>
                      <Link to="/liquidity">
                        <Button
                          size="sm"
                          variant="outline"
                          className="border-emerald-400 text-emerald-900"
                        >
                          Manage Liquidity
                        </Button>
                      </Link>
                    </div>
                  </AlertDescription>
                </Alert>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

/** What the seed implies, so creators see the starting price they are setting. */
function SeedSummary({ form }: { form: LaunchpadFormState }) {
  const problem = seedingProblem(form);
  const pricing = impliedLaunchPricing(form);
  const symbol = form.tokenSymbol || "token";
  return (
    <div
      className={`rounded-lg border p-3 text-xs ${problem ? "border-amber-300 bg-amber-50 text-amber-800" : "border-gray-200 bg-gray-50 text-gray-600"}`}
    >
      {pricing ? (
        <p>
          Starting price {pricing.pricePerToken.toPrecision(3)} ETH per {symbol}. Whole supply
          valued at {pricing.supplyValueEth.toPrecision(3)} ETH. Pool holds about{" "}
          {pricing.poolEth.toPrecision(3)} ETH of value. Valuation is not depth: selling {symbol}{" "}
          worth 10% of the seeded ETH returns about 9% less than its spot value, before fees.
        </p>
      ) : (
        <p>Enter a supply and an ETH amount to see the starting price this seed sets.</p>
      )}
      {problem && <p className="mt-1 font-semibold">{problem}</p>}
    </div>
  );
}
