import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AtomicBracketingCard, BRACKETING_SUMMARY_PATH } from "./AtomicBracketing";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const now = Date.parse("2026-12-09T20:00:00Z");
function show(response: Response) {
  const request = vi.fn().mockResolvedValue(response);
  vi.stubGlobal("fetch", request);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <AtomicBracketingCard now={now} />
    </QueryClientProvider>
  );
  return request;
}
const summary = () => ({
  lastBlock: "123",
  lastBlockAt: new Date(now).toISOString(),
  bracketing: {
    mode: "shadow",
    submissionEnabled: false,
    pendingAt: new Date(now).toISOString(),
    lastError: null,
    evaluated: 2,
    feasible: 1,
    recent: [
      {
        tx: `0x${"a".repeat(64)}`,
        t: new Date(now).toISOString(),
        entryWei: "1000000000000000000",
        netWei: "2000000000000000",
        feasible: true,
      },
    ],
  },
});
describe("bracketing host card", () => {
  it("reads the authority route and labels estimated economics as shadow", async () => {
    const request = show(Response.json(summary()));
    expect(await screen.findByText("2 modeled", { exact: false })).toBeTruthy();
    expect(screen.getByText("1.000000")).toBeTruthy();
    expect(screen.getByText("0.002000")).toBeTruthy();
    expect(screen.getByText("Shadow · Ethereum")).toBeTruthy();
    expect(request).toHaveBeenCalledWith(BRACKETING_SUMMARY_PATH, expect.anything());
  });
  it("shows a missing plug-in without inventing telemetry", async () => {
    show(new Response("", { status: 404 }));
    expect(await screen.findByText(/not enabled on the bot host/)).toBeTruthy();
    expect(screen.queryByText("Feasible")).toBeNull();
  });
  it("reports stale pending data even when the block heartbeat is fresh", async () => {
    const body = summary();
    body.bracketing.pendingAt = new Date(now - 180000).toISOString();
    show(Response.json(body));
    expect(await screen.findByText("Pending feed or block data is stale.")).toBeTruthy();
  });
  it("renders live OperatorSwapSettlement canary status and risk limits when present", async () => {
    const body = Object.assign(summary(), {
      settlement: {
        mode: "live",
        privateSubmissionOnly: true,
        operator: "0x804E445427A0B867278a838C2d81a93A3A3200Be",
        contract: "0xfbC96FC2a512053c83a28c7516fBeDEba44EDDaF",
        relays: ["relay.flashbots.net", "rpc.titanbuilder.xyz"],
        risk: {
          halted: false,
          reason: null,
          realizedLossWei: "206471427328692",
          dailyLossLimitWei: "1500000000000000",
          maxLossPerSaleWei: "500000000000000",
          salesLanded: 1,
        },
        lastExecution: {
          status: "landed",
          txHash: "0xfd25fc3f96abd4956f9d5994ebbe539153dda935491755ed72d88636a5582c29",
          includedBlock: "26596384",
        },
      },
    });
    show(Response.json(body));
    expect(await screen.findByText("Settlement Canary · Live Private Relay")).toBeTruthy();
    expect(screen.getByText(/Sales landed: 1/)).toBeTruthy();
    expect(screen.getByText(/block 26596384/)).toBeTruthy();
  });
});
