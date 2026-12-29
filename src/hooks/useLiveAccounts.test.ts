import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useLiveAccounts } from "./useLiveAccounts";

const mode = vi.hoisted(() => ({ local: true }));
vi.mock("@/config/crypto-arb", () => ({
  get ARB_PRIVATE_API() {
    return mode.local;
  },
  get ARB_LIVE_API_URL() {
    return mode.local ? "http://localhost:8000" : "/api/private-arb";
  },
}));

class Source {
  static created = 0;
  static latest: Source;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn();
  constructor() {
    Source.created++;
    Source.latest = this;
  }
}
beforeEach(() => {
  mode.local = true;
  Source.created = 0;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("live account telemetry", () => {
  it("updates balances from successive events, expires stale data, and closes the stream", () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", Source);
    const { result, unmount } = renderHook(() => useLiveAccounts());
    const update = (cash: number) =>
      act(() =>
        Source.latest.onmessage?.({
          data: JSON.stringify({
            mode: "live",
            accounts: { alpaca: { mode: "live", configured: true, updatedAt: Date.now(), cash } },
          }),
        })
      );
    update(100);
    expect(result.current.alpacaAccount?.cash).toBe(100);
    update(95);
    expect(result.current.alpacaAccount?.cash).toBe(95);
    expect(result.current.alpacaAccount?.configured).toBe(true);
    act(() => vi.advanceTimersByTime(31000));
    expect(result.current.alpacaAccount?.configured).toBe(false);
    unmount();
    expect(Source.latest.close).toHaveBeenCalledOnce();
  });
});

describe("hosted owner account connection", () => {
  it("loads accounts through same-origin owner routes while leaving the local SSE connection unused", async () => {
    mode.local = false;
    vi.stubGlobal("EventSource", Source);
    const fetcher = vi.fn(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        url.endsWith("/status")
          ? { connected: true }
          : {
              configured: true,
              mode: "live",
              endpointVerified: true,
              updatedAt: Date.now(),
              cash: 50,
              free: { USD: 50 },
              total: { USD: 50 },
            },
    }));
    vi.stubGlobal("fetch", fetcher);
    const { result, unmount } = renderHook(() => useLiveAccounts());
    await waitFor(() => expect(result.current.krakenAccount?.configured).toBe(true));
    expect(result.current.alpacaAccount?.cash).toBe(50);
    expect(Source.created).toBe(0);
    expect(fetcher).toHaveBeenCalledWith(
      "/api/private-arb/api/kraken/account",
      expect.objectContaining({ credentials: "same-origin", cache: "no-store" })
    );
    unmount();
  });
  it.each([401, 403])(
    "clears private account data when owner access is lost (%s)",
    async (status) => {
      mode.local = false;
      let authorized = true;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => ({
          ok: authorized,
          status: authorized ? 200 : status,
          json: async () =>
            url.endsWith("/status")
              ? { connected: true }
              : {
                  configured: true,
                  mode: "live",
                  updatedAt: Date.now(),
                  cash: 75,
                },
        }))
      );
      const { result, unmount } = renderHook(() => useLiveAccounts());
      await waitFor(() => expect(result.current.krakenAccount?.configured).toBe(true));
      authorized = false;
      await act(async () => {
        await result.current.refresh();
      });
      expect(result.current.krakenAccount).toBeNull();
      expect(result.current.alpacaAccount).toBeNull();
      expect(result.current.connectionError).toMatch(/owner wallet/);
      unmount();
    }
  );
  it("does not request accounts while the relay is offline or the hook is disabled", async () => {
    mode.local = false;
    const fetcher = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ connected: false }),
    }));
    vi.stubGlobal("fetch", fetcher);
    const { result, unmount } = renderHook(() => useLiveAccounts());
    await waitFor(() => expect(result.current.connectionError).toMatch(/offline/));
    expect(fetcher).toHaveBeenCalledTimes(1);
    unmount();
    fetcher.mockClear();
    const disabled = renderHook(() => useLiveAccounts(false));
    await act(async () => {
      await disabled.result.current.refresh();
    });
    expect(fetcher).not.toHaveBeenCalled();
    disabled.unmount();
  });
});
