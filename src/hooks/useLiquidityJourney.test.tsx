import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  createJourney,
  journeyStorageKey,
  loadJourney,
  patchStep,
  saveJourney,
} from "@/lib/liquidity-journey";

import { useLiquidityJourney } from "./useLiquidityJourney";

import type { usePublicClient } from "wagmi";

const OWNER = "0x88315fb3a3dc6ce4c997caecdc74637c72857d28";
const TOKEN = "0x3f6eb1ddbfc665a8760bc77d00125ba486871cfb";
const HASH = `0x${"1".repeat(64)}` as `0x${string}`;
const context = {
  owner: OWNER,
  chainId: 8453,
  pairId: "dsnak-weth",
  feeTier: 10000,
  tokenAddress: TOKEN,
} as const;
const record = () =>
  createJourney({
    owner: OWNER,
    pairId: "dsnak-weth",
    feeTier: 10000,
    tokenAddress: TOKEN,
    tokenSymbol: "DSNAK",
    tokenDecimals: 18,
    tokenDesired: "997000",
    wethDesired: "0.000000072078016647",
  });
beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => data.set(k, v),
    removeItem: (k: string) => data.delete(k),
    key: (i: number) => [...data.keys()][i] ?? null,
    get length() {
      return data.size;
    },
  });
});
const client = (methods: Record<string, unknown>) => methods as ReturnType<typeof usePublicClient>;
describe("journey receipt-only recovery", () => {
  it("recovers a submitted wrap and never sends anything on mount", async () => {
    const r = patchStep(record(), "wrap", { status: "submitted", hash: HASH });
    r.attempts = [{ step: "wrap", hash: HASH, status: "submitted", submittedAt: 1 }];
    saveJourney(r);
    const send = vi.fn();
    const get = vi.fn().mockResolvedValue({
      status: "success",
      transactionHash: HASH,
      blockNumber: 1n,
      gasUsed: 100n,
      effectiveGasPrice: 2n,
      l1Fee: 3n,
      logs: [],
    });
    const { result } = renderHook(() =>
      useLiquidityJourney(context, client({ getTransactionReceipt: get, writeContract: send }))
    );
    await waitFor(() => expect(result.current.journey?.steps[0]?.status).toBe("confirmed"));
    expect(send).not.toHaveBeenCalled();
    expect(result.current.journey?.attempts[0]?.feeWei).toBe("203");
  });
  it("keeps an unmined mint unresolved and blocks reset", async () => {
    const r = patchStep(record(), "mint", { status: "submitted", hash: HASH });
    r.attempts = [{ step: "mint", hash: HASH, status: "submitted", submittedAt: 1 }];
    saveJourney(r);
    const rpc = client({
      getTransactionReceipt: vi.fn().mockRejectedValue(new Error("not found")),
    });
    const { result } = renderHook(() => useLiquidityJourney(context, rpc));
    await waitFor(() => expect(result.current.rechecking).toBe(false));
    expect(result.current.blocked).toBe(true);
    act(() => result.current.reset());
    expect(result.current.journey?.attempts).toHaveLength(1);
  });
  it("treats a pre-hash interrupted mint as ambiguous until explicit resolution", async () => {
    saveJourney(patchStep(record(), "mint", { status: "signature" }));
    const { result } = renderHook(() =>
      useLiquidityJourney(context, client({ getTransactionReceipt: vi.fn() }))
    );
    await waitFor(() => expect(result.current.journey?.steps[3]?.status).toBe("ambiguous"));
    expect(result.current.blocked).toBe(true);
    act(() => result.current.resolveSignature("mint"));
    expect(result.current.journey?.steps[3]?.status).toBe("failed");
    expect(result.current.blocked).toBe(false);
  });
  it("persists a hash before waiting and keeps it unresolved after timeout", async () => {
    const rpc = client({
      waitForTransactionReceipt: vi.fn().mockImplementation(() => {
        expect(loadJourney(OWNER, "dsnak-weth", 10000)?.attempts[0]?.hash).toBe(HASH);
        return Promise.reject(new Error("timeout"));
      }),
    });
    const { result } = renderHook(() => useLiquidityJourney(context, rpc));
    await act(async () => {
      await expect(result.current.track(record(), "mint", async () => HASH)).rejects.toThrow(
        "timeout"
      );
    });
    expect(result.current.journey?.steps[3]?.status).toBe("submitted");
    expect(result.current.blocked).toBe(true);
  });
  it("scopes loaded state to the connected wallet and token", async () => {
    saveJourney(record());
    const rpc = client({ getTransactionReceipt: vi.fn() });
    const { result, rerender } = renderHook(
      ({ owner }) => useLiquidityJourney({ ...context, owner }, rpc),
      { initialProps: { owner: OWNER as `0x${string}` } }
    );
    await waitFor(() => expect(result.current.journey?.owner).toBe(OWNER));
    rerender({ owner: "0x0000000000000000000000000000000000000001" });
    await waitFor(() => expect(result.current.journey).toBeNull());
    expect(localStorage.getItem(journeyStorageKey(OWNER, "dsnak-weth", 10000))).toBeTruthy();
  });
  it("preserves a saved completed receipt offline, marks it unverified and never sends", async () => {
    const complete = patchStep(record(), "mint", { status: "confirmed", hash: HASH });
    complete.attempts = [
      {
        step: "mint",
        hash: HASH,
        status: "confirmed",
        submittedAt: 1,
        feeWei: "203",
        feeComplete: true,
      },
    ];
    complete.mint = {
      tokenId: "7013659",
      amount0: "996999999997487167841314",
      amount1: "72078016647",
      token0: TOKEN,
      token1: "0x4200000000000000000000000000000000000006",
      blockNumber: "73651701",
      transactionHash: HASH,
    };
    saveJourney(complete);
    const send = vi.fn();
    const rpc = client({
      getTransactionReceipt: vi.fn().mockRejectedValue(new Error("offline")),
      writeContract: send,
    });
    const { result } = renderHook(() => useLiquidityJourney(context, rpc));
    await waitFor(() => expect(result.current.rechecking).toBe(false));
    expect(result.current.journey?.mint?.tokenId).toBe("7013659");
    expect(result.current.verified).toBe(false);
    expect(loadJourney(OWNER, "dsnak-weth", 10000)?.mint?.tokenId).toBe("7013659");
    act(() => {
      expect(result.current.reset()).toBe(false);
    });
    await act(async () => {
      await expect(result.current.track(complete, "mint", send)).rejects.toThrow(/Reconcile/);
    });
    expect(send).not.toHaveBeenCalled();
  });
  it("blocks direct replay of an ambiguous pre-hash mint", async () => {
    const pending = patchStep(record(), "mint", { status: "ambiguous" });
    const send = vi.fn();
    const { result } = renderHook(() => useLiquidityJourney(context, client({})));
    await act(async () => {
      await expect(result.current.track(pending, "mint", send)).rejects.toThrow(/Reconcile/);
    });
    expect(send).not.toHaveBeenCalled();
  });
});
