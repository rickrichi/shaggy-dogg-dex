import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useUserActivity } from "./useUserActivity";

import type { ActivitySnapshot } from "@/lib/activity";

const mocks = vi.hoisted(() => ({
  account: {
    address: "0x1111111111111111111111111111111111111111" as string | undefined,
    isConnected: true,
  },
  load: vi.fn(),
}));
vi.mock("wagmi", () => ({ useAccount: () => mocks.account }));
vi.mock("@/lib/activity", async (original) => ({
  ...(await original<typeof import("@/lib/activity")>()),
  loadUserActivity: mocks.load,
}));

const empty = (): ActivitySnapshot => ({ transactions: [], warnings: [], scannedChains: 1 });
const deferred = () => {
  let resolve!: (value: ActivitySnapshot) => void;
  const promise = new Promise<ActivitySnapshot>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
describe("useUserActivity wallet isolation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.account = { address: "0x1111111111111111111111111111111111111111", isConnected: true };
  });
  it("does not let a late old-account response replace the new account's data", async () => {
    const first = deferred(),
      second = deferred();
    mocks.load.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { result, rerender } = renderHook(useUserActivity);
    await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(1));
    mocks.account = { address: "0x2222222222222222222222222222222222222222", isConnected: true };
    rerender();
    expect(result.current.transactions).toEqual([]);
    await act(async () => {
      second.resolve({ ...empty(), warnings: ["new wallet"] });
    });
    expect(result.current.warnings).toEqual(["new wallet"]);
    await act(async () => {
      first.resolve({ ...empty(), warnings: ["old wallet"] });
    });
    expect(result.current.warnings).toEqual(["new wallet"]);
  });
  it("clears immediately on disconnect and ignores the outstanding response", async () => {
    const pending = deferred();
    mocks.load.mockReturnValue(pending.promise);
    const { result, rerender } = renderHook(useUserActivity);
    mocks.account = { address: undefined, isConnected: false };
    rerender();
    await act(async () => {
      pending.resolve({ ...empty(), warnings: ["old"] });
    });
    expect(result.current.transactions).toEqual([]);
    expect(result.current.warnings).toEqual([]);
    expect(result.current.stats.totalSwaps).toBe(0);
  });
});
