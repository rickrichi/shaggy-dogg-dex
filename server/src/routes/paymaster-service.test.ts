import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { mountPaymasterWebService, publicSponsorshipError } from "./paymaster-service.js";
import { preflight } from "../cors/preflight.js";

const paymaster = "0x9cD40EBa4B0793C43FdF8C5A3272073820f77CB4";
const sender = "0x9dC0a2E92cC1f08050D2c5F560A45229CcF47C98";
const entryPoint = "0x0000000071727De22E5E9d8BAf0edAc6f37da032";
const op = {
  sender,
  nonce: "0x0",
  callData: "0x1234",
  maxFeePerGas: "0x1",
  maxPriorityFeePerGas: "0x0",
  callGasLimit: "0x10",
  verificationGasLimit: "0x20",
  preVerificationGas: "0x30",
};
function fixture(ready = true) {
  const app = new Hono();
  app.use("*", preflight());
  const sign = vi.fn(async (c) =>
    c.json({
      paymaster,
      paymasterData: `0x${"11".repeat(71)}`,
      paymasterVerificationGasLimit: "140000",
      paymasterPostOpGasLimit: "110000",
    })
  );
  app.post("/api/paymaster/sign", sign);
  const readEntryPoint = vi.fn(async () => entryPoint);
  mountPaymasterWebService(app, { ready, paymaster, entryPoint: readEntryPoint });
  const request = (method: string, params: unknown[] = [op, entryPoint, "0x2105", { paymaster }]) =>
    app.request("/api/paymaster/service", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 7, method, params }),
    });
  return { app, sign, request, readEntryPoint };
}
describe("ERC-7677 service shared by Vercel and local/Render", () => {
  it.each(["pm_getPaymasterStubData", "pm_getPaymasterData"])(
    "adapts %s through the existing signer policy",
    async (method) => {
      const f = fixture();
      const result = await (await f.request(method)).json();
      expect(result).toMatchObject({
        jsonrpc: "2.0",
        id: 7,
        result: {
          paymaster,
          paymasterVerificationGasLimit: "0x222e0",
          paymasterPostOpGasLimit: "0x1adb0",
        },
      });
      expect(f.sign).toHaveBeenCalledOnce();
      const payload = await f.sign.mock.calls[0]![0].req.json();
      expect(payload).toMatchObject({
        sender,
        callGasLimit: "16",
        verificationGasLimit: "32",
        preVerificationGas: "48",
        maxFeePerGas: "1",
      });
    }
  );
  it("preserves signer rejection instead of returning usable sponsor data", async () => {
    const f = fixture();
    f.sign.mockImplementationOnce(async (c) =>
      c.json({ error: "Wallet is in its sponsorship cooldown" }, 400)
    );
    const result = await (await f.request("pm_getPaymasterData")).json();
    expect(result.error.message).toContain("cooldown");
    expect(result.result).toBeUndefined();
  });
  it("rejects requests on another chain before asking the signer", async () => {
    const f = fixture();
    expect(
      await (await f.request("pm_getPaymasterData", [op, entryPoint, "0x1"])).json()
    ).toMatchObject({ error: { code: -32602 } });
    expect(f.sign).not.toHaveBeenCalled();
  });
  it("rejects an account/paymaster EntryPoint mismatch", async () => {
    const f = fixture();
    const result = await (
      await f.request("pm_getPaymasterData", [
        op,
        "0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108",
        "0x2105",
      ])
    ).json();
    expect(result.error.message).toContain("EntryPoints do not match");
    expect(f.sign).not.toHaveBeenCalled();
  });
  it("refuses authorization upgrades and a different active paymaster", async () => {
    const f = fixture();
    for (const params of [
      [{ ...op, eip7702Auth: {} }, entryPoint, "0x2105"],
      [op, entryPoint, "0x2105", { paymaster: sender }],
    ]) {
      expect(await (await f.request("pm_getPaymasterData", params)).json()).toHaveProperty("error");
    }
    expect(f.sign).not.toHaveBeenCalled();
  });
  it("exposes only the public sponsorship endpoint to wallet preflight requests", async () => {
    const f = fixture();
    const headers = {
      origin: "https://wallet.example",
      "access-control-request-method": "POST",
      "access-control-request-headers": "content-type",
    };
    const service = await f.app.request("/api/paymaster/service", { method: "OPTIONS", headers });
    expect(service.status).toBe(204);
    expect(service.headers.get("access-control-allow-origin")).toBe("*");
    expect(
      (await f.app.request("/api/paymaster/sign", { method: "OPTIONS", headers })).status
    ).toBe(403);
  });
  it("rejects unknown methods and unconfigured programs", async () => {
    expect(await (await fixture().request("eth_sendTransaction")).json()).toMatchObject({
      error: { code: -32601 },
    });
    expect(await (await fixture(false).request("pm_getPaymasterData")).json()).toMatchObject({
      error: { code: -32000 },
    });
  });
  it("redacts upstream service URLs in public errors", () => {
    expect(publicSponsorshipError(new Error("Failed https://rpc.example/private-key"))).toBe(
      "Failed [service endpoint]"
    );
  });
});
