import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";

import { AlertTriangle, CheckCircle2, ShieldCheck } from "lucide-react";
import { formatUnits } from "viem";
import {
  useAccount,
  usePublicClient,
  useSendTransaction,
  useSignMessage,
  useSignTypedData,
  useSwitchChain,
} from "wagmi";

import { Button } from "@/components/ui/button";
import { WalletConnect } from "@/components/WalletConnect";
import { type AgentOrderPlan, agentRequest, orderBlocker } from "@/lib/agents-api";
import { cowDomain, cowOrderUrl, ORDER_TYPES, submitLimitOrder } from "@/lib/limit/cow";

type Hash = `0x${string}`;
const storageKey = (kind: "tx" | "uid", id: string, wallet: string) =>
  `lumsian.order.${kind}.${id}.${wallet.toLowerCase()}`;
const remember = (key: string, value: string | null) => {
  try {
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
  } catch {
    /* kept in memory only */
  }
};
const recall = (key: string, pattern: RegExp): Hash | null => {
  try {
    const value = sessionStorage.getItem(key);
    return value && pattern.test(value) ? (value as Hash) : null;
  } catch {
    return null;
  }
};

/** Signed-order message as the wallet signs it: amounts back to integers. */
export function orderMessage(order: AgentOrderPlan["order"]) {
  return {
    ...order,
    sellAmount: BigInt(order.sellAmount),
    buyAmount: BigInt(order.buyAmount),
    feeAmount: BigInt(order.feeAmount),
  };
}

