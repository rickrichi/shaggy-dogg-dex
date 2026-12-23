import { act, renderHook } from "@testing-library/react";
import { parseUnits } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useLiquidityCostPreview } from "./useLiquidityCostPreview";

const mock = vi.hoisted(() => ({ l1: vi.fn() }));
vi.mock("viem/op-stack", () => ({ estimateL1Fee: mock.l1 }));
const OWNER = "0x88315fb3A3dC6ce4c997caeCdc74637C72857d28" as const;
const TOKEN = "0x051c758521971f5c5a84edaf18eea12854375469" as const;
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as const;
const input = {
  owner: OWNER,
  chainId: 8453,
  token: TOKEN,
  decimals: 18,
  symbol: "SD",
  tokenAmount: "1000",
  wethAmount: "0.1",
  feeTier: 10000,
  sqrtPriceX96: 2n ** 96n,
  enabled: true,
};
function client(tokenAllowance = 0n, wethAllowance = 0n, wethBalance = 0n) {
  return {
    readContract: vi.fn(async (request: { address: string; functionName: string }) => {
      if (request.functionName === "allowance")
        return request.address === TOKEN ? tokenAllowance : wethAllowance;
      if (request.functionName === "balanceOf") return wethBalance;
      if (request.functionName === "getOperatorFee") return 2n;
      throw new Error("Unexpected read");
    }),
    getGasPrice: vi.fn().mockResolvedValue(10n),
    estimateGas: vi.fn<(request: { value: bigint }) => Promise<bigint>>().mockResolvedValue(100n),
  };
}
const estimate = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(451);
  });
};

describe("Remaining liquidity cost preview", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mock.l1.mockResolvedValue(3n);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("counts only remaining wraps/approvals plus mint and includes each network fee once", async () => {
    const rpc = client();
    const hook = renderHook(() => useLiquidityCostPreview(input, rpc as never));
    await estimate();
    expect(hook.result.current.steps.map((step) => step.id)).toEqual([
      "wrap",
      "approve-token",
      "approve-weth",
      "mint",
    ]);
    expect(hook.result.current.total).toBe(4020n);
    expect(hook.result.current.partial).toBe(false);
    hook.unmount();
    const satisfied = renderHook(() =>
      useLiquidityCostPreview(
        input,
        client(parseUnits("1000", 18), parseUnits("0.1", 18), parseUnits("0.1", 18)) as never
      )
    );
    await estimate();
    expect(satisfied.result.current.steps.map((step) => step.id)).toEqual(["mint"]);
    expect(satisfied.result.current.total).toBe(1005n);
  });

  it("keeps tiny WETH wrapping estimates in exact base units", async () => {
    const rpc = client();
    const hook = renderHook(() =>
      useLiquidityCostPreview({ ...input, wethAmount: "0.000000072078016647" }, rpc as never)
    );
    await estimate();
    const wrap = rpc.estimateGas.mock.calls.find((call) => call[0].value === 72078016647n);
    expect(wrap).toBeDefined();
    expect(hook.result.current.steps[0]!.id).toBe("wrap");
  });

  it("labels budgets and unavailable fee components as partial", async () => {
    const rpc = client();
    rpc.estimateGas.mockRejectedValue(new Error("Approvals required"));
    mock.l1.mockRejectedValue(new Error("L1 oracle unavailable"));
    const hook = renderHook(() => useLiquidityCostPreview(input, rpc as never));
    await estimate();
    expect(hook.result.current.partial).toBe(true);
    expect(hook.result.current.rough).toBe(true);
    expect(
      hook.result.current.steps.find((step) => step.id === "approve-token")!.fee
    ).toBeUndefined();
    expect(hook.result.current.steps.find((step) => step.id === "mint")!.rough).toBe(true);
  });

  it("does not turn a failed network estimate into a zero cost", async () => {
    const rpc = client();
    rpc.getGasPrice.mockRejectedValue(new Error("RPC unavailable"));
    const hook = renderHook(() => useLiquidityCostPreview(input, rpc as never));
    await estimate();
    expect(hook.result.current.total).toBeUndefined();
    expect(hook.result.current.partial).toBe(true);
  });

  it("ignores late results from a previous token selection", async () => {
    let release!: (price: bigint) => void;
    const old = new Promise<bigint>((resolve) => {
      release = resolve;
    });
    const rpc = client();
    rpc.getGasPrice.mockImplementationOnce(() => old);
    const hook = renderHook(
      ({ token, decimals, symbol }) =>
        useLiquidityCostPreview(
          {
            ...input,
            token,
            decimals,
            symbol,
          },
          rpc as never
        ),
      {
        initialProps: { token: TOKEN as string, decimals: 18, symbol: "SD" } as {
          token: typeof TOKEN | typeof USDC;
          decimals: number;
          symbol: string;
        },
      }
    );
    await estimate();
    hook.rerender({ token: USDC, decimals: 6, symbol: "USDC" });
    await estimate();
    const expected = hook.result.current.total;
    await act(async () => {
      release(999n);
      await Promise.resolve();
    });
    expect(hook.result.current.key).toContain(USDC);
    expect(hook.result.current.steps.find((step) => step.id === "approve-token")!.label).toBe(
      "Approve USDC"
    );
    expect(hook.result.current.total).toBe(expected);
  });
});
