// src/pages/Arbitrage.tsx
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";

import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Bot,
  ChevronRight,
  Cpu,
  Download,
  ExternalLink,
  Flame,
  Globe,
  Layers,
  Loader2,
  Lock,
  type LucideIcon,
  Moon,
  Pause,
  Play,
  Radio,
  RefreshCw,
  ShieldCheck,
  Sliders,
  Sparkles,
  Terminal,
  Trash2,
  TrendingUp,
  Wallet,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import {
  type Address,
  createPublicClient,
  decodeAbiParameters,
  formatEther,
  formatUnits,
  type Hex,
  isAddress,
  parseEther,
  parseUnits,
  type PublicClient,
} from "viem";
import { arbitrum, base, mainnet } from "viem/chains";
import {
  useAccount,
  useBlockNumber,
  useGasPrice,
  usePublicClient,
  useSwitchChain,
  useWalletClient,
  useWriteContract,
} from "wagmi";

import { CeDeFiStudio } from "@/components/arbitrage/CeDeFiStudio";
import { LiveDeskTab } from "@/components/arbitrage/LiveDeskTab";
import { LoanSource } from "@/components/arbitrage/LoanSource";
import { PAIR_MATRIX_DATA, PairMatrix100 } from "@/components/arbitrage/PairMatrix100";
import { ProfitabilityForensicsPanel } from "@/components/arbitrage/ProfitabilityForensicsPanel";
import { RecentWinners } from "@/components/arbitrage/RecentWinners";
import {
  TriangularFlashPanel,
  type TriangularFlashQuote,
} from "@/components/arbitrage/TriangularFlashPanel";
import { LaunchpadNav } from "@/components/launchpad/LaunchpadNav";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ERC20_ABI } from "@/config/abis";
import {
  AAVE_V3_POOL_ARBITRUM,
  AAVE_V3_POOL_ETHEREUM,
  AERO_CL_FACTORY_ARBITRUM,
  AERO_CL_FACTORY_BASE,
  AERO_CL_SWAP_ROUTER,
  AERO_CL_TICK_SPACINGS,
  AERO_METAQUOTER,
  AERODROME_CL_FACTORY_BASE,
  AERODROME_CL_QUOTER_BASE,
  AERODROME_CL_ROUTER_BASE,
  AERODROME_CL_TICK_SPACINGS,
  ARBITRUM_USDC,
  ARBITRUM_WETH,
  ETHEREUM_USDC,
  ETHEREUM_WETH,
  MORPHO_FLASH_POOL_ARBITRUM,
  MORPHO_FLASH_POOL_BASE,
  MORPHO_FLASH_POOL_ETHEREUM,
  UNISWAP_V3_FACTORY_ARBITRUM,
  UNISWAP_V3_FACTORY_BASE,
  UNISWAP_V3_FACTORY_ETHEREUM,
  UNISWAP_V3_QUOTER_V2_ARBITRUM,
  UNISWAP_V3_QUOTER_V2_BASE,
  UNISWAP_V3_QUOTER_V2_ETHEREUM,
  UNISWAP_V3_ROUTER_ARBITRUM,
  UNISWAP_V3_ROUTER_BASE,
  UNISWAP_V3_ROUTER_ETHEREUM,
} from "@/config/contracts";
import { ARB_PRIVATE_API } from "@/config/crypto-arb";
import {
  ARBITRUM_FLASH_CANDIDATES,
  BASE_FLASH_CONNECTORS,
  ETHEREUM_FLASH_CANDIDATES,
  TRIANGULAR_CANDIDATES,
} from "@/config/triangular-candidates";
import { useCeFiArbStream } from "@/hooks/useCeFiArbStream";
import { isSavedAmount, isSavedFlag, useSavedSetting } from "@/hooks/useSavedSetting";
import {
  AiArbitrageBotEngine,
  type ArbitrageSessionStats,
  type BotConfig,
  type MarketSnapshot,
  recordArbitrageSubmission,
} from "@/lib/amm/ai-arbitrage-bot";
import {
  type BotQuoteVenues,
  type LiveBotQuotes,
  type TriangularCandidate,
  v3TriangularSwapCall,
} from "@/lib/amm/bot-market-snapshot";
import {
  quoteSpreadLeg,
  readSpreadLegFeeRate,
  SPREAD_LEG_SLIPPAGE_BPS,
  type SpreadLeg,
  spreadLegCall,
  spreadLegMinimum,
  spreadLegVenue,
  spreadModel,
  spreadModelSeed,
} from "@/lib/amm/cross-dex-legs";
import { liveSizedFlash, routeLabel } from "@/lib/amm/flash-preview";
import {
  type AtomicSpreadLoan,
  atomicSpreadSteps,
  feeCheckedFlashArgs,
  type FlashArbitrageArgs,
  liveAtomicSpread,
  spreadLeg2Input,
  spreadVenueLabel,
} from "@/lib/amm/flash-routes";
import { type FlashVenues } from "@/lib/amm/flash-search";
import {
  arbitrumCallFeeWei,
  baseProfitBudget,
  bufferedGasFee as buffered,
  type BuiltCall,
  exactCallFeeWei,
  feeCheckedCall,
  liveEthUsd,
  MEASURED_GAS_UNITS,
  screeningGasUsd,
} from "@/lib/amm/gas-cost";
import { type LoanPool, routerLoanPool } from "@/lib/amm/loan-pool";
import {
  buildProfitabilityReport,
  compareForensicSizes,
  fetchForensicScanContext,
  forensicPoolAddresses,
  type ProfitabilityReport,
  quoteClientAtBlock,
  recordForensicFullFee,
  recordForensicSimulation,
} from "@/lib/amm/profitability-forensics";
import { ShaggyDoggQuantAiEngine } from "@/lib/amm/quant-ai-engine";
import { screenSpotMatrix } from "@/lib/amm/spot-matrix-screen";
import { liveSizedSpread } from "@/lib/amm/spread-sizing";
import { CHAINLINK_FEEDS, checkTrade, gasProblem, type PriceFeeds } from "@/lib/amm/trade-guards";
import {
  loadTriangularSnapshot,
  scanTriangularWithContext,
  triangularQuoteEstimate,
  type TriangularSnapshot,
  triangularSnapshotFresh,
  walletFundedTriangularDefault,
} from "@/lib/amm/triangular-quote";
import { triangularRouteSymbols } from "@/lib/amm/triangular-search";
import { poolLabel, venueCycleSteps } from "@/lib/amm/venue-cycles";
import { createArbitrumReadTransport } from "@/lib/arbitrum-rpc";
import { fetchScannerSession, SCANNER_OWNER, SCANNER_SESSION_KEY } from "@/lib/arbScannerApi";
import { createBaseReadTransport } from "@/lib/base-rpc";
import { createEthereumReadTransport } from "@/lib/ethereum-rpc";
import { LAUNCHPAD_ARTIFACTS } from "@/lib/launchpad/artifacts";

// ────────────────────────────────────────────────────────────────────────────
// BASE MAINNET CANONICAL CONTRACTS & ASSETS
// ────────────────────────────────────────────────────────────────────────────
const BASE_CHAIN_ID = 8453;
const BASE_AERODROME_ROUTER: Address =
  (import.meta.env.VITE_AERODROME_ROUTER as Address) ||
  "0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43";
const BASE_AERODROME_FACTORY: Address =
  (import.meta.env.VITE_AERODROME_FACTORY as Address) ||
  "0x420DD381b31aEf6683db6B902084cB0FFECe40Da";
const BASE_AAVE_POOL: Address =
  (import.meta.env.VITE_AAVE_POOL_ADDRESS as Address) ||
  "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const DEFAULT_AAVE_BORROWER: Address = "0xa5b50037a8d2fda22805f750252268adaeb36480";
const DEPLOYED_ATOMIC_ROUTER: Address =
  (import.meta.env.VITE_ATOMIC_ROUTER_ADDRESS as Address) ||
  "0xdF77eBFB6e0468aE4e94b13Fc9881427B82178Fd";
// Spot-matrix signals need a USD quote (USD profit targets), so only these pairs can qualify.
const MATRIX_USD_PAIRS = PAIR_MATRIX_DATA.filter((pair) => pair.quoteAsset === "USD");
const MATRIX_USD_HURDLES = MATRIX_USD_PAIRS.map((pair) => parseFloat(pair.minNetEdgePct)).filter(
  Number.isFinite
);
function hurdleRange(hurdles: readonly number[]): string {
  if (!hurdles.length) return "no";
  const low = `${Math.min(...hurdles).toFixed(2)}%`;
  const high = `${Math.max(...hurdles).toFixed(2)}%`;
  return low === high ? low : `${low}–${high}`;
}
const MATRIX_HURDLE_RANGE = hurdleRange(MATRIX_USD_HURDLES);
const EXCHANGE_LABELS: Record<string, string> = {
  binanceus: "Binance.US",
  bitstamp: "Bitstamp",
  coinbase: "Coinbase",
  gemini: "Gemini",
  kraken: "Kraken",
  okx: "OKX",
};
/** Display names of the exchanges with at least one live book in the spot feed. */
function liveExchangeLabels(venues: ReadonlyArray<{ exchange: string; status: string }>): string[] {
  const ids = [...new Set(venues.filter((v) => v.status === "live").map((v) => v.exchange))];
  return ids.sort().map((id) => EXCHANGE_LABELS[id] ?? id);
}

// The auto-pilot starts a scan this often; a start is skipped while the previous scan still runs.
const AUTOPILOT_SCAN_INTERVAL_MS = 2800;
/** Spot-matrix result lines are throttled so the 91-line terminal keeps room for Base telemetry. */
const MATRIX_SUMMARY_INTERVAL_MS = 10_000;
const LEGACY_ATOMIC_ROUTERS = new Set([
  "0x936a3d52c3037848879f3641dfbc9132aae51bdf",
  "0x871fa00692b843ddda67b7cc2d4aecdd7047eab9",
  "0x70315019d12a11556c837970675cdc8fa54d186b",
]);
const DEFAULT_ATOMIC_ROUTER_KEY = "shaggy_dogg_atomic_router";
/** How long the Deploy button waits for an answer from the wallet before it frees itself. */
export const WALLET_ANSWER_MS = 90_000;

const BASE_ASSETS = {
  WETH: {
    address: "0x4200000000000000000000000000000000000006",
    decimals: 18,
    symbol: "WETH",
  },
  USDC: {
    address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    decimals: 6,
    symbol: "USDC",
  },
  DAI: {
    address: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb",
    decimals: 18,
    symbol: "DAI",
  },
} satisfies Record<string, { address: Address; decimals: number; symbol: string }>;

interface LiveTransactionRecord {
  id: string;
  txHash: string;
  type: "TRIANGULAR_ARB" | "CROSS_DEX_SPREAD" | "AAVE_FLASH_LOAN" | "AI_AUTO_PILOT";
  summary: string;
  timestamp: string;
  status: "SUBMITTED" | "CONFIRMED" | "REVERTED";
  explorerUrl: string;
}

interface BotTerminalLog {
  id: string;
  time: string;
  level: "info" | "success" | "warn" | "danger";
  message: string;
}

export interface ArbitragePageMeta {
  id: string;
  name: string;
  shortLabel: string;
  badge: string;
  badgeBg: string;
  gradient: string;
  icon: LucideIcon;
  category: string;
  subtitle: string;
  documentTitle: string;
}

const PAGE_META = {
  matrix: {
    id: "matrix",
    name: "Spot Arbitrage Pair Matrix",
    shortLabel: "Pair Matrix",
    badge: `${PAIR_MATRIX_DATA.length} Requested Spot Pairs`,
    badgeBg: "border-emerald-300 bg-emerald-100 text-emerald-800",
    gradient: "from-emerald-500 via-teal-600 to-cyan-600",
    icon: Sparkles,
    category: "Live Spot Multi-Exchange Scanner",
    subtitle:
      "Real-time fee-adjusted net edge & capital readiness cross-referenced against your live Kraken balances.",
    documentTitle: "📊 Pair Matrix | Shaggy Dogg Arbitrage",
  },
  cedefi: {
    id: "cedefi",
    name: "CeDeFi L2 Order Book Scanner",
    shortLabel: "CeDeFi L2 Books",
    badge: "CCXT Pro Live Order Books",
    badgeBg: "border-indigo-300 bg-indigo-100 text-indigo-800",
    gradient: "from-indigo-600 via-purple-600 to-pink-600",
    icon: Globe,
    category: "Institutional CeFi × Base Mainnet DEX",
    subtitle:
      "Streaming real Level-2 order books across Kraken, OKX, Coinbase, Bitstamp & Gemini with automated VWAP depth depletion and Base AMM execution.",
    documentTitle: "🌐 CeDeFi Scanner | Shaggy Dogg Arbitrage",
  },
  autopilot: {
    id: "autopilot",
    name: "AI Autonomous Arbitrage Auto-Pilot",
    shortLabel: "AI Auto-Pilot",
    badge: "Base Scanner Controls",
    badgeBg: "border-purple-300 bg-purple-100 text-purple-800",
    gradient: "from-purple-600 via-pink-600 to-rose-600",
    icon: Bot,
    category: "Autonomous Multi-Strategy MEV",
    subtitle:
      "Scans Base Mainnet AMM pools while this tab stays open and, with Auto-Submit on, sends only routes that pass the configured profit checks to your wallet for signing. Closing the tab stops it; reverted transactions can still cost gas.",
    documentTitle: "🤖 AI Auto-Pilot | Shaggy Dogg Arbitrage",
  },
  triangular: {
    id: "triangular",
    name: "3-Way Triangular Arbitrage Solver",
    shortLabel: "Triangular Arbs",
    badge: "Cyclical Multi-Hop",
    badgeBg: "border-purple-300 bg-purple-100 text-purple-800",
    gradient: "from-purple-600 via-indigo-600 to-blue-600",
    icon: TrendingUp,
    category: "Atomic 3-Hop Cyclical Swap",
    subtitle: `Base cycles through ${TRIANGULAR_CANDIDATES.length} middle assets in both directions, funded by an Aave flash loan or your own ETH.`,
    documentTitle: "📐 Triangular Arbitrage | Shaggy Dogg Arbitrage",
  },
  dualpool: {
    id: "dualpool",
    name: "Cross-DEX Spread Arbitrage Studio",
    shortLabel: "Cross-DEX Spreads",
    badge: "Aerodrome × Uniswap V3",
    badgeBg: "border-indigo-300 bg-indigo-100 text-indigo-800",
    gradient: "from-blue-600 via-indigo-600 to-purple-600",
    icon: Layers,
    category: "Dual-Pool AMM Dislocation",
    subtitle:
      "Simultaneous buy low on Aerodrome / sell high on Uniswap V3 (or vice versa) with net profit calculated after Base gas and VIP fees.",
    documentTitle: "⚡ Cross-DEX Spread | Shaggy Dogg Arbitrage",
  },
  flashloan: {
    id: "flashloan",
    name: "Aave V3 Flash Loan Execution Studio",
    shortLabel: "Flash Loans",
    badge: "0-Collateral Flash Loans",
    badgeBg: "border-amber-300 bg-amber-100 text-amber-900",
    gradient: "from-amber-500 via-orange-600 to-rose-600",
    icon: Zap,
    category: "Uncollateralized Atomic Debt",
    subtitle:
      "Borrow up to $500,000+ USDC or WETH with zero upfront collateral to execute atomic arbitrage on Base Mainnet.",
    documentTitle: "⚡ Flash Loans | Shaggy Dogg Arbitrage",
  },
  live: {
    id: "live",
    name: ARB_PRIVATE_API ? "Kraken ↔ Alpaca Live Desk" : "Live Market Desk",
    shortLabel: "Live Desk",
    badge: ARB_PRIVATE_API ? "Exchange accounts" : "Read-only",
    badgeBg: "border-rose-300 bg-rose-100 text-rose-800",
    gradient: "from-rose-600 via-red-600 to-orange-500",
    icon: Radio,
    category: ARB_PRIVATE_API ? "Live Cross-Venue Execution" : "Public market data",
    subtitle: ARB_PRIVATE_API
      ? "Live Kraken and Alpaca balances, account-tier fees, quote age and depth, expected net proceeds, and broker-reported fills, partial fills and remaining exposure."
      : "Compare BTC and ETH exchange quotes. For ETH, compare USDC-to-WETH routes on Base.",
    documentTitle: "🔴 Live Desk | Shaggy Dogg Arbitrage",
  },
  console: {
    id: "console",
    name: "Live Execution Console & Transaction Audit",
    shortLabel: "Audit Console",
    badge: "Live BaseScan Ledger",
    badgeBg: "border-rose-300 bg-rose-100 text-rose-800",
    gradient: "from-rose-600 via-pink-600 to-purple-600",
    icon: Activity,
    category: "On-Chain Ledger & Telemetry",
    subtitle:
      "Real-time cryptographic audit trail of on-chain transaction receipts, BaseScan block explorer telemetry, and daemon execution logs.",
    documentTitle: "💻 Transaction Console | Shaggy Dogg Arbitrage",
  },
};

// The Auto-Pilot prices its legs on exactly the routers and tokens its live handlers trade through.
const BOT_QUOTE_VENUES: BotQuoteVenues = {
  uniswapV3Quoter: UNISWAP_V3_QUOTER_V2_BASE,
  uniswapV3Router: UNISWAP_V3_ROUTER_BASE,
  aerodromeRouter: BASE_AERODROME_ROUTER,
  aerodromeFactory: BASE_AERODROME_FACTORY,
  aerodromeCl: {
    quoter: AERODROME_CL_QUOTER_BASE,
    router: AERODROME_CL_ROUTER_BASE,
    tickSpacings: AERODROME_CL_TICK_SPACINGS,
    factory: AERODROME_CL_FACTORY_BASE,
  },
  uniswapV3Factory: UNISWAP_V3_FACTORY_BASE,
  weth: BASE_ASSETS.WETH.address as Address,
  usdc: BASE_ASSETS.USDC.address as Address,
  candidates: TRIANGULAR_CANDIDATES,
};

// Base reads (quotes, and simulation when the wallet client is unavailable) independent of the wallet.
const BASE_QUOTE_CLIENT = createPublicClient({ chain: base, transport: createBaseReadTransport() });

// ── Flash Loans chains ──────────────────────────────────────────────────────────────────────
// The Flash Loans tab searches and dispatches on the chain picked in its panel. The Auto-Pilot and
// the other tabs stay on Base with BOT_QUOTE_VENUES; only the flash search adds Aero CL pools.
const ARBITRUM_CHAIN_ID = 42161;
const ARBITRUM_QUOTE_CLIENT = createPublicClient({
  chain: arbitrum,
  transport: createArbitrumReadTransport(),
});
const ETHEREUM_CHAIN_ID = 1;
const ETHEREUM_QUOTE_CLIENT = createPublicClient({
  chain: mainnet,
  transport: createEthereumReadTransport(),
});
/** Where a router deployed from this page on another chain is remembered (Base keeps its own key). */
const routerKey = (chainId: number) => `${DEFAULT_ATOMIC_ROUTER_KEY}:${chainId}`;
function storedRouter(chainId: number): string {
  const stored = localStorage.getItem(routerKey(chainId));
  return stored && isAddress(stored) ? stored : "";
}

const AERO_CL = {
  quoter: AERO_METAQUOTER,
  router: AERO_CL_SWAP_ROUTER,
  tickSpacings: AERO_CL_TICK_SPACINGS,
};

/** Where a setting on this page is kept in the browser. */
const savedKey = (name: string) => `shaggy_dogg_arbitrage:${name}`;
const isTriangularFunding = (value: unknown): value is TriangularFunding =>
  value === "FLASH" || value === "WALLET";
const isFlashAssetChoice = (value: unknown): value is string =>
  value === "USDC" || value === "WETH" || value === "DAI";

/** A flash-funded triangle the Auto-Pilot found: its middle asset and the most it may borrow. */
interface TriangleLoan {
  readonly mid: TriangularCandidate;
  readonly maxWeth: number;
}
type TriangularFunding = "FLASH" | "WALLET";

interface FlashChain {
  readonly id: number;
  readonly name: string;
  /** The venues the panel names, e.g. "Uniswap V3 and Aero". */
  readonly venueText: string;
  readonly venues: FlashVenues;
  readonly aavePool: Address;
  /** Lends without a fee to routers whose admin points them at it. */
  readonly morphoPool: Address;
  readonly client: Pick<
    PublicClient,
    | "getBalance"
    | "getBlockNumber"
    | "getCode"
    | "multicall"
    | "readContract"
    | "simulateContract"
    | "waitForTransactionReceipt"
  >;
  readonly explorer: string;
  readonly assets: Readonly<Record<"USDC" | "WETH", { address: Address; decimals: number }>>;
  readonly usdcLabel: string;
  readonly daiLabel: string;
  /** Shown while a search runs, when the chain's RPC makes it slow. */
  readonly searchNote?: string;
  /** Shown under Dispatch when sending on this chain needs extra care. */
  readonly dispatchNote?: string;
  readonly feeds: PriceFeeds;
  /** Exact fee in wei for a built call, by the chain's own fee model. */
  readonly feeWei: (account: Address, call: BuiltCall) => Promise<bigint>;
}

const BASE_FLASH_CHAIN: FlashChain = {
  id: BASE_CHAIN_ID,
  name: "Base",
  venueText: "Uniswap V3, Aero and Aerodrome",
  venues: {
    ...BOT_QUOTE_VENUES,
    aeroCl: { ...AERO_CL, factory: AERO_CL_FACTORY_BASE },
    connectors: BASE_FLASH_CONNECTORS,
  },
  aavePool: BASE_AAVE_POOL,
  morphoPool: MORPHO_FLASH_POOL_BASE,
  client: BASE_QUOTE_CLIENT,
  explorer: "https://basescan.org",
  assets: {
    USDC: { address: BASE_ASSETS.USDC.address as Address, decimals: BASE_ASSETS.USDC.decimals },
    WETH: { address: BASE_ASSETS.WETH.address as Address, decimals: BASE_ASSETS.WETH.decimals },
  },
  usdcLabel: "USDC (Base Canonical)",
  daiLabel: "DAI Stablecoin (not an Aave Base reserve)",
  feeds: CHAINLINK_FEEDS[8453],
  feeWei: (account, call) => exactCallFeeWei(BASE_QUOTE_CLIENT, account, call),
};

const ETHEREUM_FLASH_CHAIN: FlashChain = {
  id: ETHEREUM_CHAIN_ID,
  name: "Ethereum",
  venueText: "Uniswap V3",
  venues: {
    uniswapV3Quoter: UNISWAP_V3_QUOTER_V2_ETHEREUM,
    uniswapV3Router: UNISWAP_V3_ROUTER_ETHEREUM,
    uniswapV3Factory: UNISWAP_V3_FACTORY_ETHEREUM,
    weth: ETHEREUM_WETH,
    usdc: ETHEREUM_USDC,
    candidates: ETHEREUM_FLASH_CANDIDATES,
  },
  aavePool: AAVE_V3_POOL_ETHEREUM,
  morphoPool: MORPHO_FLASH_POOL_ETHEREUM,
  client: ETHEREUM_QUOTE_CLIENT,
  explorer: "https://etherscan.io",
  assets: {
    USDC: { address: ETHEREUM_USDC, decimals: 6 },
    WETH: { address: ETHEREUM_WETH, decimals: 18 },
  },
  usdcLabel: "USDC (native Ethereum)",
  daiLabel: "DAI Stablecoin (not supported by this search)",
  dispatchNote:
    "Ethereum trades sent through a normal wallet connection are public before they run, so others can copy them. Set your wallet's Ethereum RPC to a private one, such as Flashbots Protect (https://rpc.flashbots.net/fast), before dispatching.",
  feeds: CHAINLINK_FEEDS[1],
  // Gas used times the gas price: Ethereum has no separate data fee.
  feeWei: (account, call) => arbitrumCallFeeWei(ETHEREUM_QUOTE_CLIENT, account, call),
};

const ARBITRUM_FLASH_CHAIN: FlashChain = {
  id: ARBITRUM_CHAIN_ID,
  name: "Arbitrum",
  venueText: "Uniswap V3 and Aero",
  venues: {
    uniswapV3Quoter: UNISWAP_V3_QUOTER_V2_ARBITRUM,
    uniswapV3Router: UNISWAP_V3_ROUTER_ARBITRUM,
    uniswapV3Factory: UNISWAP_V3_FACTORY_ARBITRUM,
    aeroCl: { ...AERO_CL, factory: AERO_CL_FACTORY_ARBITRUM },
    weth: ARBITRUM_WETH,
    usdc: ARBITRUM_USDC,
    candidates: ARBITRUM_FLASH_CANDIDATES,
  },
  aavePool: AAVE_V3_POOL_ARBITRUM,
  morphoPool: MORPHO_FLASH_POOL_ARBITRUM,
  client: ARBITRUM_QUOTE_CLIENT,
  explorer: "https://arbiscan.io",
  assets: {
    USDC: { address: ARBITRUM_USDC, decimals: 6 },
    WETH: { address: ARBITRUM_WETH, decimals: 18 },
  },
  usdcLabel: "USDC (native Arbitrum)",
  daiLabel: "DAI Stablecoin (routes borrow USDC or WETH)",
  searchNote:
    "Arbitrum's public RPC rate-limits this search, so each pass takes about a minute; every quote is still read at one block.",
  feeds: CHAINLINK_FEEDS[42161],
  feeWei: (account, call) => arbitrumCallFeeWei(ARBITRUM_QUOTE_CLIENT, account, call),
};

