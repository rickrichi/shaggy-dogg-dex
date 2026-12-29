import { useCallback, useEffect, useRef, useState } from "react";

import {
  NONFUNGIBLE_POSITION_MANAGER_ABI,
  NONFUNGIBLE_POSITION_MANAGER_BASE,
} from "@/lib/amm/uniswap-v3";
import {
  decodeMintOutcome,
  hasUnresolvedTransactions,
  JOURNEY_EVENT,
  journeyStorageKey,
  type LiquidityJourney,
  loadJourney,
  patchStep,
  receiptFee,
  type ReceiptLike,
  saveJourney,
  type SupplyStep,
} from "@/lib/liquidity-journey";

import type { Address, Hash } from "viem";
import type { usePublicClient } from "wagmi";

type Client = ReturnType<typeof usePublicClient>;

interface Context {
  owner?: Address | undefined;
  chainId?: number | undefined;
  pairId: string;
  feeTier: number;
  tokenAddress: Address;
}

export function useLiquidityJourney(context: Context, client: Client) {
  const { owner, chainId, pairId, feeTier, tokenAddress } = context;

  const key = owner && chainId === 8453 ? journeyStorageKey(owner, pairId, feeTier) : "";

  const currentKey = useRef(key);
  currentKey.current = key;

  const clientRef = useRef(client);
  clientRef.current = client;

  const current = useRef<LiquidityJourney | null>(null);

  const revision = useRef(0);

  const tracking = useRef(false);

  const checking = useRef(false);

  const [saved, setSaved] = useState<{ key: string; journey: LiquidityJourney | null }>({
    key: "",
    journey: null,
  });

  const [rechecking, setRechecking] = useState(false);

  const [verifiedKey, setVerifiedKey] = useState("");

  const [storageError, setStorageError] = useState(false);

  const journey = saved.key === key ? saved.journey : null;

  const commit = useCallback((next: LiquidityJourney) => {
    revision.current++;

    const target = journeyStorageKey(next.owner, next.pairId, next.feeTier);

    const stored = saveJourney(next);

    if (currentKey.current === target) {
      current.current = next;

      setSaved({ key: target, journey: next });

      if (!stored) setStorageError(true);
    }

    return next;
  }, []);

  const readReceipt = useCallback(async (hash: Hash): Promise<ReceiptLike> => {
    const rpc = clientRef.current;

    if (!rpc) throw new Error("Base RPC unavailable");

    const receipt = await rpc.getTransactionReceipt({ hash });

    if (receipt.transactionHash.toLowerCase() !== hash.toLowerCase())
      throw new Error("Receipt hash mismatch");

    let l1Fee: string | bigint | undefined = (receipt as unknown as ReceiptLike).l1Fee;

    let operator: Partial<ReceiptLike> = {};

    if (typeof rpc.request === "function") {
      try {
        const raw = await rpc.request({ method: "eth_getTransactionReceipt", params: [hash] });

        if (
          raw &&
          "l1Fee" in raw &&
          (typeof raw.l1Fee === "string" || typeof raw.l1Fee === "bigint")
        )
          l1Fee = raw.l1Fee;

        if (raw) {
          const fields = raw as unknown as Record<string, unknown>;

          if (fields.daFootprintGasScalar !== undefined && fields.daFootprintGasScalar !== null)
            operator.daFootprintGasScalar = fields.daFootprintGasScalar as string | number | bigint;
          for (const field of [
            "operatorFee",
            "operatorFeeScalar",
            "operatorFeeConstant",
          ] as const) {
            const value = fields[field];

            if (typeof value === "string" || typeof value === "bigint")
              operator = { ...operator, [field]: value };
          }
        }
      } catch {
        /* Keep execution cost explicitly partial when L1 data cost is unavailable. */
      }
    }

    return { ...receipt, ...operator, ...(l1Fee !== undefined ? { l1Fee } : {}) } as ReceiptLike;
  }, []);

  const verifiedMint = useCallback(async (receipt: ReceiptLike, record: LiquidityJourney) => {
    if (
      receipt.from?.toLowerCase() !== record.owner.toLowerCase() ||
      receipt.to?.toLowerCase() !== NONFUNGIBLE_POSITION_MANAGER_BASE.toLowerCase()
    )
      return undefined;

    const outcome = decodeMintOutcome(receipt, record);

    if (!outcome || !clientRef.current) return undefined;

    const position = await clientRef.current.readContract({
      address: NONFUNGIBLE_POSITION_MANAGER_BASE,
      abi: NONFUNGIBLE_POSITION_MANAGER_ABI,

      functionName: "positions",
      args: [BigInt(outcome.tokenId)],
      blockNumber: receipt.blockNumber,
    });

    if (
      position[2].toLowerCase() !== outcome.token0.toLowerCase() ||
      position[3].toLowerCase() !== outcome.token1.toLowerCase() ||
      position[4] !== record.feeTier
    )
      return undefined;

    return outcome;
  }, []);

  const reconcile = useCallback(
    async (record?: LiquidityJourney | null) => {
      if (tracking.current || checking.current) return;

      const initial = record ?? current.current;

      if (
        !initial ||
        !clientRef.current ||
        typeof clientRef.current.getTransactionReceipt !== "function"
      )
        return;

      checking.current = true;

      const startingRevision = revision.current;

      const target = journeyStorageKey(initial.owner, initial.pairId, initial.feeTier);

      if (currentKey.current === target) setRechecking(true);

      let next = structuredClone(initial);

      let allChecked = initial.attempts.length > 0;

      next.mint =
        initial.mint &&
        initial.attempts.some(
          (a) =>
            a.step === "mint" &&
            a.status === "confirmed" &&
            a.hash.toLowerCase() === initial.mint?.transactionHash.toLowerCase()
        )
          ? initial.mint
          : undefined;

      for (const attempt of initial.attempts) {
        if (attempt.status === "replaced") continue;

        try {
          const receipt = await readReceipt(attempt.hash);

          const cancelled = attempt.status === "cancelled";

          const status =
            receipt.status === "success" ? (cancelled ? "cancelled" : "confirmed") : "reverted";

          next.attempts = next.attempts.map((a) =>
            a.hash === attempt.hash ? { ...a, status, ...receiptFee(receipt) } : a
          );

          const activeStep = next.steps.find((s) => s.id === attempt.step);

          if (activeStep?.hash === attempt.hash)
            next = patchStep(next, attempt.step, {
              status:
                status === "confirmed"
                  ? "confirmed"
                  : status === "cancelled"
                    ? "cancelled"
                    : "failed",

              error:
                status === "reverted" ? "Transaction reverted. Review before resuming." : undefined,
            });

          if (attempt.step === "mint" && status !== "confirmed") next.mint = undefined;
          if (attempt.step === "mint" && status === "confirmed") {
            const outcome = await verifiedMint(receipt, next);

            next.mint = outcome;

            if (!outcome) {
              allChecked = false;

              next = patchStep(next, "mint", {
                status: "confirmed",
                error:
                  "Mint confirmed; position details could not be decoded. Check the explorer before starting another deposit.",
              });
            }
          }
        } catch {
          allChecked = false;

          // A missing receipt is still unresolved; never infer failure or resend it.
        }
      }

      next.steps = next.steps.map((s) =>
        s.status === "signature"
          ? {
              ...s,
              status: "ambiguous",
              error:
                "Wallet confirmation was interrupted before a hash was saved. Check your wallet and explorer. Do not resume if a transaction was broadcast.",
            }
          : s
      );

      checking.current = false;

      if (
        revision.current !== startingRevision ||
        currentKey.current !== target ||
        tracking.current
      ) {
        if (currentKey.current === target) setRechecking(false);

        return;
      }

      commit(next);

      if (currentKey.current === target) {
        setVerifiedKey(
          allChecked &&
            (!next.steps.some((s) => s.id === "mint" && s.status === "confirmed") ||
              Boolean(next.mint))
            ? target
            : ""
        );

        setRechecking(false);
      }
    },
    [commit, readReceipt, verifiedMint]
  );

  useEffect(() => {
    revision.current++;

    current.current = null;

    setRechecking(false);

    setVerifiedKey("");

    setStorageError(false);

    if (!key || !owner) {
      setSaved({ key, journey: null });
      return;
    }

    const loaded = loadJourney(owner, pairId, feeTier);

    const valid =
      loaded?.tokenAddress.toLowerCase() === tokenAddress.toLowerCase()
        ? {
            ...loaded,
            steps: loaded.steps.map((s) =>
              s.status === "signature"
                ? {
                    ...s,
                    status: "ambiguous" as const,
                    error:
                      "Wallet request was interrupted before a hash was saved. Check wallet activity before resolving.",
                  }
                : s
            ),
          }
        : null;

    current.current = valid;

    setSaved({ key, journey: valid });

    if (valid) void reconcile(valid);
  }, [key, owner, pairId, feeTier, tokenAddress, reconcile]);

  useEffect(() => {
    if (!hasUnresolvedTransactions(journey)) return;

    const interval = window.setInterval(() => {
      void reconcile();
    }, 12_000);

    return () => window.clearInterval(interval);
  }, [journey, reconcile]);

  const track = useCallback(
    async (record: LiquidityJourney, step: SupplyStep, send: () => Promise<Hash>) => {
      if (
        hasUnresolvedTransactions(record) ||
        record.steps.some((s) => s.id === "mint" && s.status === "confirmed")
      )
        throw new Error("Reconcile the existing transaction before submitting another operation.");
      tracking.current = true;

      let next = commit(patchStep(record, step, { status: "signature", error: undefined }));

      let hash: Hash | undefined;

      let cancelled = false;

      try {
        hash = await send();

        const pendingHash = hash;

        next = patchStep(next, step, { status: "submitted", hash });

        next.attempts.push({ step, hash, submittedAt: Date.now(), status: "submitted" });

        commit(next); // Save immediately, before waiting or any other RPC.

        const rpc = clientRef.current;

        if (!rpc) throw new Error("Base RPC unavailable; transaction saved for recovery.");

        const waited = await rpc.waitForTransactionReceipt({
          hash,

          onReplaced: ({ reason, transaction, transactionReceipt }) => {
            const previousHash = next.steps.find((s) => s.id === step)?.hash ?? pendingHash;

            cancelled = reason !== "repriced";

            next.attempts = next.attempts.map((a) =>
              a.hash === previousHash ? { ...a, status: "replaced" } : a
            );

            const replacementHash = transaction.hash;

            next.attempts.push({
              step,
              hash: replacementHash,
              submittedAt: Date.now(),
              status: cancelled ? "cancelled" : "submitted",
            });

            next = patchStep(next, step, {
              hash: replacementHash,
              status: cancelled ? "cancelled" : "submitted",
            });

            if (cancelled)
              next.attempts = next.attempts.map((a) =>
                a.hash === replacementHash
                  ? { ...a, ...receiptFee(transactionReceipt as unknown as ReceiptLike) }
                  : a
              );

            commit(next);
          },
        });

        const receipt = await readReceipt(waited.transactionHash).catch(
          () => waited as unknown as ReceiptLike
        );

        const actualHash = receipt.transactionHash;

        const fee = receiptFee(receipt);

        const result =
          receipt.status === "success" ? (cancelled ? "cancelled" : "confirmed") : "reverted";

        next.attempts = next.attempts.map((a) =>
          a.hash === actualHash ? { ...a, status: result, ...fee } : a
        );

        next = patchStep(next, step, {
          hash: actualHash,
          status:
            result === "confirmed" ? "confirmed" : result === "cancelled" ? "cancelled" : "failed",

          error: cancelled
            ? "Transaction cancelled in your wallet."
            : result === "reverted"
              ? "Transaction reverted."
              : undefined,
        });

        if (step === "mint" && result === "confirmed") {
          try {
            next.mint = await verifiedMint(receipt, next);
          } catch {
            next.mint = undefined;
          }
        }

        commit(next);

        if (result !== "confirmed")
          throw new Error(
            cancelled ? "Transaction cancelled in your wallet." : "Transaction reverted."
          );

        setVerifiedKey(
          next.mint || step !== "mint"
            ? journeyStorageKey(next.owner, next.pairId, next.feeTier)
            : ""
        );

        return { journey: next, receipt };
      } catch (error) {
        if (!hash) {
          const rejected =
            error instanceof Error &&
            (error.name.includes("UserRejected") ||
              error.message.toLowerCase().includes("user rejected"));

          const code =
            error && typeof error === "object" && "code" in error ? error.code : undefined;

          next = commit(
            patchStep(next, step, {
              status: rejected || code === 4001 ? "failed" : "ambiguous",

              error:
                rejected || code === 4001
                  ? "Wallet request rejected. Review and resume when ready."
                  : "Wallet request ended without a saved hash. Check wallet activity before resolving; a transaction may have been sent.",
            })
          );
        }

        throw error;
      } finally {
        tracking.current = false;
      }
    },
    [commit, readReceipt, verifiedMint]
  );

  const reset = useCallback(() => {
    const old = current.current;

    if (
      !old ||
      hasUnresolvedTransactions(old) ||
      (old.steps.some((s) => s.id === "mint" && s.status === "confirmed") &&
        verifiedKey !== currentKey.current)
    )
      return false;

    try {
      const oldKey = journeyStorageKey(old.owner, old.pairId, old.feeTier);

      localStorage.setItem(`${oldKey}:archive:${old.createdAt}`, JSON.stringify(old));

      localStorage.removeItem(oldKey);

      current.current = null;
      revision.current++;

      setSaved({ key: currentKey.current, journey: null });
      setVerifiedKey("");

      window.dispatchEvent(new Event(JOURNEY_EVENT));
      return true;
    } catch {
      setStorageError(true);
      return false;
    }
  }, [verifiedKey]);

  const resolveSignature = useCallback(
    (step: SupplyStep) => {
      const record = current.current;

      if (!record || record.steps.find((s) => s.id === step)?.status !== "ambiguous") return;

      commit(
        patchStep(record, step, {
          status: "failed",
          error: "You confirmed no transaction was sent. Review and resume explicitly.",
        })
      );
    },
    [commit]
  );

  return {
    journey,
    commit,
    track,
    reconcile,
    reset,
    resolveSignature,
    rechecking,
    storageError,

    verified: Boolean(key && verifiedKey === key),
    blocked: rechecking || hasUnresolvedTransactions(journey),
  };
}
