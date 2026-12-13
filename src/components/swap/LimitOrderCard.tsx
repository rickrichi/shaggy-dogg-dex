// src/components/swap/LimitOrderCard.tsx
//
// Limit orders settled by CoW Protocol (see src/lib/limit/cow.ts). The user approves the sell token
// to CoW's vault relayer once, signs the order off-chain, and solvers fill it only at or above the
// limit price before it expires. Unfilled orders cost nothing and can be cancelled off-chain for free.
import { memo, useCallback, useEffect, useMemo, useState } from "react";

import {
  AlertCircle,
  ArrowUpDown,
  CheckCircle2,
  Clock,
  ExternalLink,
  Loader2,
  X,
} from "lucide-react";
import { type Address, erc20Abi, formatUnits, getAddress, parseUnits } from "viem";
import { useAccount, usePublicClient, useSwitchChain, useWalletClient } from "wagmi";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { type Erc20Token, isErc20Token, type Token } from "@/config/tokens";
import { approvalSequence } from "@/lib/approvals";
import {
  buildLimitOrder,
  CANCELLATION_TYPES,
  cancelOrders,
  COW_NATIVE_BUY_TOKEN,
  COW_VAULT_RELAYER,
  cowDomain,
  type CowOrder,
  cowOrderUrl,
  fetchMarketQuote,
  fetchOrders,
  isLimitChain,
  type LimitChainId,
  minBuyAmount,
  ORDER_TYPES,
  PARTNER_FEE_BPS,
  submitLimitOrder,
} from "@/lib/limit/cow";

const FEE_PERCENT = `${(PARTNER_FEE_BPS / 100).toFixed(2)}%`;

// ══════════════════════════════════════════════════════════════════════════════
// TYPES & CONSTANTS
// ══════════════════════════════════════════════════════════════════════════════

type ExpiryOption = "1h" | "24h" | "7d" | "30d" | "custom";

const EXPIRY_OPTIONS: Record<ExpiryOption, { label: string; seconds: number }> = {
  "1h": { label: "1 Hour", seconds: 3600 },
  "24h": { label: "24 Hours", seconds: 86400 },
  "7d": { label: "7 Days", seconds: 604800 },
  "30d": { label: "30 Days", seconds: 2592000 },
  custom: { label: "Custom", seconds: 0 },
};

/** CoW rejects orders that expire more than a year out. */
const MAX_EXPIRY_HOURS = 24 * 365;

interface LimitOrderCardProps {
  /** Tokens of the chain the page shows. */
  tokens: readonly Token[];
  /** Chain the page shows (wallet chain when connected). */
  chainId: number | undefined;
  onConnectWallet: () => void;
}

type Status =
  | { kind: "idle" }
  | { kind: "busy"; message: string }
  | { kind: "error"; message: string }
  | { kind: "placed"; uid: string };

const tokenAddress = (t: Token): Address => (isErc20Token(t) ? t.address : COW_NATIVE_BUY_TOKEN);

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function errorMessage(err: unknown): string {
  if (err && typeof err === "object" && "shortMessage" in err) {
    return String((err as { shortMessage: unknown }).shortMessage);
  }
  return err instanceof Error ? err.message : String(err);
}

function trimDecimal(value: string, max = 6): string {
  const [whole, frac = ""] = value.split(".");
  const cut = frac.slice(0, max).replace(/0+$/, "");
  return cut ? `${whole}.${cut}` : (whole ?? "0");
}

// ══════════════════════════════════════════════════════════════════════════════
// COMPONENT
// ══════════════════════════════════════════════════════════════════════════════