const FLASH_CHAINS: readonly FlashChain[] = [
  BASE_FLASH_CHAIN,
  ARBITRUM_FLASH_CHAIN,
  ETHEREUM_FLASH_CHAIN,
];
/** What a flash router must be for a trade to go through it, borrowing from the pool it was priced on. */
const flashRouterOf = (address: Address, loan: LoanPool) => ({
  address,
  aavePool: loan.address,
  creationCode: LAUNCHPAD_ARTIFACTS.AtomicFlashArbitrageRouter.bytecode,
});
const flashChainById = (id: number): FlashChain =>
  FLASH_CHAINS.find((chain) => chain.id === id) ?? BASE_FLASH_CHAIN;
const maxBig = (a: bigint, b: bigint) => (a > b ? a : b);

export const ARBITRAGE_PAGE_META: typeof PAGE_META & Record<string, ArbitragePageMeta | undefined> =
  {
    ...PAGE_META,
    "cross-dex": PAGE_META.dualpool,
    "flash-loans": PAGE_META.flashloan,
  };

export const TAB_ALIASES: Record<string, string> = {
  matrix: "matrix",
  "100-pair-matrix": "matrix",
  pairs: "matrix",
  cedefi: "cedefi",
  "cedefi-scanner": "cedefi",
  "l2-books": "cedefi",
  autopilot: "autopilot",
  "ai-autopilot": "autopilot",
  bot: "autopilot",
  triangular: "triangular",
  "triangular-arbitrage": "triangular",
  "cross-dex": "dualpool",
  dualpool: "dualpool",
  spread: "dualpool",
  "flash-loans": "flashloan",
  flashloan: "flashloan",
  "flash-loan": "flashloan",
  flashloans: "flashloan",
  live: "live",
  "live-desk": "live",
  "kraken-alpaca": "live",
  console: "console",
  logs: "console",
  ledger: "console",
};

export const TAB_URL_PATHS: Record<string, string> = {
  matrix: "matrix",
  cedefi: "cedefi",
  autopilot: "autopilot",
  triangular: "triangular",
  dualpool: "cross-dex",
  flashloan: "flash-loans",
  live: "live-desk",
  console: "console",
};

