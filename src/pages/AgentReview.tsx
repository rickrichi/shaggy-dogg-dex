import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";

import { AlertTriangle, CheckCircle2, ShieldCheck } from "lucide-react";
import { formatUnits } from "viem";
import {
  useAccount,
  usePublicClient,
  useSendTransaction,
  useSignMessage,
  useSwitchChain,
} from "wagmi";

import { Button } from "@/components/ui/button";
import { WalletConnect } from "@/components/WalletConnect";
import { type AgentPlan, agentRequest, reviewBlocker } from "@/lib/agents-api";

export default function AgentReview() {
  const { planId } = useParams<{ planId: string }>();
  const { address, chainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { signMessageAsync } = useSignMessage();
  const { sendTransactionAsync } = useSendTransaction();
  const client = usePublicClient({ chainId: 8453 });
  const [plan, setPlan] = useState<AgentPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [now, setNow] = useState(Date.now());
  const [acknowledged, setAcknowledged] = useState(false);
  const [pendingHash, setPendingHash] = useState<`0x${string}` | null>(null);
  const lock = useRef(false);
  useEffect(() => {
    let active = true;
    if (!planId || !/^[A-Za-z0-9_-]{16,128}$/.test(planId)) {
      setError("Invalid plan identifier.");
      return;
    }
    void agentRequest<AgentPlan>(`/plans/${encodeURIComponent(planId)}`)
      .then((value) => {
        if (active) {
          setPlan(value);
          setError(null);
        }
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
  useEffect(() => {
    setAcknowledged(false);
  }, [address, chainId, planId]);
  useEffect(() => {
    setPendingHash(null);
    if (!address || !planId) return;
    try {
      const stored = sessionStorage.getItem(`lumsian.pending.${planId}.${address.toLowerCase()}`);
      if (stored && /^0x[0-9a-fA-F]{64}$/.test(stored)) setPendingHash(stored as `0x${string}`);
    } catch {
      /* A storage restriction does not expose or change the plan. */
    }
  }, [address, planId]);
  const planBlocker = plan ? reviewBlocker(plan, address, chainId ?? 0, now) : null;
  // An expired plan may only recover an already-broadcast receipt. It can never send a new call.
  const blocker =
    pendingHash && planBlocker?.startsWith("This plan has expired") ? null : planBlocker;
  const next = plan?.calls[plan.transactionHashes.length];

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

  async function advance() {
    if (!plan || lock.current || blocker || !acknowledged || !client) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      // A failed receipt registration must be retried without broadcasting again.
      if (pendingHash) {
        setProgress("Checking the previously submitted transaction…");
        const receipt = await client.waitForTransactionReceipt({ hash: pendingHash });
        if (receipt.status !== "success")
          throw new Error(`Transaction ${pendingHash} reverted. No further call was sent.`);
        const auth = await authorization();
        const updated = await agentRequest<AgentPlan>(`/plans/${plan.id}/receipt`, {
          ...auth,
          hash: pendingHash,
        });
        setPlan(updated);
        setPendingHash(null);
        try {
          sessionStorage.removeItem(`lumsian.pending.${plan.id}.${address?.toLowerCase()}`);
        } catch {
          /* storage unavailable */
        }
        setProgress("Receipt verified. Review the next step.");
        return;
      }
      const auth = await authorization();
      setProgress("Validating the plan and simulating its next call…");
      const validated = await agentRequest<AgentPlan>(`/plans/${plan.id}/validate`, auth);
      setPlan(validated);
      const invalid = reviewBlocker(validated, address, chainId ?? 0);
      if (invalid) throw new Error(invalid);
      if (!validated.simulation.ok)
        throw new Error(
          validated.simulation.reason ?? "Simulation did not pass. No transaction was sent."
        );
      const call = validated.calls[validated.transactionHashes.length];
      if (!call) throw new Error("No pending transaction remains.");
      setProgress(
        `Confirm the ${call.kind === "approval" ? "token approval" : "swap"} in your wallet.`
      );
      const hash = await sendTransactionAsync({
        account: address,
        to: call.to,
        data: call.data,
        value: BigInt(call.value),
        chainId: validated.chainId,
      });
      setPendingHash(hash);
      try {
        sessionStorage.setItem(`lumsian.pending.${validated.id}.${address?.toLowerCase()}`, hash);
      } catch {
        /* hash remains in memory */
      }
      setProgress("Transaction submitted. Waiting for its receipt…");
      const receipt = await client.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success")
        throw new Error(`Transaction ${hash} reverted. No further call was sent.`);
      const receiptAuth = await authorization();
      const updated = await agentRequest<AgentPlan>(`/plans/${validated.id}/receipt`, {
        ...receiptAuth,
        hash,
      });
      setPlan(updated);
      setPendingHash(null);
      try {
        sessionStorage.removeItem(`lumsian.pending.${validated.id}.${address?.toLowerCase()}`);
      } catch {
        /* storage unavailable */
      }
      setAcknowledged(false);
      setProgress(
        updated.status === "submitted"
          ? "All transaction receipts verified."
          : "Approval confirmed. Review the swap, then validate it again before signing."
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Review could not continue.");
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }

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
          Review your prepared swap
        </h1>
        <p className="mt-3 text-slate-600">
          Your agent prepared this plan. Your wallet authorizes each transaction.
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
      {!plan && !error && <p role="status">Loading transaction plan…</p>}
      {plan?.kind === "limit_order" && (
        <p role="status" className="text-sm">
          This plan is a limit order.{" "}
          <Link className="text-purple-700 underline" to={`/agents/review-order/${plan.id}`}>
            Review it on the limit-order page
          </Link>
          .
        </p>
      )}
      {plan && plan.kind !== "limit_order" && (
        <div className="space-y-5">
          <section className="rounded-xl border border-purple-100 bg-white p-6 shadow-sm">
            <div className="mb-5 flex items-center justify-between gap-4">
              <h2 className="flex items-center gap-2 font-semibold text-slate-950">
                <ShieldCheck className="size-5 text-purple-600" /> Base mainnet · {plan.chainId}
              </h2>
              <span className="text-xs font-medium text-slate-500">
                {plan.status === "submitted" ? "Receipts verified" : "Unsigned plan"}
              </span>
            </div>
            <div className="border-b border-purple-100 pb-5">
              <p className="text-xs uppercase tracking-wide text-slate-500">You sell</p>
              <p className="mt-1 text-2xl font-semibold text-slate-950">
                {formatUnits(BigInt(plan.summary.sellAmount), plan.summary.sellToken.decimals)}{" "}
                {plan.summary.sellToken.symbol}
              </p>
              <p className="mt-4 text-xs uppercase tracking-wide text-slate-500">
                Minimum you receive
              </p>
              <p className="mt-1 text-2xl font-semibold text-purple-800">
                {formatUnits(BigInt(plan.summary.minimumAmountOut), plan.summary.buyToken.decimals)}{" "}
                {plan.summary.buyToken.symbol}
              </p>
            </div>
            <dl className="mt-5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-3 text-sm">
              <dt className="text-slate-500">Venue</dt>
              <dd>{plan.summary.venue}</dd>
              <dt className="text-slate-500">Slippage</dt>
              <dd>{plan.summary.slippageBps / 100}%</dd>
              {plan.summary.interfaceFeeBps !== undefined && (
                <>
                  <dt className="text-slate-500">Interface fee</dt>
                  <dd>
                    {plan.summary.interfaceFeeBps / 100}%
                    {plan.summary.interfaceFeeAmount
                      ? ` · ${formatUnits(BigInt(plan.summary.interfaceFeeAmount), plan.summary.sellToken.decimals)} ${plan.summary.sellToken.symbol}`
                      : ""}
                  </dd>
                </>
              )}
              {plan.summary.netSellAmount && (
                <>
                  <dt className="text-slate-500">Routed sell amount</dt>
                  <dd>
                    {formatUnits(
                      BigInt(plan.summary.netSellAmount),
                      plan.summary.sellToken.decimals
                    )}{" "}
                    {plan.summary.sellToken.symbol}
                  </dd>
                </>
              )}
              {plan.summary.spender && (
                <>
                  <dt className="text-slate-500">Allowance spender</dt>
                  <dd className="break-all font-mono text-xs">{plan.summary.spender}</dd>
                </>
              )}
              <dt className="text-slate-500">Wallet / recipient</dt>
              <dd className="break-all font-mono text-xs">{plan.wallet}</dd>
              <dt className="text-slate-500">Sell asset</dt>
              <dd className="break-all font-mono text-xs">{plan.summary.sellToken.address}</dd>
              <dt className="text-slate-500">Buy asset</dt>
              <dd className="break-all font-mono text-xs">{plan.summary.buyToken.address}</dd>
              <dt className="text-slate-500">Expires</dt>
              <dd>{new Date(plan.expiresAt).toLocaleString()}</dd>
            </dl>
          </section>
          <section className="rounded-xl border border-purple-100 bg-white p-6">
            <h2 className="font-semibold text-slate-950">Transactions in this plan</h2>
            <ol className="mt-4 divide-y divide-purple-100">
              {plan.calls.map((call, index) => (
                <li className="py-4 first:pt-0" key={`${call.kind}-${index}`}>
                  <p className="flex items-center gap-2 text-sm font-semibold">
                    {plan.transactionHashes[index] && (
                      <CheckCircle2 className="size-4 text-green-700" />
                    )}
                    {index + 1}.{" "}
                    {call.kind === "approval" ? "Approve token allowance" : "Execute swap"}
                  </p>
                  <p className="mt-2 break-all font-mono text-xs text-slate-600">
                    Contract: {call.to}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    Native value: {formatUnits(BigInt(call.value), 18)} ETH
                  </p>
                  <details className="mt-2 text-xs text-slate-600">
                    <summary className="cursor-pointer">Inspect calldata</summary>
                    <p className="mt-2 break-all font-mono">{call.data}</p>
                  </details>
                  {plan.transactionHashes[index] && (
                    <a
                      className="mt-2 block break-all text-xs text-purple-700 underline"
                      href={`https://basescan.org/tx/${plan.transactionHashes[index]}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      View confirmed receipt
                    </a>
                  )}
                </li>
              ))}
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
                    I reviewed the assets, recipient, amount, minimum received, and transaction
                    targets above.
                  </span>
                </label>
                <Button
                  className="mt-5"
                  disabled={busy || Boolean(blocker) || !acknowledged || !client}
                  onClick={() => {
                    void advance();
                  }}
                >
                  {busy
                    ? "Review in progress…"
                    : pendingHash
                      ? "Verify submitted receipt"
                      : `Validate and sign ${next?.kind === "approval" ? "approval" : "swap"}`}
                </Button>
                <p className="mt-3 text-xs leading-6 text-slate-600">
                  Validation checks the signed challenge and simulates the next call. Wallet
                  confirmation is required separately. Network gas costs are shown by your wallet.
                </p>
              </>
            )}
            {pendingHash && (
              <p className="mt-4 break-all text-xs text-slate-700">
                Submitted transaction:{" "}
                <a
                  className="text-purple-700 underline"
                  href={`https://basescan.org/tx/${pendingHash}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {pendingHash}
                </a>
                . If receipt recording fails, retry verification; do not submit the same call again.
              </p>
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