export default function AgentOrderReview() {
  const { planId } = useParams<{ planId: string }>();
  const { address, chainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { signMessageAsync } = useSignMessage();
  const { signTypedDataAsync } = useSignTypedData();
  const { sendTransactionAsync } = useSendTransaction();
  const client = usePublicClient({ chainId: 8453 });
  const [plan, setPlan] = useState<AgentOrderPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [now, setNow] = useState(Date.now());
  const [acknowledged, setAcknowledged] = useState(false);
  const [pendingHash, setPendingHash] = useState<Hash | null>(null);
  const [submittedUid, setSubmittedUid] = useState<Hash | null>(null);
  const lock = useRef(false);

  useEffect(() => {
    let active = true;
    if (!planId || !/^[A-Za-z0-9_-]{16,128}$/.test(planId)) {
      setError("Invalid plan identifier.");
      return;
    }
    void agentRequest<AgentOrderPlan>(`/plans/${encodeURIComponent(planId)}`)
      .then((value) => {
        if (!active) return;
        if (value.kind !== "limit_order") setError("This plan is not a limit order.");
        else setPlan(value);
      })
      .catch((e: unknown) => {
        if (active) setError(e instanceof Error ? e.message : "Could not load this plan.");
      });
    return () => {
      active = false;
    };
  }, [planId]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => setAcknowledged(false), [address, chainId, planId]);
  // A broadcast approval or an order already sent to CoW is never repeated after a reload.
  useEffect(() => {
    if (!address || !planId) return;
    setPendingHash(recall(storageKey("tx", planId, address), /^0x[0-9a-fA-F]{64}$/));
    setSubmittedUid(recall(storageKey("uid", planId, address), /^0x[0-9a-fA-F]{112}$/));
  }, [address, planId]);

  const planBlocker = plan ? orderBlocker(plan, address, chainId ?? 0, now) : null;
  const recovering = Boolean(pendingHash || submittedUid);
  const blocker =
    recovering && planBlocker?.startsWith("This plan has expired") ? null : planBlocker;
  const nextCall = plan?.calls[plan.transactionHashes.length];

  async function authorization() {
    if (!address || !plan) throw new Error("Connect the plan wallet first.");
    const challenge = await agentRequest<{ message: string; nonce: string }>(
      `/plans/${plan.id}/challenge`,
      { wallet: address }
    );
    setProgress("Sign the review challenge in your wallet.");
    const signature = await signMessageAsync({ message: challenge.message });
    return { wallet: address, message: challenge.message, signature };
  }

  async function recordOrder(current: AgentOrderPlan, uid: Hash) {
    setProgress("Recording the order with the DEX…");
    const updated = await agentRequest<AgentOrderPlan>(`/plans/${current.id}/order`, {
      ...(await authorization()),
      orderUid: uid,
    });
    setPlan(updated);
    setSubmittedUid(null);
    if (address) remember(storageKey("uid", current.id, address), null);
    setProgress("Order submitted to CoW Protocol.");
  }

  async function advance() {
    if (!plan || !address || lock.current || blocker || !acknowledged || !client) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      if (submittedUid) {
        // CoW already holds the signed order; only the DEX record is missing.
        await recordOrder(plan, submittedUid);
        return;
      }
      if (pendingHash) {
        setProgress("Checking the previously submitted approval…");
        const receipt = await client.waitForTransactionReceipt({ hash: pendingHash });
        if (receipt.status !== "success")
          throw new Error(`Approval ${pendingHash} reverted. Nothing else was sent.`);
        const updated = await agentRequest<AgentOrderPlan>(`/plans/${plan.id}/receipt`, {
          ...(await authorization()),
          hash: pendingHash,
        });
        setPlan(updated);
        setPendingHash(null);
        remember(storageKey("tx", plan.id, address), null);
        setProgress("Approval verified. Review the next step.");
        return;
      }
      setProgress("Validating the plan…");
      const validated = await agentRequest<AgentOrderPlan>(
        `/plans/${plan.id}/validate`,
        await authorization()
      );
      setPlan(validated);
      const invalid = orderBlocker(validated, address, chainId ?? 0);
      if (invalid) throw new Error(invalid);
      if (!validated.simulation.ok)
        throw new Error(
          validated.simulation.reason ?? "Validation did not pass. Nothing was sent."
        );
      const call = validated.calls[validated.transactionHashes.length];
      if (call) {
        setProgress("Confirm the token approval in your wallet.");
        const hash = await sendTransactionAsync({
          account: address,
          to: call.to,
          data: call.data,
          value: BigInt(call.value),
          chainId: validated.chainId,
        });
        setPendingHash(hash);
        remember(storageKey("tx", validated.id, address), hash);
        setProgress("Approval submitted. Waiting for its receipt…");
        const receipt = await client.waitForTransactionReceipt({ hash });
        if (receipt.status !== "success")
          throw new Error(`Approval ${hash} reverted. Nothing else was sent.`);
        const updated = await agentRequest<AgentOrderPlan>(`/plans/${validated.id}/receipt`, {
          ...(await authorization()),
          hash,
        });
        setPlan(updated);
        setPendingHash(null);
        remember(storageKey("tx", validated.id, address), null);
        setAcknowledged(false);
        setProgress("Approval confirmed. Review the order, then validate again to sign it.");
        return;
      }
      setProgress("Sign the limit order in your wallet. This costs no gas.");
      const signature = await signTypedDataAsync({
        account: address,
        domain: cowDomain(8453),
        types: ORDER_TYPES,
        primaryType: "Order",
        message: orderMessage(validated.order),
      });
      setProgress("Submitting the signed order to CoW Protocol…");
      const uid = (await submitLimitOrder(
        8453,
        orderMessage(validated.order),
        address,
        signature
      )) as Hash;
      setSubmittedUid(uid);
      remember(storageKey("uid", validated.id, address), uid);
      await recordOrder(validated, uid);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Review could not continue.");
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }

  const s = plan?.summary;
  const fmt = (v: string | null, d: number) => (v === null ? "—" : formatUnits(BigInt(v), d));
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6">
      <Link to="/agents" className="text-sm font-medium text-purple-700 hover:underline">
        ← Agent documentation
      </Link>
      <div className="my-7">
        <p className="text-xs font-semibold uppercase tracking-[0.15em] text-purple-700">
          Human approval
        </p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight text-slate-950">
          Review your limit order
        </h1>
        <p className="mt-3 text-slate-600">
          Your agent prepared this CoW Protocol limit order. It fills only at or above your limit
          price, before it expires. Your wallet approves and signs every step.
        </p>
      </div>
      {error && (
        <p
          role="alert"
          className="mb-5 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800"
        >
          {error}
        </p>
      )}
      {!plan && !error && <p role="status">Loading order plan…</p>}
      {plan && s && (
        <div className="space-y-5">
          <section className="rounded-xl border border-purple-100 bg-white p-6 shadow-sm">
            <div className="mb-5 flex items-center justify-between gap-4">
              <h2 className="flex items-center gap-2 font-semibold text-slate-950">
                <ShieldCheck className="size-5 text-purple-600" /> Base mainnet · {plan.chainId}
              </h2>
              <span className="text-xs font-medium text-slate-500">
                {plan.status === "submitted" ? "Order submitted" : "Unsigned order"}
              </span>
            </div>
            <div className="border-b border-purple-100 pb-5">
              <p className="text-xs uppercase tracking-wide text-slate-500">You sell</p>
              <p className="mt-1 text-2xl font-semibold text-slate-950">
                {fmt(s.sellAmount, s.sellToken.decimals)} {s.sellToken.symbol}
              </p>
              <p className="mt-4 text-xs uppercase tracking-wide text-slate-500">
                Minimum you receive
              </p>
              <p className="mt-1 text-2xl font-semibold text-purple-800">
                {fmt(s.minimumBuyAmount, s.buyToken.decimals)} {s.buyToken.symbol}
              </p>
            </div>
            <dl className="mt-5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-3 text-sm">
              <dt className="text-slate-500">Limit price</dt>
              <dd>
                {s.limitPrice} {s.buyToken.symbol} per {s.sellToken.symbol}
              </dd>
              <dt className="text-slate-500">Current DEX quote</dt>
              <dd>
                {fmt(s.marketAmountOut, s.buyToken.decimals)} {s.buyToken.symbol}
              </dd>
              <dt className="text-slate-500">Order open until</dt>
              <dd>{new Date(s.validTo * 1000).toLocaleString()}</dd>
              <dt className="text-slate-500">Partner fee</dt>
              <dd>
                {s.partnerFeeBps / 100}% of filled volume, paid by CoW; never below your minimum
              </dd>
              <dt className="text-slate-500">Allowance spender</dt>
              <dd className="break-all font-mono text-xs">{s.spender} (CoW vault relayer)</dd>
              <dt className="text-slate-500">Settlement contract</dt>
              <dd className="break-all font-mono text-xs">{s.settlement}</dd>
              <dt className="text-slate-500">Wallet / receiver</dt>
              <dd className="break-all font-mono text-xs">{plan.wallet}</dd>
              <dt className="text-slate-500">Sell asset</dt>
              <dd className="break-all font-mono text-xs">{s.sellToken.address}</dd>
              <dt className="text-slate-500">Buy asset</dt>
              <dd className="break-all font-mono text-xs">{plan.order.buyToken}</dd>
              <dt className="text-slate-500">Review window ends</dt>
              <dd>{new Date(plan.expiresAt).toLocaleString()}</dd>
            </dl>
          </section>
          <section className="rounded-xl border border-purple-100 bg-white p-6">
            <h2 className="font-semibold text-slate-950">Steps in this plan</h2>
            <ol className="mt-4 divide-y divide-purple-100">
              {plan.calls.map((call, index) => (
                <li className="py-4 first:pt-0" key={`approval-${index}`}>
                  <p className="flex items-center gap-2 text-sm font-semibold">
                    {plan.transactionHashes[index] && (
                      <CheckCircle2 className="size-4 text-green-700" />
                    )}
                    {index + 1}. Approve token allowance (transaction)
                  </p>
                  <p className="mt-2 break-all font-mono text-xs text-slate-600">
                    Contract: {call.to}
                  </p>
                  <details className="mt-2 text-xs text-slate-600">
                    <summary className="cursor-pointer">Inspect calldata</summary>
                    <p className="mt-2 break-all font-mono">{call.data}</p>
                  </details>
                </li>
              ))}
              <li className="py-4 first:pt-0">
                <p className="flex items-center gap-2 text-sm font-semibold">
                  {plan.orderUid && <CheckCircle2 className="size-4 text-green-700" />}
                  {plan.calls.length + 1}. Sign the limit order (signature, no gas)
                </p>
                {plan.orderUid && (
                  <a
                    className="mt-2 block break-all text-xs text-purple-700 underline"
                    href={cowOrderUrl(8453, plan.orderUid)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    View the order on CoW Explorer
                  </a>
                )}
              </li>
            </ol>
          </section>
          <section className="rounded-xl border border-purple-200 bg-purple-50 p-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <h2 className="font-semibold text-slate-950">Connect the designated wallet</h2>
              <WalletConnect />
            </div>
            {blocker && (
              <p className="mt-4 flex items-start gap-2 text-sm text-slate-700">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                {blocker}
              </p>
            )}
            {address && chainId !== plan.chainId && (
              <Button
                className="mt-4"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  void switchChainAsync({ chainId: plan.chainId }).catch((e: unknown) =>
                    setError(e instanceof Error ? e.message : "Could not switch network.")
                  );
                }}
              >
                Switch to Base
              </Button>
            )}
            {plan.status !== "submitted" && (
              <>
                <label className="mt-5 flex items-start gap-3 text-sm text-slate-700">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={acknowledged}
                    onChange={(e) => setAcknowledged(e.target.checked)}
                    disabled={busy}
                  />
                  <span>
                    I reviewed the assets, amount, minimum received, limit price, expiry and
                    allowance spender above.
                  </span>
                </label>
                <Button
                  className="mt-5"
                  disabled={busy || Boolean(blocker) || !acknowledged || !client}
                  onClick={() => void advance()}
                >
                  {busy
                    ? "Review in progress…"
                    : submittedUid
                      ? "Record the submitted order"
                      : pendingHash
                        ? "Verify submitted approval"
                        : nextCall
                          ? "Validate and sign approval"
                          : "Validate and sign order"}
                </Button>
              </>
            )}
            {progress && (
              <p className="mt-4 text-sm text-purple-800" role="status">
                {progress}
              </p>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