export default function Arbitrage() {
  const scannerSession = useQuery({
    queryKey: SCANNER_SESSION_KEY,
    queryFn: ({ signal }) => fetchScannerSession(signal),
    retry: false,
    staleTime: 15_000,
  });
  const showPrivateScanner =
    !scannerSession.isError &&
    scannerSession.data?.address.toLowerCase() === SCANNER_OWNER &&
    scannerSession.data.expiresAt > Date.now();
  // ── Web3 Connection ───────────────────────────────────────────────────────
  const { address, isConnected, chainId } = useAccount();
  const { switchChain, isPending: isSwitchingChain } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const publicClient = usePublicClient();
  const { data: walletClient } = useWalletClient();
  const { data: blockNumber } = useBlockNumber({ chainId: BASE_CHAIN_ID, watch: true });
  const { data: gasPriceData } = useGasPrice({
    chainId: BASE_CHAIN_ID,
    query: { refetchInterval: 10_000 },
  });

  const isBaseNetwork = chainId === BASE_CHAIN_ID;
  const gasPriceGwei =
    gasPriceData !== undefined ? Number((Number(gasPriceData) / 1e9).toFixed(4)) : 0.005;

  // ── Global Execution Mode (Live Unrestricted vs Sandbox) ──────────────────
  const [isLiveMode, setIsLiveMode] = useState<boolean>(true);
  const [txHistory, setTxHistory] = useState<LiveTransactionRecord[]>([]);

  // ── URL Path Routing & Sub-Page State Synchronization ───────────────────
  const { tab: routeTab, symbol: routeSymbol } = useParams<{ tab?: string; symbol?: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();

  const basePath = location.pathname.startsWith("/launchpad/arbitrage")
    ? "/launchpad/arbitrage"
    : "/arbitrage";

  // Resolve canonical tab from route param or fallback to search param or default "matrix"
  const rawTab = routeTab || searchParams.get("tab") || "matrix";
  const canonicalTab = TAB_ALIASES[rawTab.toLowerCase()] || "matrix";

  // Resolve canonical symbol from route param (e.g. "ETH-USDC" -> "ETH/USDC") or fallback to search param or default "ETH/USD"
  const rawSymbol = routeSymbol || searchParams.get("symbol");
  const cleanSymbol = rawSymbol ? rawSymbol.replace("-", "/").toUpperCase() : "ETH/USD";

  // The route is the source of truth for both the visible tab and selected pair.
  const activeArbitrageTab = canonicalTab;
  const selectedMatrixSymbol = cleanSymbol;

  // Auto-normalize bare /arbitrage or /launchpad/arbitrage to /arbitrage/matrix
  useEffect(() => {
    if (location.pathname === "/arbitrage" || location.pathname === "/arbitrage/") {
      navigate("/arbitrage/matrix", { replace: true });
    } else if (
      location.pathname === "/launchpad/arbitrage" ||
      location.pathname === "/launchpad/arbitrage/"
    ) {
      navigate("/launchpad/arbitrage/matrix", { replace: true });
    } else if (routeTab && !TAB_ALIASES[routeTab.toLowerCase()]) {
      // Unknown tab: send it to the matrix URL instead of rendering the matrix under a bogus path.
      navigate(`${basePath}/matrix`, { replace: true });
    }
  }, [location.pathname, navigate, routeTab, basePath]);

  // Tab navigation updates the real URL path (e.g. /arbitrage/matrix, /arbitrage/cedefi/ETH-USDC)
  const handleTabChange = useCallback(
    (newTab: string) => {
      const canonical = TAB_ALIASES[newTab] || newTab;
      const urlSegment = TAB_URL_PATHS[canonical] || canonical;
      if (canonical === "cedefi") {
        const symbolSlug = (selectedMatrixSymbol || "ETH/USD").replace("/", "-");
        navigate(`${basePath}/${urlSegment}/${symbolSlug}`);
      } else {
        navigate(`${basePath}/${urlSegment}`);
      }
    },
    [basePath, navigate, selectedMatrixSymbol]
  );

  // Sync when symbol changes
  const handleSelectSymbol = useCallback(
    (symbol: string) => {
      const symbolSlug = symbol.replace("/", "-");
      navigate(`${basePath}/cedefi/${symbolSlug}`);
    },
    [basePath, navigate]
  );

  // When clicking "Load Pair" on any row in the Matrix
  const handleSelectPairFromMatrix = useCallback(
    (symbol: string) => {
      const symbolSlug = symbol.replace("/", "-");
      navigate(`${basePath}/cedefi/${symbolSlug}`);
      window.scrollTo({ top: 0, behavior: "smooth" });
      toast.success(`Loaded ${symbol} into CeDeFi L2 Scanner`);
    },
    [basePath, navigate]
  );

  const handleBackToMatrix = useCallback(() => {
    navigate(`${basePath}/matrix`);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [basePath, navigate]);

  // Sync document.title
  useEffect(() => {
    if (activeArbitrageTab === "live") return; // Layout owns the pair-specific desk title.
    const meta = ARBITRAGE_PAGE_META[activeArbitrageTab] || ARBITRAGE_PAGE_META.matrix;
    if (activeArbitrageTab === "cedefi") {
      document.title = `🌐 CeDeFi: ${selectedMatrixSymbol} | Shaggy Dogg Arbitrage`;
    } else {
      document.title = meta.documentTitle;
    }
  }, [activeArbitrageTab, selectedMatrixSymbol]);

  // ── Auto-Dispatch Locks & Terminal Logs State (Hoisted for Execution Safety) ─
  // Never saved: sending trades to the wallet is a fresh choice on every visit.
  const [autoSubmitTrades, setAutoSubmitTrades] = useState<boolean>(false);
  const isAutoDispatchingRef = useRef<boolean>(false);
  const lastDispatchTimeRef = useRef<number>(0);
  // Paper alerts keep their own clock so they never hold back a real Base dispatch's cooldown.
  const lastSleepAlertTimeRef = useRef<number>(0);
  const lastMatrixSummaryTimeRef = useRef<number>(0);

  const [terminalLogs, setTerminalLogs] = useState<BotTerminalLog[]>([
    {
      id: "log-init-1",
      time: new Date().toLocaleTimeString(),
      level: "info",
      message: "AI Auto-Pilot Engine initialized. Anti-Loss structural guards active.",
    },
    {
      id: "log-init-2",
      time: new Date().toLocaleTimeString(),
      level: "info",
      message: "Connected to Base L2 RPC. Ready to start autonomous liquidity scanning.",
    },
  ]);

  const [forensicReports, setForensicReports] = useState<ProfitabilityReport[]>([]);
  const updateForensicSimulation = useCallback(
    (quote: LiveBotQuotes, status: "PASSED" | "REVERTED", output?: bigint) => {
      setForensicReports((previous) =>
        previous.map((report) =>
          report.id === `tri-${quote.quotedAtMs}`
            ? recordForensicSimulation(report, status, output)
            : report
        )
      );
    },
    []
  );

  const updateForensicFullFee = useCallback((quote: LiveBotQuotes, feeWei: bigint) => {
    setForensicReports((previous) =>
      previous.map((report) =>
        report.id === `tri-${quote.quotedAtMs}` ? recordForensicFullFee(report, feeWei) : report
      )
    );
  }, []);

  const terminalEndRef = useRef<HTMLDivElement>(null);

  const addTerminalLog = useCallback((level: BotTerminalLog["level"], message: string) => {
    const newLog: BotTerminalLog = {
      id: `log-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      time: new Date().toLocaleTimeString(),
      level,
      message,
    };
    setTerminalLogs((prev) => [...prev.slice(-90), newLog]);
  }, []);

  // ──────────────────────────────────────────────────────────────────────────
  // Minimum profit (USD) every route must clear after pool fees, Aave's fee and gas.
  const [minNetProfitTarget, setMinNetProfitTarget] = useSavedSetting(
    savedKey("min-profit"),
    5.0,
    isSavedAmount
  );

  // ──────────────────────────────────────────────────────────────────────────
  // TAB 1: Triangular Arbitrage State & Execution
  // ──────────────────────────────────────────────────────────────────────────
  // Who pays for this tab's trade. Kept apart from the Auto-Pilot's own funding setting.
  const [triTabFunding, setTriTabFunding] = useSavedSetting<TriangularFunding>(
    savedKey("triangular-tab-funding"),
    "FLASH",
    isTriangularFunding
  );
  const [triTabMaxBorrow, setTriTabMaxBorrow] = useSavedSetting(
    savedKey("triangular-tab-maximum"),
    256,
    isSavedAmount
  );
  const triTabBorrows = activeArbitrageTab === "triangular" && triTabFunding === "FLASH";
  const [customBorrowerAddress, setCustomBorrowerAddress] = useState<string>(() => {
    const stored = localStorage.getItem(DEFAULT_ATOMIC_ROUTER_KEY);
    if (!stored || !isAddress(stored) || LEGACY_ATOMIC_ROUTERS.has(stored.toLowerCase())) {
      return DEPLOYED_ATOMIC_ROUTER;
    }
    return stored;
  });
  const triFlashQuote = useQuery({
    queryKey: ["triangular-flash-quote", triTabMaxBorrow, customBorrowerAddress],
    enabled: triTabBorrows && Number.isFinite(triTabMaxBorrow) && triTabMaxBorrow > 0,
    refetchInterval: 20_000,
    queryFn: async (): Promise<TriangularFlashQuote> => {
      const { client, venues } = BASE_FLASH_CHAIN;
      const [block, loan] = await Promise.all([
        client.getBlockNumber(),
        routerLoanPool(client, customBorrowerAddress, BASE_FLASH_CHAIN),
      ]);
      const [preview, ethUsd] = await Promise.all([
        liveSizedFlash(
          quoteClientAtBlock(client, block),
          venues,
          loan.address,
          "WETH",
          parseEther(triTabMaxBorrow.toString()),
          true
        ),
        liveEthUsd(client, venues.uniswapV3Quoter, venues.weth, venues.usdc).catch(() => null),
      ]);
      return { ...preview, block, lender: loan.lender, ethUsd: ethUsd || null };
    },
  });
  const [triInitialWeth, setTriInitialWeth] = useState<number>(1.0);
  const [triAutoSize, setTriAutoSize] = useState(true);
  const [triWethUsdcPrice, setTriWethUsdcPrice] = useState<number>(3450.0);
  const [triUsdcMidRate, setTriUsdcMidRate] = useState<number>(1.002);
  const [triMidWethRate, setTriMidWethRate] = useState<number>(1 / 3445.0);
  // Which candidate the live scan actually picked this tick; drives the dynamic "Leg 2/3" labels.
  const [triMidSymbol, setTriMidSymbol] = useState<string>("cbBTC");
  const [triDirection, setTriDirection] = useState("WETH_USDC_MID_WETH");
  const [triModelEthUsd, setTriModelEthUsd] = useState(3450);
  const triSymbols =
    triDirection === "WETH_MID_USDC_WETH"
      ? ["WETH", triMidSymbol, "USDC", "WETH"]
      : ["WETH", "USDC", triMidSymbol, "WETH"];
  // Editing a rate explicitly switches from executable live pricing to a separate model.
  const { data: triNativeBalance } = useQuery({
    queryKey: ["triangular-native-balance", address],
    queryFn: () => BASE_QUOTE_CLIENT.getBalance({ address: address! }),
    enabled: isConnected && isBaseNetwork && !!address,
    refetchInterval: 10000,
  });
  const [triModeled, setTriModeled] = useState(false);
  const [triRefresh, setTriRefresh] = useState(0);
  const [triNow, setTriNow] = useState(Date.now());
  const [triQuote, setTriQuote] = useState<
    { status: "loading" | "unavailable" } | { status: "ready"; snapshot: TriangularSnapshot }
  >({ status: "loading" });
  const triLiveSnapshot =
    !triModeled &&
    triQuote.status === "ready" &&
    triangularSnapshotFresh(triQuote.snapshot, triInitialWeth, Math.max(triNow, Date.now()))
      ? triQuote.snapshot
      : null;
  useEffect(() => {
    if (activeArbitrageTab !== "triangular" || triTabFunding !== "WALLET" || triModeled) return;
    let cancelled = false,
      pending = false;
    setTriQuote({ status: "loading" });
    const refresh = async () => {
      if (pending || cancelled) return;
      pending = true;
      try {
        const snapshot = await loadTriangularSnapshot(
          BASE_QUOTE_CLIENT,
          BASE_AAVE_POOL,
          BOT_QUOTE_VENUES,
          triInitialWeth,
          { balanceWei: triNativeBalance }
        );
        if (cancelled) return;
        setTriNow(Date.now());
        setTriQuote({ status: "ready", snapshot });
        const rates = snapshot.quote.legRates ?? [
          snapshot.quote.wethUsdcPrice,
          snapshot.quote.usdcMidRate,
          snapshot.quote.midWethRate,
        ];
        setTriWethUsdcPrice(rates[0]);
        setTriUsdcMidRate(rates[1]);
        setTriMidWethRate(rates[2]);
        setTriDirection(snapshot.quote.diagnostics?.direction ?? "WETH_USDC_MID_WETH");
        setTriModelEthUsd(snapshot.context.ethUsd);
        setTriMidSymbol(snapshot.quote.midAsset.symbol);
      } catch {
        if (!cancelled) setTriQuote({ status: "unavailable" });
      } finally {
        pending = false;
      }
    };
    const debounce = setTimeout(() => void refresh(), 250);
    const poll = setInterval(() => void refresh(), 10000);
    const clock = setInterval(() => setTriNow(Date.now()), 1000);
    return () => {
      cancelled = true;
      clearTimeout(debounce);
      clearInterval(poll);
      clearInterval(clock);
    };
  }, [activeArbitrageTab, triTabFunding, triInitialWeth, triModeled, triRefresh, triNativeBalance]);
  const triFeeBps = 30; // 0.30%, assumed per hop only when modeling rates you typed in yourself
  const [triSlippageBps, setTriSlippageBps] = useState<number>(50); // 0.50%
  const [isExecutingTri, setIsExecutingTri] = useState<boolean>(false);

  const triWalletDefault =
    typeof triNativeBalance === "bigint"
      ? walletFundedTriangularDefault(triNativeBalance, gasPriceData ?? 6000000n)
      : null;
  const triDefaultWei = triWalletDefault?.amountWei;
  useEffect(() => {
    if (
      !triAutoSize ||
      isExecutingTri ||
      !isConnected ||
      !isBaseNetwork ||
      triDefaultWei === undefined
    )
      return;
    setTriInitialWeth(Number(formatEther(triDefaultWei)));
  }, [triAutoSize, isExecutingTri, isConnected, isBaseNetwork, triDefaultWei]);
  const triUnderfunded =
    typeof triNativeBalance === "bigint" &&
    Number(formatEther(triNativeBalance)) <= (triLiveSnapshot?.quote.tradeWeth ?? triInitialWeth);
  const triangularResult = useMemo(() => {
    try {
      if (!triModeled) return triLiveSnapshot ? triangularQuoteEstimate(triLiveSnapshot) : null;
      if (
        ![triInitialWeth, triWethUsdcPrice, triUsdcMidRate, triMidWethRate].every(
          (x) => Number.isFinite(x) && x > 0
        )
      )
        return null;
      return ShaggyDoggQuantAiEngine.calculateCrossDexTriangularArbitrage({
        initialWeth: triInitialWeth,
        wethUsdcPrice: triWethUsdcPrice,
        usdcMidRate: triUsdcMidRate,
        midWethRate: triMidWethRate,
        midSymbol: triMidSymbol,
        poolFeeBps: triFeeBps,
        gasCostUsd: 0.08,
        valuationEthUsd: triModelEthUsd,
      });
    } catch {
      return null;
    }
  }, [
    triInitialWeth,
    triWethUsdcPrice,
    triUsdcMidRate,
    triMidWethRate,
    triMidSymbol,
    triModeled,
    triModelEthUsd,
    triLiveSnapshot,
  ]);

  /** Reprice the entered size on one block before constructing the exact wallet request. */
  const handleExecuteLiveTriangular = useCallback(
    async (maySubmit?: () => boolean) => {
      if (maySubmit && !maySubmit()) return;
      if (!isConnected || !address) {
        toast.error("Please connect your Web3 wallet to execute live triangular arbitrage.");
        return;
      }
      if (!isBaseNetwork) {
        toast.error("Please switch your wallet to Base Mainnet (Chain ID 8453).");
        if (switchChain) switchChain({ chainId: BASE_CHAIN_ID });
        return;
      }
      if (
        !Number.isFinite(triInitialWeth) ||
        triInitialWeth <= 0 ||
        !Number.isInteger(triSlippageBps) ||
        triSlippageBps < 0 ||
        triSlippageBps > 10000
      ) {
        toast.error("Enter a positive finite ETH amount and integer slippage from 0 to 10000 bps.");
        return;
      }

      setIsExecutingTri(true);
      isAutoDispatchingRef.current = true;
      const toastId = toast.loading("Checking fresh triangular route and network fees...");

      try {
        const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
        const guardCheck = checkTrade(BASE_QUOTE_CLIENT, BASE_FLASH_CHAIN.feeds, address);
        const balance = await BASE_QUOTE_CLIENT.getBalance({ address });
        const snapshot = await loadTriangularSnapshot(
          BASE_QUOTE_CLIENT,
          BASE_AAVE_POOL,
          BOT_QUOTE_VENUES,
          triInitialWeth,
          { balanceWei: balance }
        );
        const { context, quote } = snapshot;
        const amountIn = quote.intermediateAmounts[0];
        if (balance <= amountIn) {
          toast.error("Insufficient native ETH for the entered capital plus gas.", { id: toastId });
          return;
        }
        const route = quote.triangularPath;
        const quotedOut = quote.triangularTerminalWei;
        const targetWei = maxBig(
          1n,
          baseProfitBudget("WETH", minNetProfitTarget, context.ethUsd).target
        );
        const gasPriceWei = context.gasPriceWei;
        const screenFeeWei = buffered(MEASURED_GAS_UNITS.triangular * gasPriceWei);
        // Never accept less than the input + profit target + gas: a slippage-only minimum can sit
        // below the input and let a thin edge turn into a loss.
        const floorWei = amountIn + targetWei + screenFeeWei;
        if (quotedOut < floorWei) {
          addTerminalLog(
            "warn",
            `🛡️ [HELD] Quoted return ${formatUnits(quotedOut, 18)} WETH is below input + $${minNetProfitTarget} target + gas (${formatUnits(floorWei, 18)} WETH). Nothing sent.`
          );
          toast.error("Not profitable after target and gas", {
            id: toastId,
            description: "Nothing was sent.",
          });
          return;
        }
        const slippageMin = (quotedOut * BigInt(10_000 - triSlippageBps)) / 10_000n;
        let fullCallFeeWei: bigint | undefined;
        const call = await feeCheckedCall(
          (minimumOut) =>
            v3TriangularSwapCall(
              BOT_QUOTE_VENUES.uniswapV3Router,
              route,
              amountIn,
              minimumOut,
              address,
              deadline
            ),
          async (candidate) => {
            const fee = await exactCallFeeWei(BASE_QUOTE_CLIENT, address, candidate);
            fullCallFeeWei = fee;
            return fee;
          },
          maxBig(slippageMin, floorWei),
          amountIn + targetWei,
          quotedOut
        ).catch(() => null);
        if (!call) {
          addTerminalLog(
            "warn",
            `[HELD] Could not verify that the quoted return covers the $${minNetProfitTarget} target and buffered L2 and L1 fees.`
          );
          toast.error("Could not verify profit after network fees", { id: toastId });
          return;
        }

        if (fullCallFeeWei !== undefined) {
          updateForensicFullFee(quote, fullCallFeeWei);
          const latestBalance = await BASE_QUOTE_CLIENT.getBalance({ address });
          if (latestBalance < amountIn + buffered(fullCallFeeWei)) {
            toast.error("Insufficient native ETH for capital plus buffered network fees.", {
              id: toastId,
            });
            return;
          }
        }

        const canonical = await BASE_QUOTE_CLIENT.getBlock({ blockNumber: context.blockNumber });
        if (
          canonical.hash !== context.blockHash ||
          !triangularSnapshotFresh(snapshot, triInitialWeth)
        ) {
          toast.error("Triangular quote changed or expired; refresh required.", { id: toastId });
          return;
        }
        const { hold } = await guardCheck;
        if (hold) {
          addTerminalLog("warn", `🛡️ [SAFETY CHECK HELD] ${hold} Nothing sent.`);
          toast.error("Safety check held the trade", { id: toastId, description: hold });
          return;
        }
        // Pre-Flight Simulation (eth_call): required; the simulated request is what gets signed.
        let request;
        try {
          const simulation = await (publicClient ?? BASE_QUOTE_CLIENT).simulateContract({
            ...call,
            account: address,
          });
          request = simulation.request;
          const encodedOutput = (simulation.result as readonly Hex[] | undefined)?.[0];
          const simulatedOutput = encodedOutput
            ? decodeAbiParameters([{ type: "uint256" }], encodedOutput)[0]
            : undefined;
          updateForensicSimulation(quote, "PASSED", simulatedOutput);
        } catch (simErr: unknown) {
          updateForensicSimulation(quote, "REVERTED");
          const revertReason =
            (simErr as { shortMessage?: string })?.shortMessage ||
            (simErr as Error)?.message ||
            "Triangular route reverted";
          addTerminalLog(
            "danger",
            `🛡️ [PRE-FLIGHT SIMULATION HELD] ${revertReason}. Prevented execution: pool liquidity cannot deliver min output. $0 gas spent.`
          );
          toast.error("Pre-Flight Simulation Reverted", {
            id: toastId,
            description: `On-chain simulation reverted: ${revertReason}. Wallet protected from failed gas fee.`,
          });
          return;
        }

        if (!triangularSnapshotFresh(snapshot, triInitialWeth) || (maySubmit && !maySubmit())) {
          toast.dismiss(toastId);
          addTerminalLog(
            "warn",
            "[DISPATCH HELD] Auto-Pilot stopped or settings changed before wallet signing."
          );
          return;
        }
        const hash = await writeContractAsync(request);

        toast.success("Live Triangular Arbitrage submitted!", {
          id: toastId,
          description: `Tx: ${hash.substring(0, 10)}...${hash.substring(hash.length - 8)}`,
        });

        const newTx: LiveTransactionRecord = {
          id: `tx-${Date.now()}`,
          txHash: hash,
          type: "TRIANGULAR_ARB",
          summary: `Cyclic swap ${quote.tradeWeth} ETH: ${triangularRouteSymbols(quote).join(" → ")} (Uniswap V3 ${route.fees
            .map((fee) => `${fee / 10_000}%`)
            .join("/")})`,
          timestamp: new Date().toLocaleTimeString(),
          status: "SUBMITTED",
          explorerUrl: `https://basescan.org/tx/${hash}`,
        };
        setTxHistory((prev) => [newTx, ...prev]);

        if (publicClient) {
          publicClient
            .waitForTransactionReceipt({ hash })
            .then((receipt) => {
              setTxHistory((prev) =>
                prev.map((t) =>
                  t.txHash === hash
                    ? {
                        ...t,
                        status: receipt.status === "success" ? "CONFIRMED" : "REVERTED",
                      }
                    : t
                )
              );
              if (receipt.status === "success") {
                toast.success("Triangular Arbitrage Confirmed on Base!", {
                  description: `Gas Used: ${receipt.gasUsed.toString()}`,
                });
              } else {
                toast.error("Transaction reverted on-chain.");
              }
            })
            .catch(() => {});
        }
        return hash;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Live execution failed";
        const isUserReject =
          msg.toLowerCase().includes("user rejected") ||
          msg.toLowerCase().includes("rejected") ||
          msg.toLowerCase().includes("action_rejected") ||
          (err as { code?: number })?.code === 4001;

        if (isUserReject) {
          setAutoSubmitTrades(false);
          addTerminalLog(
            "warn",
            "🛑 [AUTO-DISPATCH] Transaction signature rejected in wallet. 'Auto-Submit to Wallet' turned OFF for your protection."
          );
          toast.info("Auto-Submit disabled after wallet cancellation.");
        } else {
          toast.error("Execution error", { id: toastId, description: msg });
        }
      } finally {
        setIsExecutingTri(false);
        isAutoDispatchingRef.current = false;
        lastDispatchTimeRef.current = Date.now();
      }
      return;
    },
    [
      isConnected,
      address,
      isBaseNetwork,
      triInitialWeth,
      triSlippageBps,
      minNetProfitTarget,
      switchChain,
      writeContractAsync,
      publicClient,
      addTerminalLog,
      updateForensicSimulation,
      updateForensicFullFee,
    ]
  );

  // ──────────────────────────────────────────────────────────────────────────
  // TAB 2: Cross-DEX Spreads State & Execution
  // ──────────────────────────────────────────────────────────────────────────
  const [dualPoolAPrice, setDualPoolAPrice] = useState<number>(3450.0);
  const [dualPoolBPrice, setDualPoolBPrice] = useState<number>(3472.0);
  const [dualUnits, setDualUnits] = useState<number>(2.0);
  // Live atomic quote for the size on screen: the pools the atomic button and both single-swap
  // buttons trade. Read at one block and refreshed every 20 s while the tab is open.
  const [atomicRoute, setAtomicRoute] = useState<
    | { status: "loading" }
    | { status: "none" }
    | {
        status: "ready";
        quote: AtomicSpreadLoan;
        lender: LoanPool["lender"];
        quotedAt: number;
        block: bigint;
      }
  >({ status: "loading" });
  const isCrossDexTab = activeArbitrageTab === "dualpool";
  useEffect(() => {
    if (!isCrossDexTab) return; // quote only while the panel is on screen
    if (!Number.isFinite(dualUnits) || dualUnits <= 0) {
      setAtomicRoute({ status: "none" });
      return;
    }
    let cancelled = false;
    setAtomicRoute({ status: "loading" });
    const principal = parseEther(dualUnits.toString());
    const quoteNow = async () => {
      try {
        const [block, loan] = await Promise.all([
          BASE_QUOTE_CLIENT.getBlockNumber(),
          routerLoanPool(BASE_QUOTE_CLIENT, customBorrowerAddress, BASE_FLASH_CHAIN),
        ]);
        const quote = await liveAtomicSpread(
          quoteClientAtBlock(BASE_QUOTE_CLIENT, block),
          BOT_QUOTE_VENUES,
          loan.address,
          principal
        );
        if (!cancelled)
          setAtomicRoute(
            quote
              ? { status: "ready", quote, lender: loan.lender, quotedAt: Date.now(), block }
              : { status: "none" }
          );
      } catch {
        if (!cancelled) setAtomicRoute({ status: "none" });
      }
    };
    const timer = setTimeout(() => void quoteNow(), 400);
    const refresh = setInterval(() => void quoteNow(), 20_000);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      clearInterval(refresh);
    };
  }, [dualUnits, isCrossDexTab]);

  // The what-if model starts from the live round trip: the sell pool's price is what selling the
  // units receives there, the buy pool's what buying them back costs there, each before its live
  // pool fee. It is refilled whenever the trade size or the quoted pools change (direction, Uniswap
  // fee tier, Aerodrome pool); typed prices are kept while both stay the same.
  const [liveRatesStatus, setLiveRatesStatus] = useState<"loading" | "live" | "unavailable">(
    "loading"
  );
  const [dualFeeRates, setDualFeeRates] = useState({ uniswap: 0.003, aerodrome: 0.003 });
  const modelSeededForRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isCrossDexTab) {
      modelSeededForRef.current = null;
      return;
    }
    if (atomicRoute.status === "none" && modelSeededForRef.current === null) {
      setLiveRatesStatus("unavailable");
      return;
    }
    if (atomicRoute.status !== "ready") return;
    const { principal, sellVenue, buyVenue, uniswapFee, aerodromeTickSpacing } = atomicRoute.quote;
    const key = [
      formatEther(principal),
      sellVenue,
      buyVenue,
      uniswapFee,
      aerodromeTickSpacing ?? "",
    ].join("|");
    if (modelSeededForRef.current === key) return;
    modelSeededForRef.current = key;
    const { quote, block } = atomicRoute;
    let cancelled = false;
    const pinned = quoteClientAtBlock(BASE_QUOTE_CLIENT, block);
    Promise.all([
      readSpreadLegFeeRate(pinned, BOT_QUOTE_VENUES, quote, "SELL"),
      readSpreadLegFeeRate(pinned, BOT_QUOTE_VENUES, quote, "BUY"),
    ])
      .then(([sellFee, buyFee]) => {
        if (cancelled) return;
        const seed =
          sellFee === null || buyFee === null ? null : spreadModelSeed(quote, sellFee, buyFee);
        if (!seed) {
          modelSeededForRef.current = null;
          setLiveRatesStatus("unavailable");
          return;
        }
        setDualPoolAPrice(seed.uniswapPrice);
        setDualPoolBPrice(seed.aerodromePrice);
        setDualFeeRates({ uniswap: seed.uniswapFeeRate, aerodrome: seed.aerodromeFeeRate });
        setLiveRatesStatus("live");
      })
      .catch(() => {
        if (!cancelled) {
          modelSeededForRef.current = null;
          setLiveRatesStatus("unavailable");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [atomicRoute, isCrossDexTab]);
  const modelSellsOnUniswap =
    atomicRoute.status === "ready" ? atomicRoute.quote.sellVenue === "UNISWAP" : null;
  const dualPoolResult = useMemo(
    () =>
      modelSellsOnUniswap === null
        ? null
        : spreadModel(
            {
              uniswapPrice: dualPoolAPrice,
              aerodromePrice: dualPoolBPrice,
              uniswapFeeRate: dualFeeRates.uniswap,
              aerodromeFeeRate: dualFeeRates.aerodrome,
            },
            modelSellsOnUniswap,
            dualUnits
          ),
    [dualPoolAPrice, dualPoolBPrice, dualUnits, dualFeeRates, modelSellsOnUniswap]
  );
  const [isExecutingSpread, setIsExecutingSpread] = useState<boolean>(false);

  const handleExecuteLiveSpreadLeg = useCallback(
    async (leg: SpreadLeg) => {
      if (!isConnected || !address) {
        toast.error("Please connect your Web3 wallet.");
        return;
      }
      if (!isBaseNetwork) {
        toast.error("Please switch to Base Mainnet.");
        if (switchChain) switchChain({ chainId: BASE_CHAIN_ID });
        return;
      }
      if (atomicRoute.status !== "ready" || !Number.isFinite(dualUnits) || dualUnits <= 0) {
        toast.error("No live quote yet", { description: "Nothing was sent." });
        return;
      }
      const route = atomicRoute.quote;
      const venueName = spreadVenueLabel(spreadLegVenue(route, leg), route);

      setIsExecutingSpread(true);
      isAutoDispatchingRef.current = true;
      const toastId = toast.loading(
        `${leg === "SELL" ? "Selling ETH" : "Buying ETH"} on ${venueName} (Base)...`
      );
      const held = (reason: string) => {
        addTerminalLog("danger", `🛡️ [HELD] ${reason} Nothing sent.`);
        toast.error("Nothing was sent", { id: toastId, description: reason });
      };

      try {
        // Fresh quote of this exact pool at one block: it sets the input and the minimum out.
        const units = parseEther(dualUnits.toString());
        const block = await BASE_QUOTE_CLIENT.getBlockNumber();
        const pinned = quoteClientAtBlock(BASE_QUOTE_CLIENT, block);
        // Leg 2 spends what selling the units on the leg-1 pool returns now, less the atomic
        // route's small buffer.
        const sold =
          leg === "BUY"
            ? await quoteSpreadLeg(pinned, BOT_QUOTE_VENUES, route, "SELL", units)
            : null;
        const amountIn = leg === "SELL" ? units : sold === null ? null : spreadLeg2Input(sold);
        const quoted =
          amountIn === null
            ? null
            : await quoteSpreadLeg(pinned, BOT_QUOTE_VENUES, route, leg, amountIn);
        if (amountIn === null || quoted === null) {
          held(`No live quote on ${venueName} at block #${block}.`);
          return;
        }
        const minimumOut = spreadLegMinimum(quoted);
        const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
        const call = spreadLegCall(
          BOT_QUOTE_VENUES,
          route,
          leg,
          amountIn,
          minimumOut,
          address,
          deadline
        );
        const inText =
          leg === "SELL" ? `${formatEther(amountIn)} ETH` : `${formatUnits(amountIn, 6)} USDC`;
        const outText =
          leg === "SELL" ? `${formatUnits(minimumOut, 6)} USDC` : `${formatEther(minimumOut)} ETH`;
        addTerminalLog(
          "info",
          `📈 [CROSS-DEX LEG] ${inText} on ${venueName} at block #${block}; minimum out ${outText} (quote less ${Number(SPREAD_LEG_SLIPPAGE_BPS) / 100}%).`
        );

        // Pre-flight simulation (eth_call), on the Base read client if the wallet's is unavailable.
        const simClient = publicClient ?? BASE_QUOTE_CLIENT;

        // Selling USDC: the router can only pull it after an approval for exactly this amount.
        if (leg === "BUY") {
          const allowance = await simClient.readContract({
            address: BASE_ASSETS.USDC.address as Address,
            abi: ERC20_ABI,
            functionName: "allowance",
            args: [address, call.address],
          });
          if (allowance < amountIn) {
            addTerminalLog(
              "info",
              `🔐 [APPROVAL] Approving ${formatUnits(amountIn, 6)} USDC for the ${venueName} router...`
            );
            toast.loading("Approve USDC in your wallet...", { id: toastId });
            const approveHash = await writeContractAsync({
              address: BASE_ASSETS.USDC.address as Address,
              abi: ERC20_ABI,
              functionName: "approve",
              args: [call.address, amountIn],
            });
            const approval = await simClient.waitForTransactionReceipt({ hash: approveHash });
            if (approval.status !== "success") throw new Error("USDC approval reverted");
            toast.loading(`Buying ETH on ${venueName} (Base)...`, { id: toastId });
          }
        }
        try {
          await simClient.simulateContract({ ...call, account: address });
        } catch (simErr: unknown) {
          const revertReason =
            (simErr as { shortMessage?: string })?.shortMessage ||
            (simErr as Error)?.message ||
            "Spread trade reverted";
          addTerminalLog(
            "danger",
            `🛡️ [PRE-FLIGHT SIMULATION HELD] ${revertReason}. Prevented execution on ${venueName}: pool price moved or insufficient balance. $0 gas spent.`
          );
          toast.error("Pre-Flight Simulation Reverted", {
            id: toastId,
            description: `On-chain simulation reverted: ${revertReason}. Wallet protected from failed gas fee.`,
          });
          return;
        }

        const hash = await writeContractAsync(call);
        toast.success(`Live ${leg === "SELL" ? "sell" : "buy"} on ${venueName} dispatched!`, {
          id: toastId,
          description: `Tx: ${hash.substring(0, 10)}...`,
        });
        const newTx: LiveTransactionRecord = {
          id: `tx-${Date.now()}`,
          txHash: hash,
          type: "CROSS_DEX_SPREAD",
          summary:
            leg === "SELL"
              ? `Sell ${formatEther(amountIn)} ETH on ${venueName}`
              : `Buy ETH with ${formatUnits(amountIn, 6)} USDC on ${venueName}`,
          timestamp: new Date().toLocaleTimeString(),
          status: "SUBMITTED",
          explorerUrl: `https://basescan.org/tx/${hash}`,
        };
        setTxHistory((prev) => [newTx, ...prev]);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Trade failed";
        const isUserReject =
          msg.toLowerCase().includes("user rejected") ||
          msg.toLowerCase().includes("rejected") ||
          msg.toLowerCase().includes("action_rejected") ||
          (err as { code?: number })?.code === 4001;

        if (isUserReject) {
          setAutoSubmitTrades(false);
          addTerminalLog(
            "warn",
            "🛑 [AUTO-DISPATCH] Transaction signature rejected in wallet. 'Auto-Submit to Wallet' turned OFF for your protection."
          );
          toast.info("Auto-Submit disabled after wallet cancellation.");
        } else {
          toast.error("Transaction error", { id: toastId, description: msg });
        }
      } finally {
        setIsExecutingSpread(false);
        isAutoDispatchingRef.current = false;
        lastDispatchTimeRef.current = Date.now();
      }
    },
    [
      isConnected,
      address,
      isBaseNetwork,
      switchChain,
      atomicRoute,
      dualUnits,
      publicClient,
      writeContractAsync,
      addTerminalLog,
    ]
  );

  // ──────────────────────────────────────────────────────────────────────────
  // TAB 3: Aave Flash Loan Arbitrage State & Live Execution
  // ──────────────────────────────────────────────────────────────────────────
  const [flashBorrowAsset, setFlashBorrowAsset] = useSavedSetting<string>(
    savedKey("flash-asset"),
    "USDC",
    isFlashAssetChoice
  );
  const [flashBorrowAmount, setFlashBorrowAmount] = useSavedSetting(
    savedKey("flash-maximum"),
    25_000,
    isSavedAmount
  );
  const [flashVipTier, setFlashVipTier] = useState<number>(3);
  const [isExecutingFlash, setIsExecutingFlash] = useState<boolean>(false);
  // "wallet": the wallet has not answered yet, nothing is sent. "chain": sent, waiting for its block.
  const [routerDeploy, setRouterDeploy] = useState<"idle" | "wallet" | "chain">("idle");
  const routerDeployAttempt = useRef(0);

  // A router saved in this browser (the deploy button stores it) or typed in, not the project's.
  const isBrowserRouterOverride =
    customBorrowerAddress.toLowerCase() !== DEPLOYED_ATOMIC_ROUTER.toLowerCase();
  const resetToProjectRouter = useCallback(() => {
    try {
      localStorage.removeItem(DEFAULT_ATOMIC_ROUTER_KEY);
    } catch {
      /* storage blocked: the in-memory choice still changes */
    }
    setCustomBorrowerAddress(DEPLOYED_ATOMIC_ROUTER);
  }, []);

  const isAtomicRouter = useMemo(() => {
    return (
      isAddress(customBorrowerAddress) &&
      customBorrowerAddress.toLowerCase() !== DEFAULT_AAVE_BORROWER.toLowerCase()
    );
  }, [customBorrowerAddress]);

  // The chain the Flash Loans tab searches and dispatches on. Base keeps its router setting above;
  // every other chain has its own, empty until a router is deployed there or entered.
  const [flashChainId, setFlashChainId] = useState<number>(BASE_CHAIN_ID);
  const flashChain = flashChainById(flashChainId);
  const [chainRouters, setChainRouters] = useState<Readonly<Record<number, string>>>(() => ({
    [ARBITRUM_CHAIN_ID]: storedRouter(ARBITRUM_CHAIN_ID),
    [ETHEREUM_CHAIN_ID]: storedRouter(ETHEREUM_CHAIN_ID),
  }));
  const offBase = flashChain.id !== BASE_CHAIN_ID;
  const flashChainRouter = chainRouters[flashChain.id] ?? "";
  const flashRouterInput = offBase ? flashChainRouter : customBorrowerAddress;
  const isFlashAtomicRouter = offBase ? isAddress(flashChainRouter) : isAtomicRouter;
  const isFlashWalletChain = chainId === flashChain.id;

  // Live economics: the same route and loan fee the Dispatch button would use.
  const flashPreview = useQuery({
    queryKey: [
      "flash-preview",
      flashChain.id,
      flashBorrowAsset,
      flashBorrowAmount,
      flashRouterInput,
    ],
    refetchInterval: 20_000,
    queryFn: async () => {
      if (flashBorrowAsset !== "USDC" && flashBorrowAsset !== "WETH") {
        return { kind: "held", reason: "Flash routes borrow USDC or WETH only." } as const;
      }
      const assetConfig = flashChain.assets[flashBorrowAsset];
      const principal =
        flashBorrowAmount > 0 ? parseUnits(flashBorrowAmount.toString(), assetConfig.decimals) : 0n;
      // Every quote and the loan fee are read at one block of the selected chain.
      const [block, loan] = await Promise.all([
        flashChain.client.getBlockNumber(),
        routerLoanPool(flashChain.client, flashRouterInput, flashChain),
      ]);
      const preview = await liveSizedFlash(
        quoteClientAtBlock(flashChain.client, block),
        flashChain.venues,
        loan.address,
        flashBorrowAsset,
        principal
      );
      return {
        ...preview,
        asset: flashBorrowAsset as "USDC" | "WETH",
        lender: loan.lender,
        decimals: assetConfig.decimals,
        block,
      };
    },
  });

  const refetchFlashPreview = flashPreview.refetch;

  const handleDeployAtomicRouter = useCallback(async () => {
    if (!walletClient || !address) {
      toast.error("Please connect your Web3 wallet first.");
      return;
    }
    const chain = flashChain;
    if (chainId !== chain.id) {
      toast.error(`Please switch your wallet to ${chain.name} (Chain ID ${chain.id}).`);
      if (switchChain) switchChain({ chainId: chain.id });
      return;
    }

    const attempt = ++routerDeployAttempt.current;
    // An older request answered late must not change the button of a newer one.
    const show = (step: "idle" | "wallet" | "chain") => {
      if (routerDeployAttempt.current === attempt) setRouterDeploy(step);
    };
    show("wallet");
    const toastId = toast.loading("Open your wallet to approve or reject the new router.");
    // A wallet window that is closed or hidden may never answer.
    const unanswered = setTimeout(() => {
      show("idle");
      toast.error("Your wallet has not answered", {
        id: toastId,
        description:
          "Nothing was deployed. Open your wallet and reject the waiting request, or approve it there and this page will pick it up.",
      });
    }, WALLET_ANSWER_MS);

    try {
      const hash = await walletClient.deployContract({
        abi: LAUNCHPAD_ARTIFACTS.AtomicFlashArbitrageRouter.abi,
        bytecode: LAUNCHPAD_ARTIFACTS.AtomicFlashArbitrageRouter.bytecode,
        args: [chain.aavePool, address],
        account: address,
        chain: null,
      });
      clearTimeout(unanswered);
      show("chain");

      toast.loading(
        `Deployment submitted: ${hash.substring(0, 10)}... Waiting for block confirmation...`,
        {
          id: toastId,
        }
      );

      const receiptClient = publicClient?.chain?.id === chain.id ? publicClient : chain.client;
      {
        const receipt = await receiptClient.waitForTransactionReceipt({ hash });
        // A failed deployment still reports the address it would have had.
        if (receipt.status !== "success" || !receipt.contractAddress) {
          throw new Error(`The deployment failed on ${chain.name}: ${hash}`);
        }
        const newRouter = receipt.contractAddress;
        if (chain.id !== BASE_CHAIN_ID) {
          setChainRouters((current) => ({ ...current, [chain.id]: newRouter }));
          localStorage.setItem(routerKey(chain.id), newRouter);
        } else {
          setCustomBorrowerAddress(newRouter);
          localStorage.setItem(DEFAULT_ATOMIC_ROUTER_KEY, newRouter);
        }
        toast.success(`AtomicFlashArbitrageRouter Deployed on ${chain.name}!`, {
          id: toastId,
          description: `Contract: ${newRouter}`,
        });
        addTerminalLog(
          "success",
          `✅ [DEPLOY] AtomicFlashArbitrageRouter deployed at ${newRouter} on ${chain.name}!`
        );
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Deployment failed";
      toast.error("Router deployment failed", { id: toastId, description: msg });
    } finally {
      clearTimeout(unanswered);
      show("idle");
    }
  }, [walletClient, address, chainId, flashChain, switchChain, publicClient, addTerminalLog]);

  const handleSwitchLoanPool = useCallback(
    async (pool: LoanPool) => {
      const chain = flashChain;
      if (chainId !== chain.id) {
        toast.error(`Please switch your wallet to ${chain.name} (Chain ID ${chain.id}).`);
        if (switchChain) switchChain({ chainId: chain.id });
        return;
      }
      const toastId = toast.loading(`Approve in your wallet: borrow from ${pool.lender}.`);
      try {
        const hash = await writeContractAsync({
          address: flashRouterInput as Address,
          abi: LAUNCHPAD_ARTIFACTS.AtomicFlashArbitrageRouter.abi,
          functionName: "setAavePool",
          args: [pool.address],
          chainId: chain.id,
        });
        const receipt = await chain.client.waitForTransactionReceipt({ hash });
        if (receipt.status !== "success") throw new Error(`The change failed: ${hash}`);
        toast.success(`This router now borrows from ${pool.lender}`, { id: toastId });
        await refetchFlashPreview();
      } catch (err: unknown) {
        toast.error("The loan source was not changed", {
          id: toastId,
          description: err instanceof Error ? err.message.split("\n")[0] : "Unknown error",
        });
      }
    },
    [flashChain, flashRouterInput, chainId, switchChain, writeContractAsync, refetchFlashPreview]
  );

  const handleExecuteLiveFlashLoan = useCallback(
    async (maySubmit?: () => boolean, triangle?: TriangleLoan) => {
      if (maySubmit && !maySubmit()) return;
      // The Auto-Pilot's triangular scan borrows its own WETH size; otherwise the tab's inputs apply.
      const borrowAsset = triangle ? "WETH" : flashBorrowAsset;
      const borrowAmount = triangle ? triangle.maxWeth : flashBorrowAmount;
      if (!isConnected || !address) {
        toast.error("Please connect your Web3 wallet.");
        return;
      }
      // The Auto-Pilot (which passes maySubmit) and every triangle run on Base with the Base router;
      // a click on the Flash Loans tab runs on the chain picked there.
      const chain = maySubmit || triangle ? BASE_FLASH_CHAIN : flashChain;
      const chainRouter = chainRouters[chain.id] ?? "";
      const remote = chain.id !== BASE_CHAIN_ID;
      const routerAddress = remote ? chainRouter : customBorrowerAddress;
      const atomic = remote ? isAddress(chainRouter) : isAtomicRouter;
      if (chainId !== chain.id) {
        toast.error(`Please switch your wallet to ${chain.name} (Chain ID ${chain.id}).`);
        if (switchChain) switchChain({ chainId: chain.id });
        return;
      }
      if (!isAddress(routerAddress)) {
        toast.error(
          remote
            ? `No flash router on ${chain.name} yet: deploy one or enter its address.`
            : "Invalid flash borrower router contract address."
        );
        return;
      }
      if (triangle && !atomic) {
        toast.error("Triangles need the atomic flash router: set it in the Flash Loans tab.");
        return;
      }
      if (!(borrowAmount > 0)) {
        toast.error("Enter a valid borrow amount.");
        return;
      }

      setIsExecutingFlash(true);
      isAutoDispatchingRef.current = true;
      const toastId = toast.loading(
        `Searching live routes for a flash loan of up to ${borrowAmount.toLocaleString()} ${borrowAsset}...`
      );

      try {
        const assetConfig =
          borrowAsset === "USDC" || borrowAsset === "WETH"
            ? chain.assets[borrowAsset]
            : chain.id === BASE_CHAIN_ID
              ? {
                  address:
                    (BASE_ASSETS[borrowAsset as keyof typeof BASE_ASSETS]?.address as Address) ??
                    chain.assets.USDC.address,
                  decimals:
                    BASE_ASSETS[borrowAsset as keyof typeof BASE_ASSETS]?.decimals ??
                    chain.assets.USDC.decimals,
                }
              : chain.assets.USDC;
        const borrowAmountBigInt = parseUnits(borrowAmount.toString(), assetConfig.decimals);
        // What is actually borrowed: the search picks the most profitable size up to the maximum.
        let sentPrincipal = borrowAmountBigInt;

        // Atomic router: price the cycle live on Uniswap V3 and run it as one generic step. The router
        // reverts unless it ends with principal + the loan's fee + minNetProfit.
        let genericArgs: FlashArbitrageArgs | null = null;
        let feeWei = 0n;
        const loan = await routerLoanPool(chain.client, routerAddress, chain);
        const guardCheck = checkTrade(
          chain.client,
          chain.feeds,
          address,
          flashRouterOf(routerAddress, loan)
        );
        if (atomic) {
          if (borrowAsset !== "USDC" && borrowAsset !== "WETH") {
            addTerminalLog(
              "danger",
              "🛡️ [HELD] V3 flash routes borrow USDC or WETH only. Nothing sent."
            );
            toast.error("Borrow USDC or WETH", { id: toastId, description: "Nothing was sent." });
            setIsExecutingFlash(false);
            isAutoDispatchingRef.current = false;
            return;
          }
          // Same search as the panel, pinned to one block: every route, at the most profitable size
          // up to the entered maximum.
          const quoteBlock = await chain.client.getBlockNumber();
          const pinned = quoteClientAtBlock(chain.client, quoteBlock);
          // A triangle is re-quoted through the scanned middle asset only, which keeps it fast.
          const preview = triangle
            ? await liveSizedFlash(
                pinned,
                { ...chain.venues, candidates: [triangle.mid] },
                loan.address,
                "WETH",
                borrowAmountBigInt,
                true
              )
            : await liveSizedFlash(
                pinned,
                chain.venues,
                loan.address,
                borrowAsset,
                borrowAmountBigInt
              );
          const fmt = (v: bigint) => formatUnits(v, assetConfig.decimals);
          if (preview.kind !== "route" || preview.edge <= 0n) {
            addTerminalLog(
              "warn",
              preview.kind === "route"
                ? `🛡️ [HELD] Best of ${preview.search.fullPathsVerified} verified ${chain.venueText} cycles on ${chain.name} (${routeLabel(preview.cycle.tokens, chain.venues)}, ${fmt(preview.principal)} ${borrowAsset}) returns ${fmt(preview.cycle.amountOut)}; ${loan.lender} needs ${fmt(preview.owed)}. Nothing sent.`
                : `🛡️ [HELD] ${preview.reason} Nothing sent.`
            );
            toast.error("No profitable cycle right now", {
              id: toastId,
              description: "Nothing was sent.",
            });
            setIsExecutingFlash(false);
            isAutoDispatchingRef.current = false;
            return;
          }
          const { cycle, premiumBps, owed } = preview;
          const principal = preview.principal;
          sentPrincipal = principal;
          const edge = preview.edge;
          const ethUsd = await liveEthUsd(
            chain.client,
            chain.venues.uniswapV3Quoter,
            chain.venues.weth,
            chain.venues.usdc
          );
          const router = routerAddress;
          if (ethUsd) {
            genericArgs = await feeCheckedFlashArgs(
              {
                asset: assetConfig.address,
                principal,
                owed,
                edge,
                recipient: address,
              },
              // USDC below $1 needs more USDC to be worth the target.
              baseProfitBudget(
                borrowAsset,
                borrowAsset === "USDC"
                  ? minNetProfitTarget / (await guardCheck).usdcUsd
                  : minNetProfitTarget,
                ethUsd
              ),
              (minimumOutput) =>
                venueCycleSteps(
                  chain.venues,
                  cycle.hops,
                  minimumOutput,
                  router,
                  BigInt(Math.floor(Date.now() / 1000) + 600)
                ),
              async (args) => {
                feeWei = await chain.feeWei(address, {
                  address: router,
                  abi: LAUNCHPAD_ARTIFACTS.AtomicFlashArbitrageRouter.abi,
                  functionName: "executeGenericArbitrage",
                  args,
                });
                return feeWei;
              }
            ).catch(() => null);
          }
          const guard = await guardCheck;
          const hold = guard.hold ?? gasProblem(guard.balanceWei, feeWei);
          if (hold) {
            addTerminalLog("warn", `🛡️ [SAFETY CHECK HELD] ${hold} Nothing sent.`);
            toast.error("Safety check held the trade", { id: toastId, description: hold });
            return;
          }
          if (!genericArgs) {
            addTerminalLog(
              "warn",
              `[HELD] Could not verify that the cycle edge of ${fmt(edge)} ${borrowAsset} after the loan's fee covers the $${minNetProfitTarget} target and buffered L2 and L1 fees.`
            );
            toast.error("Not profitable after target and gas", {
              id: toastId,
              description: "Nothing was sent.",
            });
            setIsExecutingFlash(false);
            isAutoDispatchingRef.current = false;
            return;
          }
          addTerminalLog(
            "info",
            `📈 [CYCLE] ${cycle.hops.map((h) => poolLabel(h.pool)).join(" / ")} via ${routeLabel(cycle.tokens, chain.venues)} on ${chain.name} returns ${fmt(cycle.amountOut)} ${borrowAsset} for ${fmt(principal)} (${loan.lender} fee ${premiumBps} bps).`
          );
        }

        // ──────────────────────────────────────────────────────────────────────
        // STEP 1: PRE-FLIGHT SIMULATION VIA eth_call (Deterministic Anti-Loss Guard)
        // ──────────────────────────────────────────────────────────────────────
        addTerminalLog(
          "info",
          `🔍 [PRE-FLIGHT SIMULATION] Simulating uncollateralized flash loan on ${chain.name} (${formatUnits(sentPrincipal, assetConfig.decimals)} ${borrowAsset})...`
        );

        const simClient = publicClient?.chain?.id === chain.id ? publicClient : chain.client;
        {
          try {
            if (genericArgs) {
              await simClient.simulateContract({
                address: routerAddress,
                abi: LAUNCHPAD_ARTIFACTS.AtomicFlashArbitrageRouter.abi,
                functionName: "executeGenericArbitrage",
                args: genericArgs,
                account: address,
              });
            } else {
              await simClient.simulateContract({
                address: routerAddress,
                abi: LAUNCHPAD_ARTIFACTS.AaveFlashBorrower.abi,
                functionName: "requestFlashLoan",
                args: [assetConfig.address, borrowAmountBigInt, "0x"],
                account: address,
              });
            }
            addTerminalLog(
              "success",
              `✅ [PRE-FLIGHT SIMULATION PASSED] ${chain.name} simulation cleared anti-loss invariant! Dispatching to wallet for cryptographic signature...`
            );
          } catch (simErr: unknown) {
            const revertReason =
              (simErr as { shortMessage?: string })?.shortMessage ||
              (simErr as Error)?.message ||
              "Anti-loss invariant triggered";
            // Only the contracts' own profit checks mean "spread too small"; any other revert
            // (authorization, missing contract, failed swap) must be shown as-is.
            const isAntiLoss =
              revertReason.includes("Anti-loss") ||
              revertReason.includes("Insufficient profit") ||
              revertReason.includes("Insufficient funds to repay");

            addTerminalLog(
              "danger",
              `🛡️ [PRE-FLIGHT SIMULATION HELD] ${revertReason}. Anti-Loss Guard prevented transaction broadcast — zero gas lost, $0 capital at risk.`
            );

            toast.error("Pre-Flight Simulation Reverted", {
              id: toastId,
              description: `Simulation reverted: ${isAntiLoss ? "Insufficient arbitrage spread to cover the loan's fee and gas." : revertReason}. Your wallet was protected from paying wasted gas.`,
            });

            setIsExecutingFlash(false);
            isAutoDispatchingRef.current = false;
            return;
          }
        }

        // ──────────────────────────────────────────────────────────────────────
        // STEP 2: LIVE BROADCAST TO WALLET ONLY IF SIMULATION PASSED
        // ──────────────────────────────────────────────────────────────────────
        if (maySubmit && !maySubmit()) {
          toast.dismiss(toastId);
          addTerminalLog(
            "warn",
            "[DISPATCH HELD] Auto-Pilot stopped or settings changed before wallet signing."
          );
          return;
        }
        let hash: Address;
        if (genericArgs) {
          hash = await writeContractAsync({
            address: routerAddress,
            abi: LAUNCHPAD_ARTIFACTS.AtomicFlashArbitrageRouter.abi,
            functionName: "executeGenericArbitrage",
            args: genericArgs,
            chainId: chain.id,
          });
        } else {
          hash = await writeContractAsync({
            address: routerAddress,
            abi: LAUNCHPAD_ARTIFACTS.AaveFlashBorrower.abi,
            functionName: "requestFlashLoan",
            args: [assetConfig.address, borrowAmountBigInt, "0x"],
          });
        }

        toast.success(`${loan.lender} flash loan submitted on ${chain.name}`, {
          id: toastId,
          description: `Tx: ${hash.substring(0, 10)}...${hash.substring(hash.length - 8)}`,
        });

        const newTx: LiveTransactionRecord = {
          id: `tx-${Date.now()}`,
          txHash: hash,
          type: "AAVE_FLASH_LOAN",
          summary: `Flash Loan ${formatUnits(sentPrincipal, assetConfig.decimals)} ${borrowAsset} via ${loan.lender} on ${chain.name}${genericArgs ? " (quoted cycle)" : ""}`,
          timestamp: new Date().toLocaleTimeString(),
          status: "SUBMITTED",
          explorerUrl: `${chain.explorer}/tx/${hash}`,
        };
        setTxHistory((prev) => [newTx, ...prev]);

        {
          (publicClient?.chain?.id === chain.id ? publicClient : chain.client)
            .waitForTransactionReceipt({ hash })
            .then((receipt) => {
              setTxHistory((prev) =>
                prev.map((t) =>
                  t.txHash === hash
                    ? {
                        ...t,
                        status: receipt.status === "success" ? "CONFIRMED" : "REVERTED",
                      }
                    : t
                )
              );
              if (receipt.status === "success") {
                toast.success(`Flash loan confirmed on ${chain.name}`, {
                  description: `Block: ${receipt.blockNumber.toString()}`,
                });
              } else {
                toast.error("Flash Loan reverted on-chain (insufficient profit to repay debt).");
              }
            })
            .catch(() => {});
        }
        return hash;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Flash loan execution failed";
        const isUserReject =
          msg.toLowerCase().includes("user rejected") ||
          msg.toLowerCase().includes("rejected") ||
          msg.toLowerCase().includes("action_rejected") ||
          (err as { code?: number })?.code === 4001;

        if (isUserReject) {
          setAutoSubmitTrades(false);
          addTerminalLog(
            "warn",
            "🛑 [AUTO-DISPATCH] Transaction signature rejected in wallet. 'Auto-Submit to Wallet' turned OFF for your protection."
          );
          toast.info("Auto-Submit disabled after wallet cancellation.");
        } else {
          toast.error("Execution error", { id: toastId, description: msg });
        }
      } finally {
        setIsExecutingFlash(false);
        isAutoDispatchingRef.current = false;
        lastDispatchTimeRef.current = Date.now();
      }
      return;
    },
    [
      isConnected,
      address,
      chainId,
      flashChain,
      chainRouters,
      switchChain,
      customBorrowerAddress,
      flashBorrowAmount,
      flashBorrowAsset,
      isAtomicRouter,
      minNetProfitTarget,
      writeContractAsync,
      publicClient,
      addTerminalLog,
    ]
  );

  // ──────────────────────────────────────────────────────────────────────────
  // OPTION A: IN-BROWSER AI AUTO-PILOT STATE & ENGINE
  // ──────────────────────────────────────────────────────────────────────────
  const [isBotRunning, setIsBotRunning] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return (
      window.location.pathname.includes("autopilot") || window.location.search.includes("autopilot")
    );
  });
  const [maxSlippageCap, setMaxSlippageCap] = useSavedSetting(
    savedKey("max-slippage"),
    0.2,
    isSavedAmount
  ); // 0.2%
  const [maxGasCeiling, setMaxGasCeiling] = useSavedSetting(
    savedKey("max-gas"),
    0.01,
    isSavedAmount
  ); // 0.01 Gwei

  // Strategy selections
  const [strategyTriangular, setStrategyTriangular] = useSavedSetting<boolean>(
    savedKey("strategy-triangular"),
    true,
    isSavedFlag
  );
  // The triangular scan borrows its WETH from Aave by default; "WALLET" sizes it from native ETH.
  const [triFunding, setTriFunding] = useSavedSetting<TriangularFunding>(
    savedKey("triangular-funding"),
    "FLASH",
    isTriangularFunding
  );
  const [triMaxBorrowWeth, setTriMaxBorrowWeth] = useSavedSetting(
    savedKey("triangular-maximum"),
    256,
    isSavedAmount
  );
  const [strategyCrossDex, setStrategyCrossDex] = useSavedSetting<boolean>(
    savedKey("strategy-cross-dex"),
    true,
    isSavedFlag
  );
  const [crossMaxBorrowWeth, setCrossMaxBorrowWeth] = useSavedSetting(
    savedKey("cross-dex-maximum"),
    256,
    isSavedAmount
  );
  const [strategyFlashLoan, setStrategyFlashLoan] = useSavedSetting<boolean>(
    savedKey("strategy-flash-loan"),
    true,
    isSavedFlag
  );
  const [strategy100PairMatrix, setStrategy100PairMatrix] = useSavedSetting<boolean>(
    savedKey("strategy-matrix"),
    true,
    isSavedFlag
  );
  // Sleep Mode: paper alerts for qualified spot-matrix spreads. It never places an order.
  const [isSleepMode, setIsSleepMode] = useState<boolean>(false);

  // Terminal Channel Filter: All, Pair Matrix, or Base Flash
  const [terminalChannel, setTerminalChannel] = useState<"ALL" | "MATRIX_100" | "FLASH_BASE">(
    "ALL"
  );

  // Top Qualified 100-Pair Signal (for 1-click "Snatch That Money" banner)
  const [topQualified100Pair, setTopQualified100Pair] = useState<{
    symbol: string;
    baseAsset: string;
    buyExchange: string;
    sellExchange: string;
    netBps: number;
    netPct: string;
    hurdlePct: string;
    estProfitUsd: number;
    ts: number;
  } | null>(null);

  // CCXT Pro Live CeDeFi Stream for 100-pair order books
  const cefiStream = useCeFiArbStream({ notional: 1000, minNetBps: -1e9, symbols: null });
  const matrixExchangeLabels = useMemo(
    () => liveExchangeLabels(cefiStream.venues ?? []),
    [cefiStream.venues]
  );

  /**
   * Two-sided WETH/USDC spread in one transaction: flash-borrow WETH, sell it on the venue paying
   * more USDC, buy WETH back on the other venue, repay Aave. Requires the AtomicFlashArbitrageRouter;
   * it reverts unless the route ends with principal + premium + minNetProfit.
   */
  const handleExecuteAtomicSpread = useCallback(
    async (units: number, maySubmit?: () => boolean) => {
      if (maySubmit && !maySubmit()) return;
      if (!isConnected || !address || !isBaseNetwork) {
        toast.error("Connect your wallet on Base Mainnet.");
        return;
      }
      if (!isAtomicRouter) {
        addTerminalLog(
          "warn",
          "⚠️ [HELD] Two-sided spreads run atomically through AtomicFlashArbitrageRouter. Deploy it in '3. Flash Loans' tab."
        );
        return;
      }
      setIsExecutingSpread(true);
      isAutoDispatchingRef.current = true;
      const toastId = toast.loading("Pricing atomic Uniswap V3 / Aerodrome spread...");
      try {
        const amount = parseEther(units.toString());
        const context = await fetchForensicScanContext(
          BASE_QUOTE_CLIENT,
          BASE_AAVE_POOL,
          BOT_QUOTE_VENUES
        );
        const loan = await routerLoanPool(context.client, customBorrowerAddress, BASE_FLASH_CHAIN);
        const quote = await liveAtomicSpread(
          context.client,
          BOT_QUOTE_VENUES,
          loan.address,
          amount
        );
        const owed = amount + (quote?.premium ?? 0n);
        if (!quote || quote.wethOut <= owed) {
          addTerminalLog(
            "warn",
            quote
              ? `[HELD] Atomic spread returns ${formatUnits(quote.wethOut, 18)} WETH. ${loan.lender} needs ${formatUnits(owed, 18)} WETH.`
              : "[HELD] No current atomic spread quote."
          );
          toast.error("No profitable two-sided spread right now", {
            id: toastId,
            description: "Nothing was sent.",
          });
          return;
        }
        const edge = quote.wethOut - owed;
        const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
        const router = customBorrowerAddress as Address;
        let feeWei = 0n;
        const guardCheck = checkTrade(
          BASE_QUOTE_CLIENT,
          BASE_FLASH_CHAIN.feeds,
          address,
          flashRouterOf(router, loan)
        );
        const ethUsd = context.ethUsd;
        const args = await feeCheckedFlashArgs(
          { asset: BASE_ASSETS.WETH.address, principal: amount, owed, edge, recipient: address },
          baseProfitBudget("WETH", minNetProfitTarget, ethUsd),
          (minimumOutput) =>
            atomicSpreadSteps(BOT_QUOTE_VENUES, quote, amount, minimumOutput, router, deadline),
          async (candidate) => {
            feeWei = await exactCallFeeWei(BASE_QUOTE_CLIENT, address, {
              address: router,
              abi: LAUNCHPAD_ARTIFACTS.AtomicFlashArbitrageRouter.abi,
              functionName: "executeGenericArbitrage",
              args: candidate,
            });
            return feeWei;
          }
        ).catch(() => null);
        const guard = await guardCheck;
        const hold = guard.hold ?? gasProblem(guard.balanceWei, feeWei);
        if (hold) {
          addTerminalLog("warn", `🛡️ [SAFETY CHECK HELD] ${hold} Nothing sent.`);
          toast.error("Safety check held the trade", { id: toastId, description: hold });
          return;
        }
        if (!args) {
          addTerminalLog(
            "warn",
            `[HELD] Could not verify that the spread edge of ${formatUnits(edge, 18)} WETH after the loan's fee covers the $${minNetProfitTarget} target and buffered L2 and L1 fees.`
          );
          toast.error("Not profitable after target and gas", {
            id: toastId,
            description: "Nothing was sent.",
          });
          return;
        }

        const canonical = await BASE_QUOTE_CLIENT.getBlock({ blockNumber: context.blockNumber });
        if (
          canonical.hash !== context.blockHash ||
          Date.now() / 1000 - Number(context.blockTimestamp) > 30
        ) {
          addTerminalLog(
            "warn",
            "[HELD] Atomic spread quote block changed or became stale; rescan required."
          );
          return;
        }
        let request;
        try {
          ({ request } = await (publicClient ?? BASE_QUOTE_CLIENT).simulateContract({
            address: router,
            abi: LAUNCHPAD_ARTIFACTS.AtomicFlashArbitrageRouter.abi,
            functionName: "executeGenericArbitrage",
            args,
            account: address,
          }));
        } catch (simErr: unknown) {
          const reason =
            (simErr as { shortMessage?: string })?.shortMessage ||
            (simErr as Error)?.message ||
            "Atomic spread reverted";
          addTerminalLog("danger", `🛡️ [PRE-FLIGHT SIMULATION HELD] ${reason}. Nothing sent.`);
          toast.error("Pre-Flight Simulation Reverted", { id: toastId, description: reason });
          return;
        }

        if (maySubmit && !maySubmit()) {
          toast.dismiss(toastId);
          addTerminalLog(
            "warn",
            "[DISPATCH HELD] Auto-Pilot stopped or settings changed before wallet signing."
          );
          return;
        }
        const hash = await writeContractAsync(request);
        toast.success("Atomic spread submitted!", {
          id: toastId,
          description: `Tx: ${hash.substring(0, 10)}...`,
        });
        setTxHistory((prev) => [
          {
            id: `tx-${Date.now()}`,
            txHash: hash,
            type: "CROSS_DEX_SPREAD",
            summary: `Atomic spread ${units} WETH: sell on ${spreadVenueLabel(quote.sellVenue, quote)}, buy on ${spreadVenueLabel(quote.buyVenue, quote)}`,
            timestamp: new Date().toLocaleTimeString(),
            status: "SUBMITTED",
            explorerUrl: `https://basescan.org/tx/${hash}`,
          },
          ...prev,
        ]);
        return hash;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Atomic spread failed";
        if (msg.toLowerCase().includes("rejected") || (err as { code?: number })?.code === 4001) {
          setAutoSubmitTrades(false);
          addTerminalLog(
            "warn",
            "🛑 [AUTO-DISPATCH] Transaction signature rejected in wallet. 'Auto-Submit to Wallet' turned OFF for your protection."
          );
        } else {
          toast.error("Execution error", { id: toastId, description: msg });
        }
      } finally {
        setIsExecutingSpread(false);
        isAutoDispatchingRef.current = false;
        lastDispatchTimeRef.current = Date.now();
      }
      return;
    },
    [
      isConnected,
      address,
      isBaseNetwork,
      isAtomicRouter,
      customBorrowerAddress,
      minNetProfitTarget,
      publicClient,
      writeContractAsync,
      addTerminalLog,
    ]
  );

  const [botStats, setBotStats] = useState<ArbitrageSessionStats>({
    scansCount: 0,
    opportunitiesDetected: 0,
    submittedTransactions: 0,
    projectedProfitUsd: 0,
  });

  const botParamsRef = useRef({
    minNetProfitTarget,
    maxSlippageCap,
    maxGasCeiling,
    strategyTriangular,
    strategyCrossDex,
    strategyFlashLoan,
    strategy100PairMatrix,
    isSleepMode,
    cefiStream,
    triFunding,
    triMaxBorrowWeth,
    crossMaxBorrowWeth,
    triInitialWeth,
    flashBorrowAmount,
    flashBorrowAsset,
    flashVipTier,
    flashPreview,
    gasPriceGwei,
    autoSubmitTrades,
    isConnected,
    isBaseNetwork,
    blockNumber,
    address,
    customBorrowerAddress,
    isAtomicRouter,
    triNativeBalance,
    handleExecuteLiveTriangular,
    handleExecuteAtomicSpread,
    handleExecuteLiveFlashLoan,
  });

  useEffect(() => {
    botParamsRef.current = {
      minNetProfitTarget,
      maxSlippageCap,
      maxGasCeiling,
      strategyTriangular,
      strategyCrossDex,
      strategyFlashLoan,
      strategy100PairMatrix,
      isSleepMode,
      cefiStream,
      triFunding,
      triMaxBorrowWeth,
      crossMaxBorrowWeth,
      triInitialWeth,
      flashBorrowAmount,
      flashBorrowAsset,
      flashVipTier,
      flashPreview,
      gasPriceGwei,
      autoSubmitTrades,
      isConnected,
      isBaseNetwork,
      blockNumber,
      address,
      customBorrowerAddress,
      isAtomicRouter,
      triNativeBalance,
      handleExecuteLiveTriangular,
      handleExecuteAtomicSpread,
      handleExecuteLiveFlashLoan,
    };
  });

  // Auto-Pilot Continuous Scan Loop (Resilient to Base L2 block stream & Pair Matrix)
  useEffect(() => {
    if (!isBotRunning) return;

    let cancelled = false;
    let tickInFlight = false;

    const runScanTick = async () => {
      if (cancelled) return;
      try {
        matrixSweep(botParamsRef.current);
      } catch {
        setTopQualified100Pair(null);
      }
      if (tickInFlight) return; // Base quotes may be slow; matrix screening above still runs.
      tickInFlight = true;
      try {
        await scanTick();
      } catch {
        if (!cancelled)
          addTerminalLog(
            "warn",
            "[SCAN HELD] Fresh block, oracle, quote or state-consistency check unavailable. Scan stopped; inspect transaction history for any request already made."
          );
      } finally {
        tickInFlight = false;
      }
    };

    // Spot matrix sweep reads only the exchange feed, so it runs before (and independent of) the
    // Base scan: a Base RPC failure or an early return there cannot skip it.
    const matrixSweep = (params: typeof botParamsRef.current) => {
      // ──────────────────────────────────────────────────────────────────────
      // SPOT MATRIX SWEEP: live exchange spreads from the hosted read-only feed
      // ──────────────────────────────────────────────────────────────────────
      if (params.strategy100PairMatrix) {
        const result = screenSpotMatrix(
          params.cefiStream?.snapshot,
          PAIR_MATRIX_DATA,
          params.minNetProfitTarget
        );
        const liveOpps = params.cefiStream?.snapshot?.opportunities ?? [];
        const match = result.qualified;
        const matchedOpp = match
          ? {
              pair: match.pair,
              buyExchange: match.opp.buyExchange,
              sellExchange: match.opp.sellExchange,
              netBps: match.opp.netBps,
              netProfitUsd: match.opp.netPnlQuote,
            }
          : null;
        if (!matchedOpp) setTopQualified100Pair(null);

        // No synthetic opportunities: wait for actual exchange books.

        if (matchedOpp) {
          const hurdleBps = parseFloat(matchedOpp.pair.minNetEdgePct) * 100;
          const netPctFormatted = `${(matchedOpp.netBps / 100).toFixed(2)}%`;

          if (matchedOpp.netBps >= hurdleBps) {
            setTopQualified100Pair({
              symbol: matchedOpp.pair.symbol,
              baseAsset: matchedOpp.pair.baseAsset,
              buyExchange: matchedOpp.buyExchange,
              sellExchange: matchedOpp.sellExchange,
              netBps: matchedOpp.netBps,
              netPct: netPctFormatted,
              hurdlePct: matchedOpp.pair.minNetEdgePct,
              estProfitUsd: matchedOpp.netProfitUsd,
              ts: Date.now(),
            });

            addTerminalLog(
              "success",
              `⚡ [100-PAIR MATRIX] OPPORTUNITY QUALIFIED: ${matchedOpp.pair.symbol} (${matchedOpp.buyExchange.toUpperCase()} ➔ ${matchedOpp.sellExchange.toUpperCase()}) | Net Edge: +${netPctFormatted} (Min Hurdle: ${matchedOpp.pair.minNetEdgePct}) | Est. Net: +$${matchedOpp.netProfitUsd.toFixed(2)} USD`
            );
            addTerminalLog(
              "info",
              `🎯 [CAPITAL READINESS] Check current Kraken balances and both venue inventories before executing ${matchedOpp.pair.baseAsset}.`
            );

            setBotStats((prev) => ({
              ...prev,
              opportunitiesDetected: prev.opportunitiesDetected + 1,
            }));

            if (params.isSleepMode) {
              const now = Date.now();
              if (now - lastSleepAlertTimeRef.current >= 3500) {
                lastSleepAlertTimeRef.current = now;
                addTerminalLog(
                  "info",
                  `🌙 [SLEEP MODE: PAPER ALERT] Qualified spread on ${matchedOpp.pair.symbol} (+${netPctFormatted}) | Buy: ${matchedOpp.buyExchange.toUpperCase()} ➔ Sell: ${matchedOpp.sellExchange.toUpperCase()}`
                );
                addTerminalLog(
                  "warn",
                  `⚠️ [PAPER MODE] Real cross-exchange execution requires funded accounts on BOTH ${matchedOpp.buyExchange.toUpperCase()} and ${matchedOpp.sellExchange.toUpperCase()}. No order was submitted.`
                );
              }
            } else {
              if (params.autoSubmitTrades) {
                addTerminalLog(
                  "info",
                  `Execution is not armed for ${matchedOpp.pair.symbol}; this scanner has not submitted an order.`
                );
              }
            }
          }
        }

        if (!matchedOpp) {
          const now = Date.now();
          if (now - lastMatrixSummaryTimeRef.current >= MATRIX_SUMMARY_INTERVAL_MS) {
            lastMatrixSummaryTimeRef.current = now;
            const exchanges = liveExchangeLabels(params.cefiStream?.venues ?? []);
            if (result.status !== "fresh") {
              addTerminalLog(
                "info",
                result.status === "stale"
                  ? "🔍 [SPOT MATRIX] Exchange snapshot is stale; waiting for fresh books. No signal qualified."
                  : "🔍 [SPOT MATRIX] Exchange feed connecting; no order books yet. Nothing to scan."
              );
            } else {
              const best = result.best;
              addTerminalLog(
                "info",
                best
                  ? `🔍 [SPOT MATRIX] ${liveOpps.length} spreads across ${exchanges.join(", ") || "the exchange feed"} | Best USD-quoted: ${best.pair.symbol} ${best.opp.buyExchange.toUpperCase()} ➔ ${best.opp.sellExchange.toUpperCase()} ${(best.opp.netBps / 100).toFixed(2)}% net after fees (hurdle ${best.pair.minNetEdgePct}) | Nothing qualified; no alert. Fresh fully filled USD routes: ${result.eligible}; minimum net USD ${params.minNetProfitTarget.toFixed(2)}.`
                  : `🔍 [SPOT MATRIX] ${liveOpps.length} spreads across ${exchanges.join(", ") || "the exchange feed"} | None fresh and fully filled on a USD-quoted matrix pair this scan | Nothing qualified; no alert. Fresh fully filled USD routes: ${result.eligible}; minimum net USD ${params.minNetProfitTarget.toFixed(2)}.`
              );
            }
          }
        }
      } else setTopQualified100Pair(null);
    };

    const scanTick = async () => {
      const params = botParamsRef.current;
      const decisionKey = (p: typeof params) =>
        JSON.stringify([
          p.minNetProfitTarget,
          p.maxSlippageCap,
          p.maxGasCeiling,
          p.strategyTriangular,
          p.strategyCrossDex,
          p.strategyFlashLoan,
          p.triFunding,
          p.triMaxBorrowWeth,
          p.triInitialWeth,
          p.flashBorrowAmount,
          p.flashBorrowAsset,
          p.flashVipTier,
          p.autoSubmitTrades,
          p.isConnected,
          p.isBaseNetwork,
          p.address,
          p.customBorrowerAddress,
          p.isAtomicRouter,
        ]);
      const originalKey = decisionKey(params);
      const maySubmit = () => !cancelled && decisionKey(botParamsRef.current) === originalKey;
      setBotStats((prev) => ({ ...prev, scansCount: prev.scansCount + 1 }));

      if (!params.strategyTriangular && !params.strategyCrossDex && !params.strategyFlashLoan)
        return;
      const context = await fetchForensicScanContext(
        BASE_QUOTE_CLIENT,
        BASE_AAVE_POOL,
        BOT_QUOTE_VENUES
      );
      if (!maySubmit()) return;
      const currentBlock = context.blockNumber.toString();
      // Ranking, path quotes, intermediate outputs, oracle and flash premium share one block.
      const assetConfig = BASE_ASSETS[params.flashBorrowAsset as keyof typeof BASE_ASSETS];
      const flashTriangular = params.strategyTriangular && params.triFunding === "FLASH";
      const loan = await routerLoanPool(
        context.client,
        params.customBorrowerAddress,
        BASE_FLASH_CHAIN
      );
      if (!maySubmit()) return;
      const [live, crossDexQuote, preview, triangle] = await Promise.all([
        params.strategyTriangular && !flashTriangular
          ? scanTriangularWithContext(
              context,
              BOT_QUOTE_VENUES,
              params.triInitialWeth,
              params.triNativeBalance
            )
              .then((s) => s.quote)
              .catch(() => null)
          : null,
        params.strategyCrossDex &&
        Number.isFinite(params.crossMaxBorrowWeth) &&
        params.crossMaxBorrowWeth > 0
          ? liveSizedSpread(
              context.client,
              BOT_QUOTE_VENUES,
              loan.address,
              parseEther(params.crossMaxBorrowWeth.toString())
            ).catch(() => null)
          : null,
        params.strategyFlashLoan &&
        assetConfig &&
        (params.flashBorrowAsset === "USDC" || params.flashBorrowAsset === "WETH") &&
        Number.isFinite(params.flashBorrowAmount) &&
        params.flashBorrowAmount > 0
          ? liveSizedFlash(
              context.client,
              BASE_FLASH_CHAIN.venues,
              loan.address,
              params.flashBorrowAsset,
              parseUnits(params.flashBorrowAmount.toString(), assetConfig.decimals)
            ).catch(() => null)
          : null,
        flashTriangular && Number.isFinite(params.triMaxBorrowWeth) && params.triMaxBorrowWeth > 0
          ? liveSizedFlash(
              context.client,
              BASE_FLASH_CHAIN.venues,
              loan.address,
              "WETH",
              parseEther(params.triMaxBorrowWeth.toString()),
              true
            ).catch(() => null)
          : null,
      ]);
      const borrowed = triangle?.kind === "route" ? triangle : null;
      if (!maySubmit()) return;

      if (flashTriangular && !borrowed) {
        addTerminalLog(
          "warn",
          `⏸ [TRIANGULAR #${currentBlock}] ${triangle?.kind === "held" ? triangle.reason : "No flash-funded quote this tick."}`
        );
      }
      if (!live && !borrowed && !crossDexQuote && preview?.kind !== "route") {
        addTerminalLog(
          "warn",
          `⏸ [BLOCK #${currentBlock}] No live Uniswap V3 / Aerodrome quote this tick: AMM strategies skipped, nothing dispatched.`
        );
      } else {
        const botConfig: BotConfig = {
          minNetProfitUsd: params.minNetProfitTarget,
          maxSlippageBps: Math.round(params.maxSlippageCap * 100),
          maxGasCeilingGwei: params.maxGasCeiling,
          strategies: {
            triangular: params.strategyTriangular && (!!live || !!borrowed),
            crossDex: params.strategyCrossDex,
            flashLoan: params.strategyFlashLoan,
          },
          tradeCapitalEth: live?.tradeWeth ?? params.triInitialWeth,
          flashBorrowUsdc: params.flashBorrowAsset === "USDC" ? params.flashBorrowAmount : 0,
          flashRouter: params.customBorrowerAddress,
          vipTier: params.flashVipTier,
        };

        const gasPriceWei = context.gasPriceWei;
        const marketSnapshot: MarketSnapshot = {
          valuationEthUsd: context.ethUsd,
          usdcUsd: context.usdcUsd,
          ...(borrowed
            ? {
                triangularQuote: {
                  principal: borrowed.principal,
                  amountOut: borrowed.cycle.amountOut,
                  premium: borrowed.premium,
                  route: routeLabel(borrowed.cycle.tokens, BASE_FLASH_CHAIN.venues).replace(
                    / → /g,
                    "->"
                  ),
                },
              }
            : {}),
          ...(live
            ? {
                triangularQuote: {
                  principal: live.intermediateAmounts[0],
                  amountOut: live.triangularTerminalWei,
                  route: triangularRouteSymbols(live).join("->"),
                },
              }
            : {}),
          wethUsdcPrice: live?.wethUsdcPrice ?? 0,
          usdcMidRate: live?.usdcMidRate ?? 0,
          midWethRate: live?.midWethRate ?? 0,
          ...(live
            ? {
                midSymbol: live.midAsset.symbol,
                aerodromeFeeRate: live.aerodromeFeeRate,
                uniswapFeeRate: live.uniswapFeeRate,
              }
            : {}),
          uniswapEthPrice: live?.uniswapEthPrice ?? 0,
          aerodromeEthPrice: live?.aerodromeEthPrice ?? 0,
          triangularFeesIncluded: true,
          crossDexQuote,
          flashQuote:
            preview?.kind === "route"
              ? {
                  asset: params.flashBorrowAsset as "USDC" | "WETH",
                  principal: preview.principal,
                  amountOut: preview.cycle.amountOut,
                  premium: preview.premium,
                }
              : null,
          gasCostUsd: {
            triangular: screeningGasUsd(
              borrowed ? MEASURED_GAS_UNITS.flashLoan : MEASURED_GAS_UNITS.triangular,
              gasPriceWei,
              context.ethUsd
            ),
            crossDex: screeningGasUsd(MEASURED_GAS_UNITS.crossDex, gasPriceWei, context.ethUsd),
            flashLoan: screeningGasUsd(MEASURED_GAS_UNITS.flashLoan, gasPriceWei, context.ethUsd),
          },
          currentGasGwei: Number(gasPriceWei) / 1e9,
          timestamp: Date.now(),
        };

        const evalResult = AiArbitrageBotEngine.evaluateMarketOpportunity(
          botConfig,
          marketSnapshot
        );

        const canonical = await BASE_QUOTE_CLIENT.getBlock({ blockNumber: context.blockNumber });
        if (
          canonical.hash !== context.blockHash ||
          Date.now() / 1000 - Number(context.blockTimestamp) > 30
        ) {
          addTerminalLog(
            "warn",
            `[SCAN HELD] Quote block #${currentBlock} changed or became stale; rescan required.`
          );
          return;
        }

        if (!maySubmit()) return;
        let report: ReturnType<typeof buildProfitabilityReport> | null = null;
        if (live) {
          const triangularEvaluation = AiArbitrageBotEngine.evaluateMarketOpportunity(
            {
              ...botConfig,
              strategies: { triangular: true, crossDex: false, flashLoan: false },
            },
            marketSnapshot
          );
          const pools = await forensicPoolAddresses(context.client, live);
          if (!maySubmit()) return;
          report = buildProfitabilityReport(
            live,
            context,
            BOT_QUOTE_VENUES,
            triangularEvaluation.breakdown?.netProfitUsd ?? null,
            params.minNetProfitTarget,
            Math.round(params.maxSlippageCap * 100),
            pools,
            {
              qualified: params.strategyTriangular && triangularEvaluation.qualified,
              reason: triangularEvaluation.disqualificationReason ?? triangularEvaluation.summary,
            }
          );
          const capturedReport = report;
          setForensicReports((previous) => [capturedReport, ...previous].slice(0, 50));
          addTerminalLog(
            "info",
            `[FORENSICS #${currentBlock}] ${report.coverage.candidatesScreened} candidates screened; ${report.coverage.fullyQuotedCandidates.join(", ")} shortlisted; ${report.coverage.feeTierPathsAttempted} fee-tier paths (${report.coverage.usablePaths} usable). Selected ${report.route}.`
          );
          addTerminalLog(
            "info",
            `[TRIANGULAR P&L #${currentBlock}] Swap delta after pool fees/impact: $${report.grossProfitAfterPoolFeesUsd.toFixed(4)} | Buffered L2 gas: $${report.gas.l2ScreeningUsd.toFixed(4)} | Net after known costs: $${report.estimatedNetAfterKnownCostsUsd.toFixed(4)} | L1/operator fees: unknown | Full execution simulation: not run. Accounting ${report.accountingConsistent === null ? "not compared" : report.accountingConsistent ? "matches" : "MISMATCH"}.`
          );
        }
        if (borrowed) {
          const usd = (wei: bigint) => Number(formatEther(wei)) * context.ethUsd;
          const net = usd(borrowed.edge) - (marketSnapshot.gasCostUsd?.triangular ?? 0);
          addTerminalLog(
            "info",
            `[TRIANGULAR #${currentBlock}] Best of ${borrowed.search.fullPathsVerified} flash-funded triangles: ${routeLabel(borrowed.cycle.tokens, BASE_FLASH_CHAIN.venues)} (${borrowed.cycle.hops.map((h) => poolLabel(h.pool)).join(" / ")}) borrowing ${formatEther(borrowed.principal)} WETH | Swap delta: $${usd(borrowed.cycle.amountOut - borrowed.principal).toFixed(2)} | Aave fee: -$${usd(borrowed.premium).toFixed(2)} | Net after estimated gas: $${net.toFixed(2)} | Target: $${params.minNetProfitTarget.toFixed(2)}.`
          );
        }
        if (crossDexQuote) {
          const owed = crossDexQuote.principal + crossDexQuote.premium;
          const net = crossDexQuote.wethOut - owed;
          addTerminalLog(
            "info",
            `[CROSS-DEX #${currentBlock}] Best pools: sell on ${spreadVenueLabel(crossDexQuote.sellVenue, crossDexQuote)}, buy on ${spreadVenueLabel(crossDexQuote.buyVenue, crossDexQuote)} | ${formatEther(crossDexQuote.wethOut)} WETH back vs ${formatEther(owed)} owed (${net >= 0n ? "+" : ""}${formatEther(net)} WETH before gas).`
          );
        }
        if (evalResult.strategy === "TRIANGULAR" && report?.accountingConsistent === false) {
          addTerminalLog(
            "danger",
            "[ACCOUNTING HELD] Independent output-minus-input calculation differs from engine; no dispatch."
          );
          return;
        }

        if (evalResult.qualified) {
          addTerminalLog(
            "success",
            `⚡ [BLOCK #${currentBlock}] OPPORTUNITY QUALIFIED: ${evalResult.summary} | Est. Net: +$${evalResult.projectedNetProfitUsd.toFixed(2)} (screening score: ${evalResult.confidenceScore}; execution simulation still required)`
          );
          if (evalResult.breakdown) {
            addTerminalLog(
              "info",
              `📊 [P&L TELEMETRY] Swap delta: $${evalResult.breakdown.grossProfitUsd.toFixed(2)} | Aave fee: -$${evalResult.breakdown.flashLoanFeeUsd.toFixed(2)} | Gas: -$${evalResult.breakdown.estimatedGasUsd.toFixed(2)} | Hurdle Floor: $${evalResult.breakdown.minProfitFloorUsd.toFixed(2)}`
            );
          }
          setBotStats((prev) => ({
            ...prev,
            opportunitiesDetected: prev.opportunitiesDetected + 1,
          }));

          if (params.autoSubmitTrades && params.isConnected && params.isBaseNetwork) {
            if (Date.now() / 1000 - Number(context.blockTimestamp) > 30) {
              addTerminalLog(
                "warn",
                "[DISPATCH HELD] Screening block is stale; wait for a fresh scan."
              );
              return;
            }
            const now = Date.now();
            if (isAutoDispatchingRef.current) {
              // Already awaiting wallet confirmation — do NOT fire a second popup!
              return;
            }
            if (now - lastDispatchTimeRef.current < 25_000) {
              // 25-second cooldown between auto-dispatches to avoid spam
              return;
            }

            if (evalResult.strategy === "CROSS_DEX" && !params.isAtomicRouter) {
              addTerminalLog(
                "warn",
                `⚠️ [HELD] Cross-DEX signal (+${evalResult.projectedNetProfitUsd.toFixed(2)} USD). Two-sided spreads run atomically through AtomicFlashArbitrageRouter: deploy it in '3. Flash Loans' tab.`
              );
              return;
            }

            if (
              (evalResult.strategy === "FLASH_LOAN" ||
                (evalResult.strategy === "TRIANGULAR" && borrowed)) &&
              !params.isAtomicRouter
            ) {
              addTerminalLog(
                "warn",
                `⚠️ [HELD] Flash loan signal (+${evalResult.projectedNetProfitUsd.toFixed(2)} USD). Deploy AtomicFlashArbitrageRouter in '3. Flash Loans' tab to enable autonomous execution.`
              );
              return;
            }

            addTerminalLog(
              "info",
              `[AUTO-DISPATCH] Checking ${evalResult.strategy} for wallet submission on Base.`
            );
            if (!maySubmit()) return;
            const current = botParamsRef.current;
            let submitted: Address | undefined;
            if (evalResult.strategy === "TRIANGULAR" && borrowed) {
              submitted = await current.handleExecuteLiveFlashLoan(maySubmit, {
                mid: borrowed.mid,
                maxWeth: params.triMaxBorrowWeth,
              });
            } else if (evalResult.strategy === "TRIANGULAR" && live) {
              submitted = await current.handleExecuteLiveTriangular(maySubmit);
            } else if (evalResult.strategy === "CROSS_DEX" && crossDexQuote) {
              submitted = await current.handleExecuteAtomicSpread(
                Number(formatEther(crossDexQuote.principal)),
                maySubmit
              );
            } else if (evalResult.strategy === "FLASH_LOAN") {
              submitted = await current.handleExecuteLiveFlashLoan(maySubmit);
            }
            setBotStats((prev) =>
              recordArbitrageSubmission(prev, submitted, evalResult.projectedNetProfitUsd)
            );
          } else if (!params.autoSubmitTrades) {
            addTerminalLog(
              "warn",
              `⚠️ Opportunity held: 'Auto-Submit to Wallet' is OFF. Enable toggle to execute automatically.`
            );
          } else if (!params.isConnected) {
            addTerminalLog(
              "warn",
              `⚠️ Opportunity held: Web3 wallet is disconnected. Connect wallet to auto-execute.`
            );
          }
        } else {
          // Disqualified / held for safety
          if (evalResult.disqualificationReason?.includes("safety ceiling")) {
            addTerminalLog(
              "danger",
              `🛑 [BLOCK #${currentBlock}] Gas Guard: ${evalResult.disqualificationReason}`
            );
          } else {
            addTerminalLog(
              "info",
              `🔍 [BLOCK #${currentBlock}] Scanned Base pools | ${evalResult.summary} | Anti-Loss: ${evalResult.disqualificationReason ?? "Holding for higher spread"}`
            );
          }
        }
      }
    };

    // Run first tick immediately on startup
    void runScanTick();
    const interval = setInterval(() => void runScanTick(), AUTOPILOT_SCAN_INTERVAL_MS);

    return () => {
      cancelled = true;
      clearInterval(interval);
      setTopQualified100Pair(null);
    };
  }, [isBotRunning, addTerminalLog]);

  const handleToggleBot = () => {
    if (!isBotRunning) {
      setIsBotRunning(true);
      addTerminalLog("success", "▶ AI Auto-Pilot STARTED. Continuous Base AMM scanning active.");
      toast.success("AI Arbitrage Auto-Pilot Started!", {
        description: `Targeting minimum profit of $${minNetProfitTarget.toLocaleString()} USD`,
      });
    } else {
      setIsBotRunning(false);
      addTerminalLog("warn", "⏹ AI Auto-Pilot PAUSED by user.");
      toast.info("AI Arbitrage Auto-Pilot Paused.");
    }
  };

  const handleDownloadLog = () => {
    const content = terminalLogs
      .map((l) => `[${l.time}] [${l.level.toUpperCase()}] ${l.message}`)
      .join("\n");
    const blob = new Blob([content], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `sd-arbitrage-bot-log-${Date.now()}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const filteredLogs = useMemo(() => {
    if (terminalChannel === "MATRIX_100") {
      return terminalLogs.filter(
        (l) =>
          l.message.includes("100-PAIR") ||
          l.message.includes("SPOT MATRIX") ||
          l.message.includes("SLEEP MODE") ||
          l.message.includes("PAPER MODE") ||
          l.message.includes("CAPITAL") ||
          l.message.includes("Kraken")
      );
    }
    if (terminalChannel === "FLASH_BASE") {
      return terminalLogs.filter(
        (l) =>
          l.message.includes("BLOCK #") ||
          l.message.includes("PRE-FLIGHT") ||
          l.message.includes("Base pools") ||
          l.message.includes("Aave")
      );
    }
    return terminalLogs;
  }, [terminalLogs, terminalChannel]);

  const currentMeta = ARBITRAGE_PAGE_META[activeArbitrageTab] || ARBITRAGE_PAGE_META.matrix;
  const CurrentIcon = currentMeta.icon;

  // What the Flash Loans button is waiting for. It stays clickable: Dispatch prices every route
  // again, so a click is a fresh check that sends only if a paying route has just appeared.
  const flashRoute = flashPreview.data?.kind === "route" ? flashPreview.data : null;
  const flashTargetValid = Number.isFinite(minNetProfitTarget) && minNetProfitTarget >= 0;
  const flashWaiting = !isConnected
    ? "Connect Your Wallet"
    : !flashTargetValid
      ? "Enter a Minimum Profit"
      : flashPreview.isError
        ? "Live Quote Unavailable: Check Again"
        : !flashPreview.data
          ? null
          : !flashRoute || flashRoute.edge <= 0n
            ? "No Profitable Route Right Now: Check Again"
            : flashBorrowAsset === "USDC" &&
                Number(formatUnits(flashRoute.edge, 6)) < minNetProfitTarget
              ? `Below Your $${minNetProfitTarget.toFixed(2)} Target: Check Again`
              : null;

  const triFundingChoice = (
    <div className="max-w-xs space-y-1">
      <Label htmlFor="triTabFunding">Funding</Label>
      <select
        id="triTabFunding"
        value={triTabFunding}
        disabled={isExecutingTri || isExecutingFlash}
        onChange={(e) => setTriTabFunding(e.target.value === "WALLET" ? "WALLET" : "FLASH")}
        className="h-9 w-full rounded-md border border-slate-200 bg-white px-2 text-sm"
      >
        <option value="FLASH">Aave flash loan</option>
        <option value="WALLET">My wallet ETH</option>
      </select>
    </div>
  );

  return (
    <div className="min-h-[calc(100vh-80px)] space-y-6 p-4 duration-500 animate-in fade-in md:p-8">
      {/* Launchpad Sub-Navigation */}
      <LaunchpadNav />

      {/* ── Active Page Breadcrumb & Context Navigation Bar ── */}
      <div className="shadow-xs flex flex-col gap-2 rounded-2xl border border-purple-100 bg-white/80 p-3.5 backdrop-blur-md md:flex-row md:items-center md:justify-between">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-semibold text-slate-400">Arbitrage Studio</span>
          <ChevronRight className="size-3.5 text-slate-300" />
          <Badge variant="outline" className={`font-bold ${currentMeta.badgeBg}`}>
            <CurrentIcon className="mr-1 size-3.5" />
            {currentMeta.category}
          </Badge>
          <ChevronRight className="size-3.5 text-slate-300" />
          <span className="font-extrabold text-slate-900">{currentMeta.shortLabel}</span>
          {activeArbitrageTab === "cedefi" && (
            <>
              <ChevronRight className="size-3.5 text-slate-300" />
              <Badge className="shadow-xs bg-purple-600 font-mono font-bold text-white">
                Active Pair: {selectedMatrixSymbol}
              </Badge>
            </>
          )}
        </div>

        {/* Quick Return & Fast-Switch Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          {showPrivateScanner && (
            <Button asChild variant="outline" size="sm">
              <Link to={`${basePath}/bot`}>
                <Lock className="mr-1.5 size-3.5" />
                Local engine
              </Link>
            </Button>
          )}
          {activeArbitrageTab !== "matrix" ? (
            <Button
              variant="outline"
              size="sm"
              onClick={handleBackToMatrix}
              className="border-emerald-300 bg-emerald-50 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
            >
              <ArrowLeft className="mr-1.5 size-3.5 text-emerald-600" />
              📊 Return to Pair Matrix
            </Button>
          ) : (
            <Button
              variant="outline"
              size="sm"
              onClick={() => handleTabChange("cedefi")}
              className="border-indigo-300 bg-indigo-50 text-xs font-bold text-indigo-800 hover:bg-indigo-100"
            >
              <Globe className="mr-1.5 size-3.5 text-indigo-600" />
              🌐 Open CeDeFi L2 Books ({selectedMatrixSymbol})
            </Button>
          )}
        </div>
      </div>

      {/* ── Main Dynamic Page Header (Changes Name & Purpose per Page) ── */}
      <div className="flex flex-col items-start justify-between gap-4 md:flex-row md:items-center">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1
              className={`bg-gradient-to-r ${currentMeta.gradient} flex items-center gap-2.5 bg-clip-text text-3xl font-black text-transparent`}
            >
              <CurrentIcon className="inline size-8 text-slate-800" />
              {activeArbitrageTab === "cedefi"
                ? `CeDeFi L2 Scanner: ${selectedMatrixSymbol}`
                : currentMeta.name}
            </h1>

            {activeArbitrageTab === "live" ? null : isBotRunning ? (
              <Badge className="flex items-center gap-1.5 border-emerald-500 bg-emerald-600 px-3 py-1 font-black text-white shadow-sm shadow-emerald-200">
                <span className="size-2 animate-ping rounded-full bg-white" />
                🤖 AI AUTO-PILOT ACTIVE
              </Badge>
            ) : isLiveMode ? (
              <Badge className="flex items-center gap-1.5 border-rose-500 bg-rose-600 px-3 py-1 font-black text-white shadow-sm shadow-rose-200">
                <span className="size-2 animate-ping rounded-full bg-white" />
                {activeArbitrageTab === "cedefi"
                  ? "EXCHANGE DESK · CONFIRMED ORDERS"
                  : "LIVE MAINNET"}
              </Badge>
            ) : (
              <Badge className="border-amber-300 bg-amber-100 font-bold text-amber-900">
                🧪 SANDBOX SIMULATION
              </Badge>
            )}

            <Badge
              variant="outline"
              className={`font-mono text-xs font-bold ${currentMeta.badgeBg}`}
            >
              {currentMeta.badge}
            </Badge>
          </div>
          <p className="mt-1 max-w-3xl text-sm text-slate-600">{currentMeta.subtitle}</p>
        </div>

        {/* Global Controls & Mode Toggle */}
        {activeArbitrageTab !== "live" && (
          <div className="flex flex-wrap items-center gap-2">
            {activeArbitrageTab === "cedefi" && (
              <Button
                size="sm"
                onClick={handleBackToMatrix}
                className="border-2 border-emerald-400 bg-emerald-600 font-black text-white shadow-sm hover:bg-emerald-700"
              >
                <ArrowLeft className="mr-1.5 size-4" /> 📊 Return to 100 Pairs
              </Button>
            )}

            <Button
              variant={isLiveMode ? "default" : "outline"}
              size="sm"
              onClick={() => setIsLiveMode(!isLiveMode)}
              className={
                isLiveMode
                  ? "border-rose-600 bg-rose-600 font-bold text-white hover:bg-rose-700"
                  : "border-slate-300 font-bold text-slate-700"
              }
            >
              {isLiveMode ? "⚡ Mode: Live Mainnet" : "🧪 Mode: Sandbox Simulation"}
            </Button>

            <a
              href={`https://basescan.org/address/${customBorrowerAddress}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Button
                variant="outline"
                size="sm"
                className="border-slate-300 text-slate-700 hover:bg-slate-50"
              >
                Borrower Contract <ExternalLink className="ml-1.5 size-3.5" />
              </Button>
            </a>
          </div>
        )}
      </div>

      {/* Network & Live Wallet Status Banner */}
      <Card
        className={`border ${
          isLiveMode
            ? "border-rose-200 bg-gradient-to-r from-rose-50/50 via-white to-amber-50/30"
            : "border-slate-200 bg-slate-50"
        } shadow-sm`}
      >
        <CardContent className="flex flex-col items-start justify-between gap-4 p-4 md:flex-row md:items-center">
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <div className="flex items-center gap-1.5">
              <Radio
                className={`size-3.5 ${
                  isConnected ? "animate-pulse text-emerald-500" : "text-slate-400"
                }`}
              />
              <span className="font-semibold text-slate-700">Wallet:</span>
              {isConnected && address ? (
                <span className="font-mono font-bold text-slate-900">
                  {address.substring(0, 6)}...{address.substring(address.length - 4)}
                </span>
              ) : (
                <span className="font-medium text-amber-600">Disconnected</span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <span className="font-semibold text-slate-700">Network:</span>
              {!isConnected ? (
                <span>Wallet disconnected</span>
              ) : isBaseNetwork ? (
                <Badge className="border-blue-300 bg-blue-100 font-bold text-blue-900">
                  🔵 Base (8453)
                </Badge>
              ) : (
                <Badge className="border-amber-300 bg-amber-100 font-bold text-amber-900">
                  ⚠️ Chain ID: {chainId ?? "None"}
                </Badge>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <Cpu className="size-3.5 text-purple-600" />
              <span className="font-semibold text-slate-700">Base Gas:</span>
              <span className="font-mono font-bold text-purple-900">
                {gasPriceData === undefined ? "Unavailable" : `${gasPriceGwei} Gwei`}
              </span>
            </div>

            {blockNumber && (
              <div className="hidden items-center gap-1.5 sm:flex">
                <span className="font-semibold text-slate-700">Base block:</span>
                <span className="font-mono text-slate-600">#{blockNumber.toString()}</span>
              </div>
            )}
          </div>

          {!isBaseNetwork && isConnected && (
            <Button
              size="sm"
              onClick={() => switchChain && switchChain({ chainId: BASE_CHAIN_ID })}
              disabled={isSwitchingChain}
              className="bg-blue-600 font-bold text-white hover:bg-blue-700"
            >
              Switch to Base Mainnet
            </Button>
          )}
        </CardContent>
      </Card>

      {/* Main Execution Tabs - Auto-Pilot Prominently Featured */}
      <Tabs value={activeArbitrageTab} onValueChange={handleTabChange} className="space-y-6">
        <TabsList className="grid h-auto w-full grid-cols-1 gap-1 border border-purple-100 bg-white/70 p-1 shadow-sm min-[380px]:grid-cols-2 sm:grid-cols-4 xl:grid-cols-8">
          <TabsTrigger
            value="matrix"
            className="flex h-auto items-center gap-2 whitespace-normal px-2.5 py-1.5 font-bold text-emerald-800 data-[state=active]:bg-emerald-600 data-[state=active]:text-white"
          >
            <Sparkles className="size-4 shrink-0" />
            📊 Pair Matrix
          </TabsTrigger>
          <TabsTrigger
            value="cedefi"
            className="flex h-auto items-center gap-2 whitespace-normal px-2.5 py-1.5 font-bold text-indigo-800 data-[state=active]:bg-indigo-600 data-[state=active]:text-white"
          >
            <Globe className="size-4 shrink-0" />
            🌐 CeDeFi L2 Books
          </TabsTrigger>
          <TabsTrigger
            value="autopilot"
            className="flex h-auto items-center gap-2 whitespace-normal px-2.5 py-1.5 font-bold text-purple-800 data-[state=active]:bg-purple-600 data-[state=active]:text-white"
          >
            <Bot className="size-4 shrink-0" />
            🤖 AI Auto-Pilot
          </TabsTrigger>
          <TabsTrigger
            value="triangular"
            className="flex h-auto items-center gap-2 whitespace-normal px-2.5 py-1.5 font-semibold text-slate-700 data-[state=active]:bg-purple-600 data-[state=active]:text-white"
          >
            <TrendingUp className="size-4 shrink-0" />
            1. Triangular
          </TabsTrigger>
          <TabsTrigger
            value="dualpool"
            className="flex h-auto items-center gap-2 whitespace-normal px-2.5 py-1.5 font-semibold text-slate-700 data-[state=active]:bg-indigo-600 data-[state=active]:text-white"
          >
            <Layers className="size-4 shrink-0" />
            2. Cross-DEX
          </TabsTrigger>
          <TabsTrigger
            value="flashloan"
            className="flex h-auto items-center gap-2 whitespace-normal px-2.5 py-1.5 font-semibold text-slate-700 data-[state=active]:bg-amber-600 data-[state=active]:text-white"
          >
            <Zap className="size-4 shrink-0" />
            3. Flash Loans
          </TabsTrigger>
          <TabsTrigger
            value="live"
            className="flex h-auto items-center gap-2 whitespace-normal px-2.5 py-1.5 font-bold text-rose-700 data-[state=active]:bg-rose-600 data-[state=active]:text-white"
          >
            <Radio className="size-4 shrink-0" />
            🔴 Live Desk
          </TabsTrigger>
          <TabsTrigger
            value="console"
            className="flex h-auto items-center gap-2 whitespace-normal px-2.5 py-1.5 font-semibold text-slate-700 data-[state=active]:bg-rose-600 data-[state=active]:text-white"
          >
            <Activity className="size-4 shrink-0" />
            4. Console ({txHistory.length})
          </TabsTrigger>
        </TabsList>

        {/* ── TAB: AI AUTO-PILOT DASHBOARD ── */}
        <TabsContent value="autopilot" className="space-y-6">
          {/* Top Performance Metric Cards */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <Card className="border-purple-100 bg-white shadow-sm">
              <CardHeader className="flex flex-row items-center justify-between pb-2">
                <CardTitle className="text-xs font-medium text-slate-500">
                  Auto-Pilot Status
                </CardTitle>
                <Bot className="size-4 text-purple-600" />
              </CardHeader>
              <CardContent>
                <div
                  className={`text-xl font-black ${
                    isBotRunning ? "text-emerald-600" : "text-slate-500"
                  }`}
                >
                  {isBotRunning ? "RUNNING" : "PAUSED"}
                </div>
                <p className="mt-1 text-[11px] text-slate-400">
                  {isBotRunning
                    ? `Scan starts every ${AUTOPILOT_SCAN_INTERVAL_MS / 1000}s unless the last is still running`
                    : "Click Start to activate"}
                </p>
              </CardContent>
            </Card>

            <Card className="border-blue-100 bg-white shadow-sm">
              <CardHeader className="flex flex-row items-center justify-between pb-2">
                <CardTitle className="text-xs font-medium text-slate-500">Total Scans</CardTitle>
                <Activity className="size-4 text-blue-600" />
              </CardHeader>
              <CardContent>
                <div className="text-xl font-black text-slate-900">
                  {botStats.scansCount.toLocaleString()}
                </div>
                <p className="mt-1 text-[11px] text-slate-400">Scans started this session</p>
              </CardContent>
            </Card>

            <Card className="border-amber-100 bg-white shadow-sm">
              <CardHeader className="flex flex-row items-center justify-between pb-2">
                <CardTitle className="text-xs font-medium text-slate-500">
                  Qualified Signals
                </CardTitle>
                <Zap className="size-4 text-amber-600" />
              </CardHeader>
              <CardContent>
                <div className="text-xl font-black text-amber-600">
                  {botStats.opportunitiesDetected}
                </div>
                <p className="mt-1 text-[11px] text-slate-400">Passed estimated-cost screening</p>
              </CardContent>
            </Card>

            <Card className="border-amber-200 bg-amber-50/30 shadow-sm">
              <CardHeader className="flex flex-row items-center justify-between pb-2">
                <CardTitle className="text-xs font-semibold text-amber-800">
                  Projected Edge of Submitted Transactions
                </CardTitle>
                <Flame className="size-4 text-amber-600" />
              </CardHeader>
              <CardContent>
                <div className="text-xl font-black text-amber-700">
                  +${botStats.projectedProfitUsd.toFixed(2)} USD
                </div>
                <p className="mt-1 text-[11px] text-amber-800/80">
                  {botStats.submittedTransactions} transactions submitted by the wallet. Projections
                  use the quotes available during screening.
                </p>
                <div className="mt-2 flex items-center justify-between rounded bg-amber-100/60 px-2 py-0.5 text-[10px] font-medium text-amber-900">
                  <span>Real Settled P&L:</span>
                  <span className="font-mono font-bold">Not tracked; check BaseScan</span>
                </div>
              </CardContent>
            </Card>

            <Card className="border-indigo-100 bg-white shadow-sm">
              <CardHeader className="flex flex-row items-center justify-between pb-2">
                <CardTitle className="text-xs font-medium text-slate-500">
                  Anti-Loss Guard
                </CardTitle>
                <ShieldCheck className="size-4 text-indigo-600" />
              </CardHeader>
              <CardContent>
                <div className="text-xl font-black text-indigo-600">Min-output enforced</div>
                <p className="mt-1 text-[11px] text-slate-400">
                  Swaps revert below the quoted minimum; a reverted transaction still pays gas.
                </p>
              </CardContent>
            </Card>
          </div>

          {/* Real Capital Custody & Settlement Destination Verifier */}
          <div className="rounded-xl border border-slate-200 bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 p-4 text-white shadow-md">
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
              <div className="flex items-center gap-2.5">
                <div className="flex size-9 items-center justify-center rounded-lg bg-emerald-500/20 text-emerald-400 ring-1 ring-emerald-500/40">
                  <ShieldCheck className="size-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-white">
                      Execution & Settlement Status
                    </span>
                    <Badge className="border-emerald-500/30 bg-emerald-500/20 text-[10px] text-emerald-300">
                      Receipt verification required
                    </Badge>
                  </div>
                  <p className="text-xs text-slate-300">
                    Quotes are estimates. Successful receipts and actual costs determine profit;
                    reverted transactions can still spend gas.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                {/* Destination 1: Kraken */}
                <div className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5">
                  <span className="size-2 animate-pulse rounded-full bg-emerald-400" />
                  <span className="text-slate-300">Kraken Spot:</span>
                  <span className="text-slate-300">Balance not verified</span>
                </div>

                {/* Destination 2: Web3 Wallet */}
                <div className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5">
                  <Wallet className="size-3.5 text-indigo-400" />
                  <span className="text-slate-300">Wallet:</span>
                  {address ? (
                    <a
                      href={`https://basescan.org/address/${address}`}
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono font-bold text-indigo-300 underline hover:text-white"
                    >
                      {address.slice(0, 6)}…{address.slice(-4)} ↗
                    </a>
                  ) : (
                    <span>Disconnected</span>
                  )}
                  <span className="text-[10px] text-slate-400">(selected on-chain recipient)</span>
                </div>
              </div>
            </div>

            <div className="mt-3 flex flex-col justify-between gap-2 border-t border-slate-800/80 pt-2 text-[11px] text-slate-400 md:flex-row md:items-center">
              <div className="flex items-center gap-1.5">
                <Lock className="size-3 text-amber-400" />
                <span>
                  <strong>Anti-Loss Guard:</strong> every dispatch is simulated on-chain first and
                  carries a minimum output. Session projections (+$
                  {botStats.projectedProfitUsd.toFixed(2)} USD) are estimates, not settled profit.
                </span>
              </div>
              <div className="shrink-0 font-mono text-slate-400">
                Router:{" "}
                <a
                  href={`https://basescan.org/address/${customBorrowerAddress}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-slate-300 underline"
                >
                  {customBorrowerAddress.slice(0, 6)}…{customBorrowerAddress.slice(-4)} ↗
                </a>
                {isBrowserRouterOverride && (
                  <>
                    {" "}
                    <span
                      className="text-amber-300"
                      title={`Saved in this browser, not the project's router ${DEPLOYED_ATOMIC_ROUTER}. Only use it if you deployed it.`}
                    >
                      (this browser only, not the project router)
                    </span>{" "}
                    <button
                      type="button"
                      onClick={resetToProjectRouter}
                      className="text-slate-300 underline hover:text-white"
                    >
                      Use project router
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Bot Controls Panel (5 cols) */}
            <div className="lg:col-span-5">
              <Card className="border-purple-100 shadow-sm">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-xl text-gray-900">
                    <Sliders className="size-5 text-purple-600" />
                    AI Auto-Pilot Controls
                  </CardTitle>
                  <CardDescription>
                    Configure profit targets, safety constraints, and automated execution rails.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  {/* Start / Pause Master Action */}
                  <div className="pt-1">
                    <Button
                      onClick={handleToggleBot}
                      size="lg"
                      className={`w-full text-base font-black shadow-md ${
                        isBotRunning
                          ? "bg-rose-600 text-white hover:bg-rose-700"
                          : "bg-gradient-to-r from-emerald-600 to-teal-600 text-white hover:from-emerald-700 hover:to-teal-700"
                      }`}
                    >
                      {isBotRunning ? (
                        <>
                          <Pause className="mr-2 size-5" /> ⏹ PAUSE AI AUTO-PILOT
                        </>
                      ) : (
                        <>
                          <Play className="mr-2 size-5" /> ▶ START AI AUTO-PILOT
                        </>
                      )}
                    </Button>
                  </div>

                  {/* Anti-Loss Guard 1: Min Net Profit Target */}
                  <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                    <div className="flex items-center justify-between">
                      <Label htmlFor="profitTarget" className="text-xs font-bold text-slate-800">
                        Min Net Profit Target (USD)
                      </Label>
                      <Badge className="bg-purple-100 font-mono text-xs font-bold text-purple-900">
                        ${minNetProfitTarget.toLocaleString()} USD
                      </Badge>
                    </div>
                    <Input
                      id="profitTarget"
                      type="number"
                      step="1"
                      value={minNetProfitTarget}
                      onChange={(e) => setMinNetProfitTarget(parseFloat(e.target.value) || 0)}
                      placeholder="e.g. 5.00"
                      className="bg-white font-mono text-sm"
                    />
                    <p className="text-[11px] text-slate-500">
                      Anti-Loss Guard: Trades generating less than this target are automatically
                      skipped.
                    </p>
                  </div>

                  {/* Anti-Loss Guard 2: Max Slippage Cap & Gas Ceiling */}
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                      <Label htmlFor="slippageCap" className="text-xs font-bold text-slate-800">
                        Max Slippage Cap
                      </Label>
                      <Input
                        id="slippageCap"
                        type="number"
                        step="0.05"
                        value={maxSlippageCap}
                        onChange={(e) => setMaxSlippageCap(parseFloat(e.target.value) || 0.2)}
                        className="bg-white font-mono text-xs"
                      />
                      <p className="text-[10px] text-slate-500">
                        {maxSlippageCap}% below the quote; not a price-impact cap
                      </p>
                    </div>

                    <div className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                      <Label htmlFor="gasCeiling" className="text-xs font-bold text-slate-800">
                        Max Gas Ceiling
                      </Label>
                      <Input
                        id="gasCeiling"
                        type="number"
                        step="0.005"
                        value={maxGasCeiling}
                        onChange={(e) => setMaxGasCeiling(parseFloat(e.target.value) || 0.01)}
                        className="bg-white font-mono text-xs"
                      />
                      <p className="text-[10px] text-slate-500">
                        {maxGasCeiling} Gwei max Base fee
                      </p>
                    </div>
                  </div>

                  {/* Strategy Selection Toggles */}
                  <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                    <span className="text-xs font-bold text-slate-800">Active Strategies</span>
                    <div className="space-y-2 text-xs">
                      <div className="flex items-center justify-between">
                        <Label
                          htmlFor="stratTri"
                          className="cursor-pointer font-medium text-slate-700"
                        >
                          1. Triangular Arbitrage (WETH/USDC/best-of-8)
                        </Label>
                        <Switch
                          id="stratTri"
                          checked={strategyTriangular}
                          onCheckedChange={setStrategyTriangular}
                        />
                      </div>
                      {strategyTriangular && (
                        <div className="space-y-1.5 border-l-2 border-purple-200 pl-3">
                          <div className="grid grid-cols-2 gap-2">
                            <div className="space-y-1">
                              <Label htmlFor="triFunding" className="text-[11px] text-slate-700">
                                Triangular funding
                              </Label>
                              <select
                                id="triFunding"
                                value={triFunding}
                                onChange={(e) =>
                                  setTriFunding(e.target.value === "WALLET" ? "WALLET" : "FLASH")
                                }
                                className="h-9 w-full rounded-md border border-slate-200 bg-white px-2 text-xs"
                              >
                                <option value="FLASH">Aave flash loan</option>
                                <option value="WALLET">Wallet ETH</option>
                              </select>
                            </div>
                            {triFunding === "FLASH" && (
                              <div className="space-y-1">
                                <Label
                                  htmlFor="triMaxBorrow"
                                  className="text-[11px] text-slate-700"
                                >
                                  Maximum borrow (WETH)
                                </Label>
                                <Input
                                  id="triMaxBorrow"
                                  type="number"
                                  min={0}
                                  step="1"
                                  value={Number.isFinite(triMaxBorrowWeth) ? triMaxBorrowWeth : ""}
                                  onChange={(e) => setTriMaxBorrowWeth(parseFloat(e.target.value))}
                                  className="h-9 bg-white font-mono text-xs"
                                />
                              </div>
                            )}
                          </div>
                          <p className="text-[10px] text-slate-500">
                            {triFunding === "FLASH"
                              ? "Checks every route with a small loan first, then finds the most profitable size for any that pays. Your wallet pays only gas."
                              : "Sized from your native ETH balance."}
                          </p>
                        </div>
                      )}
                      <div className="flex items-center justify-between">
                        <Label
                          htmlFor="stratCross"
                          className="cursor-pointer font-medium text-slate-700"
                        >
                          2. Cross-DEX Spread (Uniswap ↔ Aerodrome)
                        </Label>
                        <Switch
                          id="stratCross"
                          checked={strategyCrossDex}
                          onCheckedChange={setStrategyCrossDex}
                        />
                      </div>
                      {strategyCrossDex && (
                        <div className="space-y-1 border-l-2 border-purple-200 pl-3">
                          <Label htmlFor="crossMaxBorrow" className="text-[11px] text-slate-700">
                            Cross-DEX maximum borrow (WETH)
                          </Label>
                          <Input
                            id="crossMaxBorrow"
                            type="number"
                            min={0}
                            step="1"
                            value={Number.isFinite(crossMaxBorrowWeth) ? crossMaxBorrowWeth : ""}
                            onChange={(e) => setCrossMaxBorrowWeth(parseFloat(e.target.value))}
                            className="h-9 bg-white font-mono text-xs"
                          />
                          <p className="text-[10px] text-slate-500">
                            Finds the most profitable flash loan up to this amount. Your wallet pays
                            only gas.
                          </p>
                        </div>
                      )}
                      <div className="flex items-center justify-between">
                        <Label
                          htmlFor="stratFlash"
                          className="cursor-pointer font-medium text-slate-700"
                        >
                          3. Aave v3 Flash Borrow ($0 Collateral)
                        </Label>
                        <Switch
                          id="stratFlash"
                          checked={strategyFlashLoan}
                          onCheckedChange={setStrategyFlashLoan}
                        />
                      </div>
                      <div className="flex items-center justify-between border-t border-slate-200/80 pt-2">
                        <div>
                          <Label
                            htmlFor="stratMatrix"
                            className="cursor-pointer font-bold text-slate-800"
                          >
                            4. Spot Matrix (CeDeFi)
                          </Label>
                          <p className="text-[10px] text-slate-500">
                            {MATRIX_USD_PAIRS.length} USD-quoted pairs can qualify (of{" "}
                            {PAIR_MATRIX_DATA.length}) ·{" "}
                            {matrixExchangeLabels.length
                              ? matrixExchangeLabels.join(" • ")
                              : "exchange feed connecting"}{" "}
                            · {MATRIX_HURDLE_RANGE} net-edge hurdles
                          </p>
                        </div>
                        <Switch
                          id="stratMatrix"
                          checked={strategy100PairMatrix}
                          onCheckedChange={setStrategy100PairMatrix}
                        />
                      </div>
                    </div>
                  </div>

                  {/* 🌙 Sleep Mode: paper alerts only */}
                  <div className="shadow-xs rounded-xl border border-indigo-300 bg-gradient-to-r from-indigo-50/90 via-purple-50/50 to-white p-3">
                    <div className="flex items-center justify-between">
                      <div className="space-y-0.5 pr-2">
                        <div className="flex items-center gap-1.5">
                          <Moon className="size-4 animate-pulse text-indigo-600" />
                          <span className="text-xs font-black text-indigo-950">
                            🌙 Sleep Mode: Paper Alerts
                          </span>
                        </div>
                        <p className="text-[11px] leading-snug text-indigo-800">
                          Logs qualified spot-matrix spreads while this tab stays open. It never
                          places an order: cross-exchange execution needs funded accounts on both
                          exchanges. Base routes still follow Auto-Submit below.
                        </p>
                      </div>
                      <Switch
                        id="sleepMode"
                        checked={isSleepMode}
                        onCheckedChange={setIsSleepMode}
                        className="shrink-0 cursor-pointer data-[state=checked]:bg-indigo-600"
                      />
                    </div>
                  </div>

                  {/* Auto-Dispatch Toggle */}
                  <div className="rounded-xl border border-rose-200 bg-rose-50/50 p-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <span className="text-xs font-bold text-rose-900">
                          Auto-Submit to Wallet
                        </span>
                        <p className="text-[11px] text-rose-700">
                          Automatically sign and dispatch profitable opportunities
                        </p>
                      </div>
                      <Switch
                        id="autoSubmit"
                        checked={autoSubmitTrades}
                        onCheckedChange={setAutoSubmitTrades}
                      />
                    </div>
                  </div>
                </CardContent>
              </Card>
            </div>

            {/* Live Streaming Terminal (7 cols) */}
            <div className="space-y-4 lg:col-span-7">
              {/* 1-Click "Snatch That Money" Qualified Signal Banner */}
              {topQualified100Pair && (
                <div className="flex flex-col items-center justify-between gap-3 rounded-xl border border-emerald-500/60 bg-gradient-to-r from-emerald-950 via-slate-900 to-emerald-950/90 p-3 text-emerald-200 shadow-md sm:flex-row">
                  <div className="flex items-center gap-2.5">
                    <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500/20 text-emerald-400">
                      <Sparkles className="size-4 animate-spin" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-emerald-300 sm:text-sm">
                          ⚡ 100-PAIR SIGNAL: {topQualified100Pair.symbol}
                        </span>
                        <Badge className="border-emerald-400/40 bg-emerald-500/30 font-mono text-[10px] text-emerald-300">
                          {topQualified100Pair.buyExchange.toUpperCase()} ➔{" "}
                          {topQualified100Pair.sellExchange.toUpperCase()}
                        </Badge>
                      </div>
                      <p className="font-mono text-[11px] text-emerald-400/90">
                        Net Edge: +{topQualified100Pair.netPct} (Hurdle:{" "}
                        {topQualified100Pair.hurdlePct}) • Est. Net: +$
                        {topQualified100Pair.estProfitUsd.toFixed(2)} USD • Venue balances
                        unverified
                      </p>
                    </div>
                  </div>
                  <Button
                    size="sm"
                    onClick={() => handleSelectPairFromMatrix(topQualified100Pair.symbol)}
                    className="w-full shrink-0 cursor-pointer bg-emerald-500 text-xs font-black text-slate-950 shadow-md hover:bg-emerald-400 sm:w-auto"
                  >
                    <Zap className="mr-1.5 size-3.5 fill-current" />
                    {isSleepMode ? "Paper alert · View pair" : "View pair"}
                  </Button>
                </div>
              )}

              <ProfitabilityForensicsPanel
                reports={forensicReports}
                onCompareSizes={async (report) => {
                  const block = await BASE_QUOTE_CLIENT.getBlock({
                    blockNumber: BigInt(report.block.number),
                  });
                  if (block.hash !== report.block.hash)
                    throw new Error("Recorded block is no longer canonical.");
                  return compareForensicSizes(BASE_QUOTE_CLIENT, report);
                }}
              />

              <Card className="flex h-full flex-col justify-between border-slate-800 bg-slate-950 text-slate-100 shadow-md">
                <CardHeader className="flex flex-col gap-2.5 border-b border-slate-800 pb-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-center gap-2">
                    <Terminal className="size-4 text-emerald-400" />
                    <CardTitle className="font-mono text-sm text-slate-200">
                      Live Scanner Terminal & Telemetry
                    </CardTitle>
                    {isBotRunning && (
                      <Badge className="animate-pulse border-emerald-800 bg-emerald-950 font-mono text-[10px] text-emerald-400">
                        STREAMING
                      </Badge>
                    )}
                    {isSleepMode && (
                      <Badge className="flex items-center gap-1 border-indigo-700 bg-indigo-950/80 font-mono text-[10px] text-indigo-300">
                        <Moon className="size-2.5 animate-pulse text-indigo-400" />
                        SLEEP ALERTS: ON (PAPER)
                      </Badge>
                    )}
                  </div>

                  {/* Channel Filter Pills & Action Buttons */}
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900/80 p-0.5 text-[10px]">
                      <button
                        type="button"
                        onClick={() => setTerminalChannel("ALL")}
                        className={`cursor-pointer rounded px-2 py-0.5 font-mono font-bold transition-colors ${
                          terminalChannel === "ALL"
                            ? "bg-emerald-600 text-white"
                            : "text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        All
                      </button>
                      <button
                        type="button"
                        onClick={() => setTerminalChannel("MATRIX_100")}
                        className={`cursor-pointer rounded px-2 py-0.5 font-mono font-bold transition-colors ${
                          terminalChannel === "MATRIX_100"
                            ? "bg-purple-600 text-white"
                            : "text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        Pair Matrix
                      </button>
                      <button
                        type="button"
                        onClick={() => setTerminalChannel("FLASH_BASE")}
                        className={`cursor-pointer rounded px-2 py-0.5 font-mono font-bold transition-colors ${
                          terminalChannel === "FLASH_BASE"
                            ? "bg-amber-600 text-white"
                            : "text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        Base Flash
                      </button>
                    </div>

                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={handleDownloadLog}
                      className="h-7 text-xs text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                    >
                      <Download className="mr-1 size-3" /> Export
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setTerminalLogs([])}
                      className="h-7 text-xs text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                    >
                      <Trash2 className="mr-1 size-3" /> Clear
                    </Button>
                  </div>
                </CardHeader>

                <CardContent className="flex-1 p-4">
                  <div className="scrollbar-thin scrollbar-thumb-slate-700 h-[430px] select-text space-y-1.5 overflow-y-auto font-mono text-xs leading-relaxed">
                    {filteredLogs.map((log) => (
                      <div
                        key={log.id}
                        className={`flex items-start gap-2 ${
                          log.level === "success"
                            ? "font-semibold text-emerald-400"
                            : log.level === "warn"
                              ? "text-amber-400"
                              : log.level === "danger"
                                ? "font-semibold text-rose-400"
                                : "text-slate-300"
                        }`}
                      >
                        <span className="shrink-0 text-slate-500">[{log.time}]</span>
                        <span className="break-all">{log.message}</span>
                      </div>
                    ))}
                    <div ref={terminalEndRef} />
                  </div>
                </CardContent>

                <div className="flex items-center justify-between border-t border-slate-800 px-4 py-2.5 text-[11px] text-slate-400">
                  <span>
                    Status:{" "}
                    <span
                      className={isBotRunning ? "font-bold text-emerald-400" : "text-slate-500"}
                    >
                      {isBotRunning ? "Scanning active Base blocks" : "Idle"}
                    </span>
                  </span>
                  <span>
                    Target:{" "}
                    <span className="font-mono text-slate-200">
                      &gt;${minNetProfitTarget.toLocaleString()} USD
                    </span>
                  </span>
                </div>
              </Card>
            </div>
          </div>
        </TabsContent>

        {/* ── TAB: 100-PAIR SPOT ARBITRAGE MATRIX ── */}
        <TabsContent value="matrix" className="space-y-6">
          <PairMatrix100 snapshot={cefiStream.snapshot} onSelectPair={handleSelectPairFromMatrix} />
        </TabsContent>

        {/* ── TAB: CEDEFI & INSTITUTIONAL CEFI L2 ORDER BOOKS ── */}
        <TabsContent value="cedefi" className="space-y-6">
          <CeDeFiStudio
            initialSymbol={selectedMatrixSymbol}
            onSelectSymbol={handleSelectSymbol}
            onBackToMatrix={handleBackToMatrix}
            onRecordTx={(tx) => {
              const newTx: LiveTransactionRecord = {
                id: `tx-${Date.now()}`,
                txHash: tx.txHash,
                type: tx.type,
                summary: tx.summary,
                timestamp: new Date().toLocaleTimeString(),
                status: "CONFIRMED",
                explorerUrl: tx.explorerUrl,
              };
              setTxHistory((prev) => [newTx, ...prev]);
            }}
          />
        </TabsContent>

        {/* ── TAB: KRAKEN ↔ ALPACA LIVE DESK ── */}
        <TabsContent value="live" className="space-y-6">
          <LiveDeskTab
            symbol={cleanSymbol}
            snapshot={cefiStream.snapshot}
            onSelectSymbol={(symbol) =>
              navigate(`${basePath}/live-desk/${symbol.replace("/", "-")}`)
            }
          />
        </TabsContent>

        {/* ── TAB 1: TRIANGULAR ARBITRAGE SOLVER ── */}
        <TabsContent value="triangular" className="space-y-6">
          {triTabFunding === "FLASH" ? (
            <TriangularFlashPanel
              fundingChoice={triFundingChoice}
              maximum={triTabMaxBorrow}
              onMaximumChange={setTriTabMaxBorrow}
              minProfit={minNetProfitTarget}
              onMinProfitChange={setMinNetProfitTarget}
              quote={triFlashQuote.data}
              isLoading={triFlashQuote.isLoading}
              isError={triFlashQuote.isError}
              isFetching={triFlashQuote.isFetching}
              onRefresh={() => void triFlashQuote.refetch()}
              labelRoute={(row) => routeLabel(row.tokens, BASE_FLASH_CHAIN.venues)}
              walletProblem={
                !isConnected
                  ? "Connect your wallet to execute."
                  : !isBaseNetwork
                    ? "Switch your wallet to Base to execute."
                    : !isAtomicRouter
                      ? "Set the atomic flash router in the Flash Loans tab to execute."
                      : null
              }
              isExecuting={isExecutingFlash}
              onExecute={() => {
                if (triFlashQuote.data?.kind !== "route") return;
                void handleExecuteLiveFlashLoan(undefined, {
                  mid: triFlashQuote.data.mid,
                  maxWeth: triTabMaxBorrow,
                });
              }}
            />
          ) : (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <div className="lg:col-span-7">
                <Card className="border-purple-100 shadow-sm">
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2 text-xl text-gray-900">
                      <TrendingUp className="size-5 text-purple-600" />
                      Triangular Cycle: {triSymbols.join(" ➔ ")}
                    </CardTitle>
                    <CardDescription>
                      Native ETH funds a 3-hop swap on Base Uniswap V3 SwapRouter02 (
                      {UNISWAP_V3_ROUTER_BASE.substring(0, 10)}...), searching both cycle directions
                      and smaller trade sizes. The output returns to your wallet as WETH.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    {triFundingChoice}
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div className="space-y-2">
                        <Label htmlFor="initialWeth">Maximum Capital (native ETH)</Label>
                        <p className="text-[11px] text-slate-500">
                          Wallet-funded ETH in; WETH out.{" "}
                          {typeof triNativeBalance === "bigint"
                            ? `Available: ${formatEther(triNativeBalance)} ETH before gas.`
                            : "Native ETH balance is checked before signing."}
                        </p>
                        <Input
                          id="initialWeth"
                          type="number"
                          min={0}
                          step="0.000001"
                          value={triInitialWeth}
                          disabled={isExecutingTri}
                          onChange={(e) => {
                            setTriAutoSize(false);
                            setTriInitialWeth(parseFloat(e.target.value) || 0);
                          }}
                        />
                        <p className="text-[11px] text-slate-500">
                          {triAutoSize ? "Wallet-funded default" : "Manual amount"}
                          {triWalletDefault
                            ? `: ${formatEther(triWalletDefault.reserveWei)} ETH reserved for fees; size capped at 1 ETH.`
                            : ": connect on Base to size from your ETH balance."}
                        </p>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={!triWalletDefault || isExecutingTri}
                          onClick={() => setTriAutoSize(true)}
                        >
                          Use wallet-funded default
                        </Button>
                      </div>

                      <div className="space-y-2">
                        <Label htmlFor="slippage">Slippage Tolerance (BPS)</Label>
                        <Input
                          id="slippage"
                          type="number"
                          disabled={isExecutingTri}
                          value={Number.isFinite(triSlippageBps) ? triSlippageBps : ""}
                          min={0}
                          max={10000}
                          step={1}
                          onChange={(e) =>
                            setTriSlippageBps(e.target.value === "" ? NaN : Number(e.target.value))
                          }
                        />
                        <p className="text-[11px] text-gray-500">
                          {Number.isFinite(triSlippageBps) ? triSlippageBps : "—"} bps ={" "}
                          {Number.isFinite(triSlippageBps)
                            ? (triSlippageBps / 100).toFixed(2)
                            : "—"}
                          % output tolerance; the profit floor also applies.
                        </p>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="triProfitTarget">Minimum Net Profit (USD)</Label>
                      <Input
                        id="triProfitTarget"
                        type="number"
                        min={0}
                        step="0.01"
                        value={Number.isFinite(minNetProfitTarget) ? minNetProfitTarget : ""}
                        disabled={isExecutingTri}
                        onChange={(e) =>
                          setMinNetProfitTarget(
                            e.target.value === "" ? NaN : Number(e.target.value)
                          )
                        }
                      />
                      <p className="text-[11px] text-slate-500">
                        Your target is applied after costs. A lower target still requires positive
                        net profit and the final fee check.
                      </p>
                    </div>
                    <p className="text-xs text-slate-500" role="status">
                      {triModeled
                        ? "Modeled rates you entered. This estimate is not executable."
                        : triLiveSnapshot
                          ? `Best live quote: ${triLiveSnapshot.quote.tradeWeth} ETH at Base block #${
                              triLiveSnapshot.context.blockNumber
                            }; refreshes every 10 seconds. Pool fees and price impact are included.`
                          : triQuote.status === "loading"
                            ? "Loading a pinned live quote for the entered size..."
                            : "Fresh live quote unavailable. No executable estimate is shown."}
                    </p>
                    <Button
                      variant="outline"
                      disabled={isExecutingTri}
                      onClick={() => {
                        setTriModeled(false);
                        setTriRefresh((n) => n + 1);
                      }}
                    >
                      {triModeled ? "Use live quotes" : "Refresh live quote"}
                    </Button>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                      <div className="space-y-2">
                        <Label htmlFor="wethPrice">
                          Leg 1: {triSymbols[0]}/{triSymbols[1]}
                        </Label>
                        <Input
                          id="wethPrice"
                          type="number"
                          disabled={isExecutingTri}
                          value={triWethUsdcPrice}
                          onChange={(e) => {
                            setTriWethUsdcPrice(parseFloat(e.target.value) || 0);
                            setTriModeled(true);
                          }}
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="usdcMid">
                          Leg 2: {triSymbols[1]}/{triSymbols[2]}
                        </Label>
                        <Input
                          id="usdcMid"
                          type="number"
                          step="0.000001"
                          disabled={isExecutingTri}
                          value={triUsdcMidRate}
                          onChange={(e) => {
                            setTriUsdcMidRate(parseFloat(e.target.value) || 0);
                            setTriModeled(true);
                          }}
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="midWeth">
                          Leg 3: {triSymbols[2]}/{triSymbols[3]}
                        </Label>
                        <Input
                          id="midWeth"
                          type="number"
                          step="0.000001"
                          disabled={isExecutingTri}
                          value={triMidWethRate}
                          onChange={(e) => {
                            setTriMidWethRate(parseFloat(e.target.value) || 0);
                            setTriModeled(true);
                          }}
                        />
                      </div>
                    </div>

                    {isLiveMode && (
                      <Alert className="border-rose-200 bg-rose-50 text-rose-900">
                        <AlertTriangle className="size-4 text-rose-600" />
                        <AlertTitle className="text-xs font-bold uppercase tracking-wider">
                          Profit-Checked Wallet Execution
                        </AlertTitle>
                        <AlertDescription className="text-xs">
                          A fresh route must cover your ${minNetProfitTarget.toFixed(2)} minimum net
                          profit and network fees before requesting a wallet signature. Successful
                          output is WETH; reverted transactions can still spend gas.
                        </AlertDescription>
                      </Alert>
                    )}
                  </CardContent>
                </Card>
              </div>

              <div className="lg:col-span-5">
                <Card className="flex h-full flex-col justify-between border-purple-100 bg-gradient-to-br from-white to-purple-50/40 shadow-sm">
                  <CardHeader>
                    <CardTitle className="text-lg text-gray-900">
                      Yield Breakdown & Execution
                    </CardTitle>
                    <CardDescription>
                      {triModeled
                        ? "Modeled return with assumed 0.30% per-hop fees and $0.08 gas"
                        : "Live output after pool fees and price impact; L1 fees checked before signing"}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    {triangularResult && (
                      <div className="space-y-2 rounded-xl border border-purple-100 bg-white p-4 text-xs">
                        <div className="flex justify-between text-gray-500">
                          <span>Starting Capital:</span>
                          <span className="font-mono font-bold text-gray-900">
                            {triangularResult.initialCapital.toFixed(8)} WETH
                          </span>
                        </div>
                        <div className="flex justify-between text-gray-500">
                          <span>Terminal Output:</span>
                          <span className="font-mono text-purple-700">
                            {triangularResult.terminalCapital.toFixed(8)} WETH
                          </span>
                        </div>
                        <div className="flex justify-between text-gray-500">
                          <span>{triModeled ? "Assumed gas:" : "Buffered L2 gas estimate:"}</span>
                          <span className="font-mono text-slate-700">
                            -${triangularResult.gasCostUsd.toFixed(4)} USD
                          </span>
                        </div>
                        <div className="flex items-center justify-between border-t pt-2 text-sm">
                          <span className="font-bold text-gray-900">
                            {triModeled ? "Modeled Net:" : "Estimated Net (L2 screening):"}
                          </span>
                          <span
                            className={`font-mono text-lg font-black ${
                              triangularResult.arbitrageDetected
                                ? "text-emerald-600"
                                : "text-rose-600"
                            }`}
                          >
                            {triangularResult.netProfit >= 0 ? "+" : ""}
                            {triangularResult.netProfit.toFixed(8)} WETH (
                            {(triangularResult.roiBps / 100).toFixed(2)}%)
                          </span>
                        </div>
                      </div>
                    )}

                    <p className="text-xs text-slate-600">
                      {triModeled
                        ? "Switch to live quotes to check execution."
                        : !triLiveSnapshot
                          ? "Waiting for a fresh size-matched quote."
                          : triUnderfunded
                            ? "Insufficient native ETH for the entered size plus gas."
                            : triangularResult &&
                                triangularResult.netProfit * triLiveSnapshot.context.ethUsd <
                                  minNetProfitTarget
                              ? "Quote is below the minimum net profit; execution is held."
                              : "Execution requires the minimum profit plus verified L2 and L1 fees. Wallet signing is required."}
                    </p>
                    {triLiveSnapshot?.search && (
                      <div className="space-y-2 rounded-lg border border-purple-100 bg-white p-3 text-xs">
                        <p className="font-semibold">Live route search</p>
                        <p>
                          {triLiveSnapshot.search.candidates} assets · 2 directions ·{" "}
                          {triLiveSnapshot.search.sizesWei.length} sizes ·{" "}
                          {triLiveSnapshot.search.routesScreened} routes screened ·{" "}
                          {triLiveSnapshot.search.fullPathsVerified} complete paths verified.
                        </p>
                        {triLiveSnapshot.search.rpcUnavailable > 0 && (
                          <p className="text-amber-700">
                            RPC errors left {triLiveSnapshot.search.rpcUnavailable} quotes
                            unavailable; search coverage is incomplete.
                          </p>
                        )}
                        <p>
                          Search limit: {formatEther(triLiveSnapshot.search.effectiveMaxWei)} ETH.
                          Estimated net includes buffered L2 gas; L1 fees and execution still
                          require verification.
                        </p>
                        <p>
                          {
                            triLiveSnapshot.search.rows.filter(
                              (r) =>
                                r.netAfterL2Wei > 0n &&
                                Number(formatEther(r.netAfterL2Wei)) *
                                  triLiveSnapshot.context.ethUsd >=
                                  minNetProfitTarget
                            ).length
                          }{" "}
                          routes above the current profit target after L2 screening.
                        </p>
                        <div className="overflow-x-auto">
                          <table className="w-full text-left">
                            <thead>
                              <tr>
                                <th>Cycle</th>
                                <th>Size ETH</th>
                                <th>Est. net USD</th>
                              </tr>
                            </thead>
                            <tbody>
                              {triLiveSnapshot.search.rows.slice(0, 5).map((r, i) => (
                                <tr key={i}>
                                  <td>
                                    {r.direction === "WETH_MID_USDC_WETH"
                                      ? `WETH → ${r.candidate.symbol} → USDC → WETH`
                                      : `WETH → USDC → ${r.candidate.symbol} → WETH`}
                                  </td>
                                  <td>{formatEther(r.principal)}</td>
                                  <td>
                                    {(
                                      Number(formatEther(r.netAfterL2Wei)) *
                                      triLiveSnapshot.context.ethUsd
                                    ).toFixed(6)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                    <div className="space-y-2 pt-2">
                      <Button
                        onClick={() => handleExecuteLiveTriangular()}
                        disabled={
                          triUnderfunded ||
                          isExecutingTri ||
                          !isConnected ||
                          !isBaseNetwork ||
                          !triLiveSnapshot ||
                          !triangularResult ||
                          triangularResult.netProfit <= 0 ||
                          !Number.isFinite(minNetProfitTarget) ||
                          minNetProfitTarget < 0 ||
                          !Number.isInteger(triSlippageBps) ||
                          triSlippageBps < 0 ||
                          triSlippageBps > 10000 ||
                          triangularResult.netProfit * triLiveSnapshot.context.ethUsd <
                            minNetProfitTarget
                        }
                        className="h-auto min-h-11 w-full whitespace-normal bg-gradient-to-r from-purple-600 to-rose-600 py-2.5 text-center font-bold text-white shadow-md hover:from-purple-700 hover:to-rose-700"
                        size="lg"
                      >
                        {isExecutingTri ? (
                          <>
                            <Loader2 className="mr-2 size-4 animate-spin" />
                            Checking route and fees...
                          </>
                        ) : (
                          <>
                            <Zap className="mr-2 size-4" />⚡ Execute Live Triangular Cycle
                          </>
                        )}
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              </div>
            </div>
          )}
          <RecentWinners
            weth={BASE_FLASH_CHAIN.venues.weth}
            usdc={BASE_FLASH_CHAIN.venues.usdc}
            candidates={BASE_FLASH_CHAIN.venues.candidates}
          />
        </TabsContent>

        {/* ── TAB 2: CROSS-DEX SPREADS ── */}
        <TabsContent value="dualpool" className="space-y-6">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <Card className="border-indigo-100 shadow-sm">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-xl text-gray-900">
                    <Layers className="size-5 text-indigo-600" />
                    Uniswap V3 vs. Aerodrome Base Spread
                  </CardTitle>
                  <CardDescription>
                    Monitors price divergence across Base liquidity pools. Execute individual buy
                    and sell legs directly on-chain.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <p className="text-xs text-slate-500">
                    {liveRatesStatus === "live"
                      ? `Starting prices come from the live round trip at ${dualUnits} ETH: what selling receives on one pool and what buying back costs on the other, before each pool's live fee. Edit to model other prices.`
                      : liveRatesStatus === "loading"
                        ? "Loading live Base rates..."
                        : "Live Base rates unavailable: these are placeholder numbers, not market prices."}
                  </p>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor="uniswapPrice">Uniswap V3 Price ($)</Label>
                      <Input
                        id="uniswapPrice"
                        type="number"
                        value={dualPoolAPrice}
                        onChange={(e) => setDualPoolAPrice(parseFloat(e.target.value) || 0)}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="aeroPrice">Aerodrome Price ($)</Label>
                      <Input
                        id="aeroPrice"
                        type="number"
                        value={dualPoolBPrice}
                        onChange={(e) => setDualPoolBPrice(parseFloat(e.target.value) || 0)}
                      />
                    </div>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="dualUnits">Trade Capital (Units / ETH)</Label>
                    <Input
                      id="dualUnits"
                      type="number"
                      step="0.5"
                      value={dualUnits}
                      onChange={(e) => setDualUnits(parseFloat(e.target.value) || 0)}
                    />
                  </div>
                  {dualPoolResult && (
                    <div
                      className="space-y-1 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600"
                      data-testid="what-if-model"
                    >
                      <p className="font-bold uppercase tracking-wider text-slate-500">
                        What-if model (your prices, not a quote)
                      </p>
                      <div className="flex justify-between gap-3">
                        <span>Sell on {modelSellsOnUniswap ? "Uniswap" : "Aerodrome"} at:</span>
                        <span className="font-mono">${dualPoolResult.sellPrice.toFixed(2)}</span>
                      </div>
                      <div className="flex justify-between gap-3">
                        <span>Buy back on {modelSellsOnUniswap ? "Aerodrome" : "Uniswap"} at:</span>
                        <span className="font-mono">${dualPoolResult.buyPrice.toFixed(2)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span>Gross spread:</span>
                        <span className="font-mono">${dualPoolResult.grossUsd.toFixed(2)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span>
                          Pool fees ({(dualPoolResult.sellFeeRate * 100).toFixed(4)}% /{" "}
                          {(dualPoolResult.buyFeeRate * 100).toFixed(4)}%):
                        </span>
                        <span className="font-mono">${dualPoolResult.feesUsd.toFixed(2)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span>Modelled net:</span>
                        <span
                          className={`font-mono font-bold ${dualPoolResult.netUsd > 0 ? "text-emerald-600" : "text-rose-600"}`}
                        >
                          {dualPoolResult.netUsd >= 0 ? "+" : "-"}$
                          {Math.abs(dualPoolResult.netUsd).toFixed(2)}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500">
                        Follows the live direction. Untouched, it matches the live round trip; type
                        other prices to see what it would take to profit. Nothing is traded from it:
                        every swap's minimum comes from a fresh quote.
                      </p>
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>

            <div className="lg:col-span-5">
              <Card className="flex h-full flex-col justify-between border-indigo-100 bg-gradient-to-br from-white to-indigo-50/40 shadow-sm">
                <CardHeader>
                  <CardTitle className="text-lg text-gray-900">Optimal Route & Execution</CardTitle>
                  <CardDescription>Directional arbitrage recommendation</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  {atomicRoute.status === "ready" ? (
                    (() => {
                      const q = atomicRoute.quote;
                      const net = q.wethOut - q.principal;
                      const usdPerEth =
                        Number(formatUnits(q.usdcMid, 6)) / Number(formatEther(q.principal));
                      // Leg 2 spends 99.95% of leg 1's USDC; the rest stays in the wallet.
                      const leftover = q.usdcMid - spreadLeg2Input(q.usdcMid);
                      const leftoverUsd = Number(formatUnits(leftover, 6));
                      const netUsd = Number(formatEther(net)) * usdPerEth + leftoverUsd;
                      const profitable = netUsd > 0;
                      const sellName = spreadVenueLabel(q.sellVenue, q);
                      const buyName = spreadVenueLabel(q.buyVenue, q);
                      return (
                        <>
                          <div
                            className="space-y-2 rounded-xl border border-indigo-100 bg-white p-4 text-xs"
                            data-testid="live-round-trip"
                          >
                            <p className="font-bold uppercase tracking-wider text-slate-500">
                              Live round trip ({formatEther(q.principal)} ETH, both swaps)
                            </p>
                            <div className="flex justify-between gap-3 text-gray-500">
                              <span>Sell on {sellName}:</span>
                              <span className="font-mono text-slate-700">
                                {Number(formatUnits(q.usdcMid, 6)).toFixed(2)} USDC
                              </span>
                            </div>
                            <div className="flex justify-between gap-3 text-gray-500">
                              <span>Buy back on {buyName}:</span>
                              <span className="font-mono text-slate-700">
                                {Number(formatEther(q.wethOut)).toFixed(6)} ETH
                              </span>
                            </div>
                            <div className="flex justify-between gap-3 text-gray-500">
                              <span>ETH back vs sold:</span>
                              <span className="font-mono text-slate-700">
                                {net > 0n ? "+" : ""}
                                {Number(formatEther(net)).toFixed(6)} ETH
                              </span>
                            </div>
                            <div className="flex justify-between gap-3 text-gray-500">
                              <span>USDC kept (0.05% buffer):</span>
                              <span className="font-mono text-slate-700">
                                +{leftoverUsd.toFixed(2)} USDC
                              </span>
                            </div>
                            <div className="flex items-center justify-between border-t pt-2 text-sm">
                              <span className="font-bold text-gray-900">Net Before Gas:</span>
                              <span
                                className={`font-mono text-lg font-black ${profitable ? "text-emerald-600" : "text-rose-600"}`}
                              >
                                {netUsd >= 0 ? "+" : "-"}${Math.abs(netUsd).toFixed(2)}
                              </span>
                            </div>
                            <p className="text-[11px] text-gray-400">
                              Quoted at block #{atomicRoute.block.toString()}; refreshes every 20 s.
                              Pool fees and price impact are included.
                            </p>
                          </div>

                          <div
                            className={`rounded-xl border p-4 text-center ${
                              profitable
                                ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                                : "border-slate-200 bg-slate-50 text-slate-700"
                            }`}
                          >
                            <p className="text-xs font-bold uppercase tracking-wider">
                              Optimal Route
                            </p>
                            <p className="mt-1 text-sm font-black">
                              {profitable
                                ? `🛒 SELL ON ${sellName.toUpperCase()} ➔ BUY ON ${buyName.toUpperCase()}`
                                : "⚠️ SPREAD BELOW PROFIT THRESHOLD"}
                            </p>
                            {!profitable && (
                              <p className="mt-1 text-[11px]">
                                Least-losing direction: sell on {sellName}, buy back on {buyName}.
                              </p>
                            )}
                          </div>

                          <div className="grid grid-cols-1 gap-2 pt-2 sm:grid-cols-2">
                            <Button
                              onClick={() => handleExecuteLiveSpreadLeg("SELL")}
                              disabled={isExecutingSpread || !isConnected}
                              variant="outline"
                              size="sm"
                              className="h-auto min-h-9 whitespace-normal border-purple-300 py-2 text-center font-bold text-purple-900 hover:bg-purple-50"
                            >
                              ⚡ Leg 1: Sell {dualUnits} ETH → USDC on {sellName}
                            </Button>
                            <Button
                              onClick={() => handleExecuteLiveSpreadLeg("BUY")}
                              disabled={isExecutingSpread || !isConnected}
                              variant="outline"
                              size="sm"
                              className="h-auto min-h-9 whitespace-normal border-indigo-300 py-2 text-center font-bold text-indigo-900 hover:bg-indigo-50"
                            >
                              ⚡ Leg 2: Buy ETH with USDC on {buyName}
                            </Button>
                          </div>
                        </>
                      );
                    })()
                  ) : (
                    <p
                      role="status"
                      className="rounded-xl border border-indigo-100 bg-white p-4 text-xs text-slate-500"
                    >
                      {atomicRoute.status === "loading"
                        ? "Quoting Uniswap V3 and every Aerodrome pool on Base..."
                        : "No live quote for this size. The swap buttons appear once one quotes."}
                    </p>
                  )}
                  <div
                    className="rounded-xl border border-slate-200 bg-white p-3 text-xs"
                    data-testid="atomic-route"
                  >
                    <p className="font-bold uppercase tracking-wider text-slate-500">
                      Atomic route (live quote, {dualUnits} WETH)
                    </p>
                    {atomicRoute.status === "ready" ? (
                      (() => {
                        const q = atomicRoute.quote;
                        const owed = q.principal + q.premium;
                        const net = q.wethOut - owed;
                        return (
                          <div className="mt-1 space-y-1 text-slate-700">
                            <p>
                              Sell on{" "}
                              <span className="font-semibold">
                                {spreadVenueLabel(q.sellVenue, q)}
                              </span>
                              , buy back on{" "}
                              <span className="font-semibold">
                                {spreadVenueLabel(q.buyVenue, q)}
                              </span>
                            </p>
                            <p className="font-mono">
                              Returns {Number(formatEther(q.wethOut)).toFixed(6)} WETH vs{" "}
                              {Number(formatEther(owed)).toFixed(6)} owed (
                              {atomicRoute.lender === "Morpho"
                                ? "free Morpho loan"
                                : "incl. Aave fee"}
                              ):{" "}
                              <span className={net > 0n ? "text-emerald-600" : "text-rose-600"}>
                                {net > 0n ? "+" : ""}
                                {Number(formatEther(net)).toFixed(6)} WETH before gas
                              </span>
                            </p>
                          </div>
                        );
                      })()
                    ) : (
                      <p className="mt-1 text-slate-500">
                        {atomicRoute.status === "loading"
                          ? "Quoting Uniswap V3 and every Aerodrome pool..."
                          : "No atomic quote for this size."}
                      </p>
                    )}
                  </div>
                  <Button
                    onClick={() => handleExecuteAtomicSpread(dualUnits)}
                    disabled={isExecutingSpread || !isConnected}
                    size="sm"
                    className="mt-2 h-auto min-h-9 w-full whitespace-normal bg-slate-900 py-2 text-center font-bold text-white hover:bg-slate-800"
                  >
                    ⚛️ Run both legs atomically ({dualUnits} WETH flash loan)
                  </Button>
                  <p className="text-[11px] text-slate-500">
                    Leg 1 and Leg 2 each send one swap from your wallet on the pools quoted above,
                    with a minimum out set from a fresh quote when you click. The atomic route runs
                    both in one transaction through your AtomicFlashArbitrageRouter; it reverts
                    unless it ends in profit.
                  </p>
                </CardContent>
              </Card>
            </div>
          </div>
        </TabsContent>

        {/* ── TAB 3: AAVE FLASH LOAN ARBITRAGE ── */}
        <TabsContent value="flashloan" className="space-y-6">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <Card className="border-amber-100 shadow-sm">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-xl text-gray-900">
                    <Zap className="size-5 text-amber-500" />
                    Uncollateralized Flash Borrow
                  </CardTitle>
                  <CardDescription>
                    Borrow institutional liquidity directly from Aave v3 or, without a fee, from
                    Morpho on {flashChain.name} without collateral. The borrowing contract executes
                    cyclic AMM trades and settles debt atomically.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="space-y-2">
                    <Label htmlFor="flashChain">Chain</Label>
                    <select
                      id="flashChain"
                      value={flashChain.id}
                      onChange={(e) => setFlashChainId(Number(e.target.value))}
                      className="h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus:outline-none focus:ring-2 focus:ring-ring"
                    >
                      <option value={BASE_FLASH_CHAIN.id}>🔵 Base</option>
                      <option value={ARBITRUM_FLASH_CHAIN.id}>🔷 Arbitrum One</option>
                      <option value={ETHEREUM_FLASH_CHAIN.id}>⬨ Ethereum</option>
                    </select>
                    {isConnected && !isFlashWalletChain && (
                      <p className="text-[11px] text-amber-700" data-testid="flash-chain-note">
                        Your wallet is on another network. Dispatch and Deploy ask it to switch to{" "}
                        {flashChain.name} first.
                      </p>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor="flashAsset">Borrow Asset</Label>
                      <select
                        id="flashAsset"
                        value={flashBorrowAsset}
                        onChange={(e) => setFlashBorrowAsset(e.target.value)}
                        className="h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus:outline-none focus:ring-2 focus:ring-ring"
                      >
                        <option value="USDC">{flashChain.usdcLabel}</option>
                        <option value="WETH">WETH (Wrapped Ether)</option>
                        <option value="DAI">{flashChain.daiLabel}</option>
                      </select>
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="flashAmount">Maximum to Borrow</Label>
                      <Input
                        id="flashAmount"
                        type="number"
                        value={flashBorrowAmount}
                        onChange={(e) => setFlashBorrowAmount(parseFloat(e.target.value) || 0)}
                      />
                      <p className="text-[11px] text-gray-500" data-testid="flash-size-note">
                        The search finds the most profitable loan up to this amount.
                      </p>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="flashProfitTarget">Minimum Net Profit (USD)</Label>
                    <Input
                      id="flashProfitTarget"
                      type="number"
                      min={0}
                      step="0.01"
                      value={Number.isFinite(minNetProfitTarget) ? minNetProfitTarget : ""}
                      disabled={isExecutingFlash}
                      onChange={(e) =>
                        setMinNetProfitTarget(e.target.value === "" ? NaN : Number(e.target.value))
                      }
                    />
                    <p className="text-[11px] text-gray-500">
                      Required after the loan&apos;s fee, pool fees and gas. Every arbitrage tab
                      shares this target.
                    </p>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="vipTier">VIP Staking Fee Discount Tier</Label>
                    <select
                      id="vipTier"
                      value={flashVipTier}
                      onChange={(e) => setFlashVipTier(parseInt(e.target.value) || 0)}
                      className="h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus:outline-none focus:ring-2 focus:ring-ring"
                    >
                      <option value={0}>Tier 0: Standard (0% Fee Discount)</option>
                      <option value={1}>🥉 Tier 1: Bronze (10% Fee Discount)</option>
                      <option value={2}>🥈 Tier 2: Silver (25% Fee Discount)</option>
                      <option value={3}>🥇 Tier 3: Gold (50% Fee Discount)</option>
                      <option value={4}>💎 Tier 4: Diamond (100% Fee Discount)</option>
                    </select>
                    <p className="text-[11px] text-gray-500" data-testid="vip-tier-note">
                      No fee discount applies on-chain yet: Aave&apos;s flash fee and every pool fee
                      are charged in full, whatever tier is selected.
                    </p>
                  </div>

                  <div className="space-y-3 rounded-lg border border-amber-200/80 bg-amber-50/40 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Label htmlFor="borrowerContract" className="font-semibold text-gray-800">
                        Arbitrage Router Contract
                      </Label>
                      {isFlashAtomicRouter ? (
                        <Badge className="border-emerald-300 bg-emerald-100 font-mono text-[10px] text-emerald-800">
                          ✓ Atomic Router Active
                        </Badge>
                      ) : offBase ? (
                        <Badge
                          variant="outline"
                          className="border-amber-300 font-mono text-[10px] text-amber-700"
                        >
                          No router on {flashChain.name} yet
                        </Badge>
                      ) : (
                        <Badge
                          variant="outline"
                          className="border-amber-300 font-mono text-[10px] text-amber-700"
                        >
                          Legacy Stub (Reverts on Callback)
                        </Badge>
                      )}
                    </div>
                    <Input
                      id="borrowerContract"
                      value={flashRouterInput}
                      onChange={(e) => {
                        const value = e.target.value.trim();
                        if (!offBase) {
                          setCustomBorrowerAddress(value);
                        } else {
                          const key = routerKey(flashChain.id);
                          setChainRouters((current) => ({ ...current, [flashChain.id]: value }));
                          try {
                            if (isAddress(value)) localStorage.setItem(key, value);
                            else localStorage.removeItem(key);
                          } catch {
                            /* storage blocked: the in-memory choice still changes */
                          }
                        }
                      }}
                      className="bg-white font-mono text-xs"
                      placeholder="0x..."
                    />
                    <p className="text-[11px] leading-relaxed text-gray-600">
                      Borrows from the pool below, runs the quoted cycle (USDC or WETH out to one or
                      two assets and back, each hop on a{" "}
                      {flashChain.venueText.replace(" and ", " or ")} pool), repays principal plus
                      any loan fee in the same transaction, and sends the net profit to your wallet.
                      It reverts unless the cycle covers the loan, the fee and your minimum profit.
                    </p>

                    {isFlashAtomicRouter && isAddress(flashRouterInput) ? (
                      <LoanSource
                        chain={flashChain}
                        router={flashRouterInput}
                        account={address}
                        onSwitch={handleSwitchLoanPool}
                      />
                    ) : null}

                    {isFlashAtomicRouter ? (
                      <p className="text-[11px] leading-relaxed text-emerald-800">
                        This router is ready to use. You only need the button below to deploy
                        another one.
                      </p>
                    ) : null}

                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleDeployAtomicRouter}
                      disabled={routerDeploy !== "idle" || !isConnected}
                      className="h-auto min-h-9 w-full whitespace-normal border-emerald-400 bg-emerald-600 py-2 text-center font-bold text-white shadow-sm hover:bg-emerald-700"
                    >
                      {routerDeploy === "wallet" ? (
                        <>
                          <Loader2 className="mr-2 size-3.5 animate-spin" />
                          Waiting for your wallet: open it to approve or reject
                        </>
                      ) : routerDeploy === "chain" ? (
                        <>
                          <Loader2 className="mr-2 size-3.5 animate-spin" />
                          Deploying Atomic Flash Router on {flashChain.name}...
                        </>
                      ) : (
                        <>
                          <Sparkles className="mr-2 size-3.5" />
                          Deploy Atomic Flash Router to {flashChain.name} (1-Click)
                        </>
                      )}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            </div>

            <div className="lg:col-span-5">
              <Card className="flex h-full flex-col justify-between border-amber-100 bg-gradient-to-br from-white to-amber-50/30 shadow-sm">
                <CardHeader>
                  <CardTitle className="text-lg text-gray-900">Flash Loan Economics</CardTitle>
                  <CardDescription>
                    Live {flashChain.venueText} quotes on {flashChain.name} for the route Dispatch
                    would take. Capital required: $0 upfront collateral.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <FlashPreviewBox
                    query={flashPreview}
                    asset={flashBorrowAsset}
                    chain={flashChain}
                  />

                  <div className="space-y-2 pt-2">
                    <Button
                      onClick={() => handleExecuteLiveFlashLoan()}
                      disabled={isExecutingFlash || !isConnected || !flashTargetValid}
                      className="h-auto min-h-11 w-full whitespace-normal bg-gradient-to-r from-amber-600 to-rose-600 py-2.5 text-center font-bold text-white shadow-md hover:from-amber-700 hover:to-rose-700"
                      size="lg"
                    >
                      {isExecutingFlash ? (
                        <>
                          <Loader2 className="mr-2 size-4 animate-spin" />
                          Executing Flash Loan on {flashChain.name}...
                        </>
                      ) : flashWaiting ? (
                        <>
                          <RefreshCw className="mr-2 size-4" />
                          {flashWaiting}
                        </>
                      ) : (
                        <>
                          <Zap className="mr-2 size-4" />⚡{" "}
                          {flashPreview.data &&
                          "lender" in flashPreview.data &&
                          flashPreview.data.lender === "Morpho"
                            ? "Dispatch Live Free Flash Loan"
                            : "Dispatch Live Aave Flash Loan"}
                        </>
                      )}
                    </Button>
                    {flashChain.dispatchNote && (
                      <p className="text-[11px] text-amber-700" data-testid="flash-dispatch-note">
                        {flashChain.dispatchNote}
                      </p>
                    )}

                    <p className="text-center text-[11px] text-gray-500">
                      Sends only when the best route covers the loan&apos;s fee, your minimum profit
                      and gas, and the simulation passes; otherwise nothing is sent. On-chain the
                      router reverts unless it ends in profit; a revert loses no capital, only its
                      gas.
                    </p>
                  </div>
                </CardContent>
              </Card>
            </div>
          </div>
        </TabsContent>

        {/* ── TAB 4: LIVE EXECUTION CONSOLE & AUDIT FEED ── */}
        <TabsContent value="console" className="space-y-6">
          <Card className="border-rose-100 shadow-sm">
            <CardHeader className="flex flex-row items-center justify-between">
              <div>
                <CardTitle className="flex items-center gap-2 text-xl text-gray-900">
                  <Activity className="size-5 text-rose-600" />
                  Live Execution Console & Transaction Feed
                </CardTitle>
                <CardDescription>
                  Real-time ledger of on-chain arbitrage dispatches and execution receipts.
                </CardDescription>
              </div>

              {txHistory.length > 0 && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setTxHistory([])}
                  className="border-slate-300 text-slate-600"
                >
                  Clear Console
                </Button>
              )}
            </CardHeader>

            <CardContent className="space-y-4">
              {txHistory.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 p-8 text-center text-slate-500">
                  <Activity className="mx-auto size-8 text-slate-300" />
                  <p className="mt-2 text-sm font-semibold">No transactions dispatched yet</p>
                  <p className="text-xs text-slate-400">
                    Execute a live Triangular Cycle, Cross-DEX leg, or start the AI Auto-Pilot to
                    see real-time telemetry here.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {txHistory.map((tx) => (
                    <div
                      key={tx.id}
                      className="flex flex-col items-start justify-between gap-2 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center"
                    >
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <Badge
                            className={
                              tx.status === "CONFIRMED"
                                ? "bg-emerald-100 font-bold text-emerald-800"
                                : tx.status === "SUBMITTED"
                                  ? "bg-amber-100 font-bold text-amber-800"
                                  : "bg-rose-100 font-bold text-rose-800"
                            }
                          >
                            {tx.status}
                          </Badge>
                          <span className="font-mono text-xs font-bold text-slate-900">
                            {tx.type}
                          </span>
                          <span className="text-xs text-slate-400">• {tx.timestamp}</span>
                        </div>
                        <p className="text-xs text-slate-600">{tx.summary}</p>
                      </div>

                      <div className="flex items-center gap-2">
                        <a
                          href={tx.explorerUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex items-center gap-1 font-mono text-xs font-semibold text-purple-600 hover:text-purple-800"
                        >
                          View BaseScan <ExternalLink className="size-3" />
                        </a>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

type FlashPreviewData =
  | (Awaited<ReturnType<typeof liveSizedFlash>> & {
      decimals: number;
      block: bigint;
      lender: LoanPool["lender"];
    })
  | { kind: "held"; reason: string };

/** The live "Flash Loan Economics" box: principal, the loan's fee, the route and its result before gas. */
function FlashPreviewBox({
  query,
  asset,
  chain,
}: {
  query: {
    data?: FlashPreviewData | undefined;
    isPending: boolean;
    isError: boolean;
    isFetching: boolean;
  };
  asset: string;
  chain: Pick<FlashChain, "name" | "venueText" | "venues" | "searchNote">;
}) {
  const venues = chain.venues;
  if (query.isPending) {
    return (
      <p className="rounded-xl border border-amber-100 bg-white p-4 text-xs text-gray-500">
        Quoting the live route on {chain.name}…
        {chain.searchNote && (
          <span className="mt-1 block" data-testid="flash-search-note">
            {chain.searchNote}
          </span>
        )}
      </p>
    );
  }
  if (query.isError || !query.data) {
    return (
      <p
        role="alert"
        className="rounded-xl border border-rose-100 bg-white p-4 text-xs text-rose-600"
      >
        Could not read live quotes. Dispatch re-checks before sending anything.
      </p>
    );
  }
  const d = query.data;
  if (d.kind === "held") {
    return (
      <p
        role="status"
        className="rounded-xl border border-amber-100 bg-white p-4 text-xs text-gray-600"
      >
        {d.reason} Dispatch would send nothing.
      </p>
    );
  }
  const fmt = (v: bigint) => {
    const n = Number(formatUnits(v < 0n ? -v : v, "decimals" in d ? d.decimals : 18));
    return `${v < 0n ? "-" : ""}${n.toLocaleString("en-US", { maximumFractionDigits: asset === "WETH" ? 8 : 4 })}`;
  };
  const profitable = d.edge > 0n;
  const pct = Number((d.edge * 1_000_000n) / d.principal) / 10_000;
  return (
    <div className="space-y-2 rounded-xl border border-amber-100 bg-white p-4 text-xs">
      <div className="flex justify-between text-gray-500">
        <span>Principal Borrowed ({profitable ? "best size" : "least-losing size"}):</span>
        <span className="font-mono font-bold text-gray-900">
          {fmt(d.principal)} {asset}
        </span>
      </div>
      <div className="flex justify-between text-gray-500">
        <span>
          {d.lender} Flash Fee ({(d.premiumBps / 100).toFixed(2)}%, live):
        </span>
        <span className="font-mono text-amber-700">
          {fmt(d.premium)} {asset}
        </span>
      </div>
      <div className="flex justify-between gap-3 text-gray-500">
        <span>Best Route:</span>
        <span className="text-right font-mono text-slate-700">
          {routeLabel(d.cycle.tokens, venues)}
          <br />
          <span data-testid="route-venues">
            {d.cycle.hops.map((h) => poolLabel(h.pool)).join(" / ")}
          </span>
        </span>
      </div>
      <div className="flex justify-between text-gray-500">
        <span>Route Returns:</span>
        <span className="font-mono text-slate-700">
          {fmt(d.cycle.amountOut)} {asset}
        </span>
      </div>
      <div className="flex items-center justify-between border-t pt-2 text-sm">
        <span className="font-bold text-gray-900">Net Before Gas:</span>
        <span
          className={`font-mono text-lg font-black ${profitable ? "text-emerald-600" : "text-rose-600"}`}
        >
          {profitable ? "+" : ""}
          {fmt(d.edge)} {asset} ({pct >= 0 ? "+" : ""}
          {pct.toFixed(3)}%)
        </span>
      </div>
      <p className={profitable ? "text-emerald-700" : "text-rose-700"}>
        {profitable
          ? "Positive before gas. Dispatch still subtracts gas and your minimum-profit target before sending."
          : "Not profitable: Dispatch would send nothing."}
      </p>
      {d.search && (
        <div
          className="space-y-1 border-t pt-2 text-[11px] text-slate-600"
          data-testid="flash-search"
        >
          <p className="font-semibold text-slate-700">Live route search</p>
          <p>
            {d.search.candidates} assets · round trips and 3-hop cycles both ways
            {venues.connectors?.length ? ", also through cbBTC" : ""} · {d.search.sizes.length}{" "}
            {d.search.sizes.length === 1 ? "size" : "sizes"} · every {chain.venueText} pool on{" "}
            {d.search.pairs} pairs on {chain.name} · {d.search.routesScreened} routes screened ·{" "}
            {d.search.fullPathsVerified} complete paths verified. Sizes searched:{" "}
            {d.search.sizes.map((x) => fmt(x)).join(", ")} {asset}.
          </p>
          {d.search.rpcUnavailable > 0 && (
            <p className="text-amber-700">
              RPC errors left {d.search.rpcUnavailable} quotes unavailable; search coverage is
              incomplete.
            </p>
          )}
          <p>{d.search.rows.filter((r) => r.edge > 0n).length} routes positive before gas.</p>
          {!profitable && (
            <p data-testid="flash-size-reason">
              Every route was checked with a {fmt(d.principal)} {asset} loan, where price impact is
              smallest. None paid, so larger loans would lose more.
            </p>
          )}
          <table className="w-full text-left">
            <thead>
              <tr>
                <th>Cycle</th>
                <th>Pools</th>
                <th>Borrow</th>
                <th className="text-right">Net before gas</th>
              </tr>
            </thead>
            <tbody>
              {d.search.rows.slice(0, 5).map((r, i) => (
                <tr key={i}>
                  <td>{routeLabel(r.tokens, venues)}</td>
                  <td>{r.hops.map((h) => poolLabel(h.pool)).join(" / ")}</td>
                  <td className="font-mono">{fmt(r.principal)}</td>
                  <td
                    className={`text-right font-mono ${r.edge > 0n ? "text-emerald-600" : "text-rose-600"}`}
                  >
                    {r.edge > 0n ? "+" : ""}
                    {fmt(r.edge)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-[11px] text-gray-400">
        Block #{d.block.toString()}
        {query.isFetching ? " · refreshing…" : " · refreshes every 20 s"}
      </p>
    </div>
  );
}
