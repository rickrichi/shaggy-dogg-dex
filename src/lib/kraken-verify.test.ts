import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { verifyKraken } from "./kraken-verify";

import type { LiveAccount } from "@/hooks/useLiveAccounts";

const config = vi.hoisted(() => ({ ARB_PRIVATE_API: false }));
vi.mock("@/config/crypto-arb", () => config);

const answer = (status: string, ok = true) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok,
      status: ok ? 200 : 503,
      json: async () => ({ error: [], result: { status } }),
    }))
  );
const account = (extra: Partial<LiveAccount>) =>
  vi.fn(async () => ({ kraken: { configured: true, mode: "live", ...extra } as LiveAccount }));

beforeEach(() => {
  config.ARB_PRIVATE_API = false;
  answer("online");
});
afterEach(() => vi.unstubAllGlobals());

describe("on the public site", () => {
  it("checks Kraken and verifies the account through the authenticated private connection", async () => {
    const refresh = account({});
    const result = await verifyKraken(refresh);
    expect(result.tone).toBe("ok");
    expect(result.message).toMatch(/API is online.*account key works/);
    expect(refresh).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith(
      "https://api.kraken.com/0/public/SystemStatus",
      expect.anything()
    );
  });

  it("reports maintenance and an unreachable API", async () => {
    answer("maintenance");
    expect(await verifyKraken(account({}))).toMatchObject({
      tone: "warn",
      message: expect.stringContaining("down for maintenance"),
    });
    answer("online", false);
    expect((await verifyKraken(account({}))).tone).toBe("error");
  });
});

describe("with the local desk", () => {
  beforeEach(() => {
    config.ARB_PRIVATE_API = true;
  });

  it("confirms a working key", async () => {
    expect(await verifyKraken(account({}))).toMatchObject({
      tone: "ok",
      message: expect.stringContaining("Your account key works"),
    });
  });

  it("never calls a missing key or a silent desk verified", async () => {
    expect(await verifyKraken(account({ configured: false }))).toMatchObject({
      tone: "warn",
      message: expect.stringContaining("No Kraken key"),
    });
    expect(
      (await verifyKraken(account({ configured: false, error: "EAPI:Invalid key" }))).message
    ).toContain("Invalid key");
    expect((await verifyKraken(async () => ({}))).tone).toBe("error");
  });
});
