import { Link, MemoryRouter, Route, Routes } from "react-router-dom";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KrakenScannerProvider, useKrakenScanner } from "./KrakenScannerProvider";

function Controls() {
  const scanner = useKrakenScanner();
  return (
    <>
      <button onClick={() => scanner.setEnabled(!scanner.enabled)}>Toggle scanning</button>
      <button onClick={() => scanner.setCapital(100)}>Budget 100</button>
      <button onClick={() => void scanner.scan()}>Manual scan</button>
      <output>{scanner.enabled ? "Scanning ON" : "Scanning OFF"}</output>
      <output>Routes: {scanner.opportunities.length}</output>
      <output>Fee: {scanner.takerFee ?? "unknown"}</output>
      {scanner.error && <p role="alert">{scanner.error}</p>}
      <Link to="/away">Leave scanner</Link>
    </>
  );
}
function show() {
  return render(
    <MemoryRouter initialEntries={["/scanner"]} useTransitions={false}>
      <KrakenScannerProvider>
        <Routes>
          <Route path="/scanner" element={<Controls />} />
          <Route path="/away" element={<Link to="/scanner">Return to scanner</Link>} />
        </Routes>
      </KrakenScannerProvider>
    </MemoryRouter>
  );
}
const success = () =>
  Promise.resolve({ ok: true, json: async () => ({ opportunities: [] }) } as Response);
beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn(success));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const click = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
};

describe("background Kraken scanning", () => {
  it("publishes the public scanner fee assumption", async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      json: async () => ({ opportunities: [], takerFee: 0.008 }),
    } as Response);
    show();
    await click("Toggle scanning");
    expect(screen.getByText("Fee: 0.008")).toBeVisible();
  });
  it("keeps making scan requests while the scanner page is unmounted and stays ON on return", async () => {
    show();
    expect(fetch).not.toHaveBeenCalled();
    await click("Toggle scanning");
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.click(screen.getByRole("link", { name: "Leave scanner" }));
    });
    expect(screen.queryByText("Scanning ON")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3500);
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    await act(async () => {
      fireEvent.click(screen.getByRole("link", { name: "Return to scanner" }));
    });
    expect(screen.getByText("Scanning ON")).toBeVisible();
    await click("Toggle scanning");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7000);
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("restores ON and the selected budget after the entire app remounts", async () => {
    const first = show();
    await click("Budget 100");
    await click("Toggle scanning");
    first.unmount();
    await act(async () => {
      show();
    });
    expect(screen.getByText("Scanning ON")).toBeVisible();
    expect(vi.mocked(fetch).mock.calls.at(-1)?.[0]).toContain("capital_usdc=100");
    await click("Toggle scanning");
    expect(JSON.parse(localStorage.getItem("shaggy:kraken-triangle-scanner:v1")!).enabled).toBe(
      false
    );
  });
  it("shows a missing scanner service without silently turning the saved switch off", async () => {
    vi.mocked(fetch).mockResolvedValue({ ok: false, status: 404 } as Response);
    show();
    await click("Toggle scanning");
    expect(screen.getByRole("alert")).toHaveTextContent("unavailable on this site (404)");
    expect(screen.getByText("Scanning ON")).toBeVisible();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3500);
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(
      vi
        .mocked(fetch)
        .mock.calls.every(([, options]) => !options?.method || options.method === "GET")
    ).toBe(true);
  });
  it("does not overlap slow scans or accept an old budget response", async () => {
    let resolve!: (value: Response) => void;
    vi.mocked(fetch).mockReturnValueOnce(
      new Promise((r) => {
        resolve = r;
      })
    );
    show();
    await click("Toggle scanning");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3500);
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    const oldSignal = vi.mocked(fetch).mock.calls[0]?.[1]?.signal;
    await click("Budget 100");
    expect(oldSignal?.aborted).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
    await act(async () => {
      resolve({ ok: true, json: async () => ({ opportunities: [{ id: "old" }] }) } as Response);
    });
    expect(screen.getByText("Routes: 0")).toBeVisible();
  });
});