export const LimitOrderCard = memo<LimitOrderCardProps>(({ tokens, chainId, onConnectWallet }) => {
  const { address, chainId: walletChainId, isConnected } = useAccount();
  const { data: wallet } = useWalletClient();
  const { switchChain, isPending: isSwitching } = useSwitchChain();
  const supported = isLimitChain(chainId);
  const limitChain: LimitChainId | undefined = supported ? chainId : undefined;
  const publicClient = usePublicClient(limitChain ? { chainId: limitChain } : {});

  const sellTokens = useMemo(() => tokens.filter(isErc20Token), [tokens]);
  const [sellToken, setSellToken] = useState<Erc20Token | undefined>(sellTokens[0]);
  const [buyToken, setBuyToken] = useState<Token | undefined>(
    tokens.find((t) => !sellTokens[0] || !sameAddress(tokenAddress(t), sellTokens[0].address))
  );
  const [sellAmount, setSellAmount] = useState("");
  const [limitPrice, setLimitPrice] = useState("");
  const [expiry, setExpiry] = useState<ExpiryOption>("7d");
  const [customHours, setCustomHours] = useState("");
  const [marketPrice, setMarketPrice] = useState<number | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [orders, setOrders] = useState<CowOrder[]>([]);
  const [cancelling, setCancelling] = useState<string | null>(null);

  // Reset the pair when the chain (and so the token list) changes.
  useEffect(() => {
    const first = sellTokens[0];
    setSellToken(first);
    setBuyToken(tokens.find((t) => !first || !sameAddress(tokenAddress(t), first.address)));
    setMarketPrice(null);
  }, [tokens, sellTokens]);

  const sellUnits = useMemo(() => {
    if (!sellToken || !sellAmount) return 0n;
    try {
      return parseUnits(sellAmount.trim(), sellToken.decimals);
    } catch {
      return 0n;
    }
  }, [sellAmount, sellToken]);

  const buyUnits = useMemo(() => {
    if (!sellToken || !buyToken || !limitPrice || sellUnits === 0n) return 0n;
    try {
      return minBuyAmount(sellUnits, sellToken.decimals, limitPrice, buyToken.decimals);
    } catch {
      return 0n;
    }
  }, [sellUnits, sellToken, buyToken, limitPrice]);

  const expiryHours =
    expiry === "custom" ? parseFloat(customHours) || 0 : EXPIRY_OPTIONS[expiry].seconds / 3600;
  const validTo = Math.floor(Date.now() / 1000 + expiryHours * 3600);

  // Market rate (CoW quote, fee included) for the entered amount, refreshed as inputs settle.
  useEffect(() => {
    setMarketPrice(null);
    if (!limitChain || !sellToken || !buyToken || sellUnits === 0n) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      fetchMarketQuote(
        limitChain,
        {
          sellToken: sellToken.address,
          buyToken: tokenAddress(buyToken),
          owner: address ?? "0x0000000000000000000000000000000000000000",
          sellAmount: sellUnits,
        },
        ctrl.signal
      )
        .then((q) => {
          const sold = Number(formatUnits(q.sellAmount, sellToken.decimals));
          const bought = Number(formatUnits(q.buyAmount, buyToken.decimals));
          if (sold > 0) setMarketPrice(bought / sold);
        })
        .catch(() => {
          // No route or quote: the order can still be placed; the hint just stays hidden.
        });
    }, 600);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [limitChain, sellToken, buyToken, sellUnits, address]);

  const refreshOrders = useCallback(
    async (signal?: AbortSignal) => {
      if (!limitChain || !address) {
        setOrders([]);
        return;
      }
      try {
        const all = await fetchOrders(limitChain, address, signal);
        setOrders(all.filter((o) => o.class === undefined || o.class === "limit"));
      } catch {
        // Keep the last list on a transient API error.
      }
    },
    [limitChain, address]
  );

  useEffect(() => {
    const ctrl = new AbortController();
    void refreshOrders(ctrl.signal);
    const id = setInterval(() => void refreshOrders(ctrl.signal), 30_000);
    return () => {
      clearInterval(id);
      ctrl.abort();
    };
  }, [refreshOrders]);

  const symbolFor = (addr: string) =>
    tokens.find((t) => sameAddress(tokenAddress(t), addr))?.symbol ?? `${addr.slice(0, 6)}…`;
  const decimalsFor = (addr: string) =>
    tokens.find((t) => sameAddress(tokenAddress(t), addr))?.decimals;

  const discrepancy =
    marketPrice && parseFloat(limitPrice) > 0
      ? ((parseFloat(limitPrice) - marketPrice) / marketPrice) * 100
      : null;
  // "Use market price" rounds to 8 decimals, which can land a hair under market. Within 0.01% the
  // limit is treated as at market rather than shown as "-0.00%" with a below-market warning.
  const atMarket = discrepancy !== null && Math.abs(discrepancy) < 0.01;

  const wrongChain = isConnected && supported && walletChainId !== chainId;
  const validationError = (() => {
    if (!supported) return "Limit orders are available on Base and Ethereum";
    if (!sellToken || !buyToken) return "Select tokens";
    if (sameAddress(sellToken.address, tokenAddress(buyToken)))
      return "Select two different tokens";
    if (sellUnits === 0n) return "Enter an amount";
    if (buyUnits === 0n) return "Enter a limit price";
    if (!(expiryHours > 0) || expiryHours > MAX_EXPIRY_HOURS) return "Expiry must be within a year";
    return null;
  })();

  // ────────────────────────────────────────────────────────────────────────────
  // Actions
  // ────────────────────────────────────────────────────────────────────────────

  const placeOrder = async () => {
    if (validationError || !limitChain || !sellToken || !buyToken) return;
    if (!address || !wallet || !publicClient) return;
    const owner = getAddress(address);
    try {
      setStatus({ kind: "busy", message: "Checking balance…" });
      const balance = await publicClient.readContract({
        address: sellToken.address,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [owner],
      });
      if (balance < sellUnits) {
        setStatus({ kind: "error", message: `Insufficient ${sellToken.symbol} balance` });
        return;
      }

      // Exact-amount approval to CoW's vault relayer (the only on-chain step).
      const approvals = await approvalSequence(publicClient, {
        token: sellToken.address,
        owner,
        spender: COW_VAULT_RELAYER,
        amount: sellUnits,
      });
      for (const amount of approvals) {
        setStatus({ kind: "busy", message: `Approve ${sellToken.symbol} in your wallet…` });
        const hash = await wallet.writeContract({
          address: sellToken.address,
          abi: erc20Abi,
          functionName: "approve",
          args: [COW_VAULT_RELAYER, amount],
          account: owner,
          chain: wallet.chain,
        });
        setStatus({ kind: "busy", message: "Waiting for the approval to confirm…" });
        await publicClient.waitForTransactionReceipt({ hash });
      }

      const order = buildLimitOrder({
        sellToken: sellToken.address,
        buyToken: tokenAddress(buyToken),
        owner,
        sellAmount: sellUnits,
        buyAmount: buyUnits,
        validTo,
      });
      setStatus({ kind: "busy", message: "Sign the order in your wallet (no gas)…" });
      const signature = await wallet.signTypedData({
        account: owner,
        domain: cowDomain(limitChain),
        types: ORDER_TYPES,
        primaryType: "Order",
        message: order,
      });
      setStatus({ kind: "busy", message: "Submitting to the CoW order book…" });
      const uid = await submitLimitOrder(limitChain, order, owner, signature);
      setStatus({ kind: "placed", uid });
      setSellAmount("");
      void refreshOrders();
    } catch (err) {
      setStatus({ kind: "error", message: errorMessage(err) });
    }
  };

  const cancelOrder = async (uid: string) => {
    if (!limitChain || !address || !wallet) return;
    setCancelling(uid);
    try {
      const signature = await wallet.signTypedData({
        account: getAddress(address),
        domain: cowDomain(limitChain),
        types: CANCELLATION_TYPES,
        primaryType: "OrderCancellations",
        message: { orderUids: [uid as `0x${string}`] },
      });
      await cancelOrders(limitChain, [uid], signature);
      await refreshOrders();
    } catch (err) {
      setStatus({ kind: "error", message: errorMessage(err) });
    } finally {
      setCancelling(null);
    }
  };

  // ────────────────────────────────────────────────────────────────────────────
  // Render
  // ────────────────────────────────────────────────────────────────────────────

  const busy = status.kind === "busy";
  const tokenSelect = (
    list: readonly Token[],
    value: Token | undefined,
    onPick: (t: Token) => void,
    label: string
  ) => (
    <Select
      value={value ? tokenAddress(value) : ""}
      onValueChange={(addr) => {
        const t = list.find((x) => tokenAddress(x) === addr);
        if (t) onPick(t);
      }}
    >
      <SelectTrigger className="w-36" aria-label={label}>
        <SelectValue placeholder="Token" />
      </SelectTrigger>
      <SelectContent className="min-w-64">
        {list.map((t) => (
          <SelectItem key={tokenAddress(t)} value={tokenAddress(t)}>
            <div className="flex items-center gap-2">
              <span className="font-semibold">{t.symbol}</span>
              <span className="truncate text-xs text-slate-500">{t.name}</span>
            </div>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  return (
    <Card className="border-2 border-blue-200 bg-white/95 shadow-xl backdrop-blur-sm">
      <CardHeader className="pb-4">
        <CardTitle className="flex items-center gap-2 text-lg font-bold">
          <Clock className="size-5 text-blue-600" />
          Limit Order
        </CardTitle>
        <p className="text-xs text-slate-500">
          Filled by CoW Protocol solvers only at your price or better. Signing is free; unfilled
          orders cost nothing and can be cancelled any time.
        </p>
        <p className="text-xs text-slate-500">
          Fee: {FEE_PERCENT} of the filled amount, paid to Shaggy Mutt DEX. You still receive at
          least the amount shown, so orders fill once the market beats your price by about{" "}
          {FEE_PERCENT}.
        </p>
      </CardHeader>

      <CardContent className="space-y-4">
        {!supported && (
          <Alert className="border-amber-200 bg-amber-50">
            <AlertCircle className="size-4 text-amber-600" />
            <AlertDescription className="text-xs text-amber-800">
              Limit orders are available on Base and Ethereum. Switch network to place one.
            </AlertDescription>
          </Alert>
        )}

        {/* Sell */}
        <div className="space-y-2">
          <Label htmlFor="limit-sell-amount" className="text-sm font-medium text-gray-700">
            You sell
          </Label>
          <div className="flex space-x-2">
            <Input
              id="limit-sell-amount"
              type="number"
              placeholder="0.0"
              value={sellAmount}
              onChange={(e) => setSellAmount(e.target.value)}
              className="flex-1 text-lg font-medium"
              min="0"
              step="any"
              aria-label="Amount to sell"
            />
            {tokenSelect(
              sellTokens,
              sellToken,
              (t) => isErc20Token(t) && setSellToken(t),
              "Select token to sell"
            )}
          </div>
          <p className="text-xs text-slate-500">
            Native ETH can't be signed into an order — sell WETH instead.
          </p>
        </div>

        <div className="flex justify-center">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              if (buyToken && isErc20Token(buyToken)) {
                const prevSell = sellToken;
                setSellToken(buyToken);
                setBuyToken(prevSell);
                const p = parseFloat(limitPrice);
                setLimitPrice(p > 0 ? trimDecimal((1 / p).toFixed(12), 8) : "");
              }
            }}
            disabled={!buyToken || !isErc20Token(buyToken)}
            className="rounded-full border-2 border-gray-200 transition-all hover:border-blue-300 hover:bg-blue-50"
            aria-label="Reverse token order"
          >
            <ArrowUpDown className="size-4" />
          </Button>
        </div>

        {/* Buy */}
        <div className="space-y-2">
          <Label className="text-sm font-medium text-gray-700">You receive at least</Label>
          <div className="flex space-x-2">
            <Input
              type="text"
              value={
                buyToken && buyUnits > 0n
                  ? trimDecimal(formatUnits(buyUnits, buyToken.decimals))
                  : "0.0"
              }
              className="flex-1 bg-gray-50 text-lg font-medium"
              readOnly
              aria-label="Minimum receive amount"
            />
            {tokenSelect(tokens, buyToken, setBuyToken, "Select token to receive")}
          </div>
        </div>

        {/* Limit price */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label htmlFor="limit-price" className="text-sm font-medium text-gray-700">
              Limit price
            </Label>
            {marketPrice !== null && (
              <Button
                variant="ghost"
                size="sm"
                className="h-auto p-0 text-xs text-blue-600 hover:text-blue-700"
                onClick={() => setLimitPrice(trimDecimal(marketPrice.toFixed(12), 8))}
              >
                Use market price
              </Button>
            )}
          </div>
          <div className="relative">
            <Input
              id="limit-price"
              type="number"
              placeholder="0.0"
              value={limitPrice}
              onChange={(e) => setLimitPrice(e.target.value)}
              className="pr-28 text-lg font-medium"
              min="0"
              step="any"
              aria-label="Limit price"
            />
            <div className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-gray-500">
              {buyToken?.symbol}/{sellToken?.symbol}
            </div>
          </div>
          <div className="flex items-center justify-between text-xs">
            {marketPrice !== null && (
              <span className="text-gray-500">
                Market (after fees): {trimDecimal(marketPrice.toFixed(12), 8)}
              </span>
            )}
            {discrepancy !== null &&
              (atMarket ? (
                <span className="text-gray-500">At market</span>
              ) : (
                <span className={discrepancy > 0 ? "text-green-600" : "text-red-600"}>
                  {discrepancy > 0 ? "+" : ""}
                  {discrepancy.toFixed(2)}% vs market
                </span>
              ))}
          </div>
          {discrepancy !== null && !atMarket && discrepancy < 0 && (
            <p className="text-xs text-amber-700">
              Below market: this fills almost at once, at market price or better.
            </p>
          )}
        </div>

        {/* Expiry */}
        <div className="space-y-2">
          <Label className="text-sm font-medium text-gray-700">Expiry</Label>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
            {(Object.keys(EXPIRY_OPTIONS) as ExpiryOption[]).map((option) => (
              <Button
                key={option}
                variant={expiry === option ? "default" : "outline"}
                size="sm"
                onClick={() => setExpiry(option)}
                className="px-2 text-xs"
              >
                {EXPIRY_OPTIONS[option].label}
              </Button>
            ))}
          </div>
          {expiry === "custom" && (
            <Input
              type="number"
              placeholder="Hours"
              value={customHours}
              onChange={(e) => setCustomHours(e.target.value)}
              min="0.1"
              step="0.1"
              aria-label="Custom expiry in hours"
            />
          )}
          {expiryHours > 0 && (
            <div className="flex items-center gap-1 text-xs text-gray-500">
              <Clock className="size-3" />
              Expires: {new Date(validTo * 1000).toLocaleString()}
            </div>
          )}
        </div>

        {/* Action */}
        {!isConnected ? (
          <Button className="w-full py-3 font-medium" onClick={onConnectWallet}>
            Connect wallet
          </Button>
        ) : wrongChain && limitChain ? (
          <Button
            className="w-full py-3 font-medium"
            onClick={() => switchChain({ chainId: limitChain })}
            disabled={isSwitching}
          >
            Switch network
          </Button>
        ) : (
          <Button
            className="w-full bg-gradient-to-r from-blue-600 to-indigo-600 py-3 font-medium text-white"
            onClick={() => void placeOrder()}
            disabled={busy || validationError !== null || !wallet}
          >
            {busy && <Loader2 className="mr-2 size-4 animate-spin" />}
            {busy ? status.message : (validationError ?? "Place limit order")}
          </Button>
        )}

        {status.kind === "error" && (
          <Alert className="border-red-200 bg-red-50" role="alert">
            <AlertCircle className="size-4 text-red-600" />
            <AlertDescription className="break-words text-xs text-red-800">
              {status.message}
            </AlertDescription>
          </Alert>
        )}
        {status.kind === "placed" && limitChain && (
          <div
            className="flex items-center gap-2 text-xs text-gray-700"
            role="status"
            aria-live="polite"
          >
            <CheckCircle2 className="size-3 text-green-500" aria-hidden="true" />
            Order placed.
            <a
              href={cowOrderUrl(limitChain, status.uid)}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1 text-blue-600 hover:underline"
            >
              Track on CoW Explorer
              <ExternalLink className="size-3" aria-hidden="true" />
            </a>
          </div>
        )}

        {/* Your orders */}
        {limitChain && orders.length > 0 && (
          <div className="space-y-2 border-t pt-3">
            <h3 className="text-sm font-semibold text-gray-700">Your limit orders</h3>
            <ul className="space-y-2">
              {orders.map((o) => {
                const sd = decimalsFor(o.sellToken);
                const bd = decimalsFor(o.buyToken);
                const fmt = (v: string, d: number | undefined) =>
                  d === undefined ? v : trimDecimal(formatUnits(BigInt(v), d), 4);
                return (
                  <li
                    key={o.uid}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 p-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-medium">
                        {fmt(o.sellAmount, sd)} {symbolFor(o.sellToken)} → ≥{fmt(o.buyAmount, bd)}{" "}
                        {symbolFor(o.buyToken)}
                      </div>
                      <div className="text-slate-500">
                        <span
                          className={
                            o.status === "fulfilled"
                              ? "text-green-600"
                              : o.status === "open"
                                ? "text-blue-600"
                                : ""
                          }
                        >
                          {o.status}
                        </span>
                        {o.status === "open" &&
                          ` · expires ${new Date(o.validTo * 1000).toLocaleString()}`}
                        {o.status === "fulfilled" &&
                          ` · got ${fmt(o.executedBuyAmount, bd)} ${symbolFor(o.buyToken)}`}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <a
                        href={cowOrderUrl(limitChain, o.uid)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-blue-600 hover:underline"
                        aria-label="View order on CoW Explorer"
                      >
                        <ExternalLink className="size-3.5" />
                      </a>
                      {o.status === "open" && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 px-1.5 text-red-600"
                          onClick={() => void cancelOrder(o.uid)}
                          disabled={cancelling !== null}
                          aria-label="Cancel order"
                        >
                          {cancelling === o.uid ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <X className="size-3.5" />
                          )}
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
});

LimitOrderCard.displayName = "LimitOrderCard";
