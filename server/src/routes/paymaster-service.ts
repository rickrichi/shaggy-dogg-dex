import type { Hono } from "hono";
import { getAddress, isAddress, toHex, type Address } from "viem";

export const LUMSIAN_SPONSOR = { name: "Lumsian", website: "https://lumsian.com" } as const;
const SERVICE_PATH = "/api/paymaster/service";
const V07 = "0x0000000071727de22e5e9d8baf0edac6f37da032";
const V08 = "0x4337084d9e255ff0702461cf8895ce9e3b5ff108";
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const quantity = (value: unknown, fallback?: string): string => {
  if (value === undefined && fallback !== undefined) return fallback;
  if (
    typeof value !== "string" ||
    !/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]*)$/.test(value) ||
    value.length > 66
  )
    throw new Error("Expected a hex quantity");
  return BigInt(value).toString();
};
const bytes = (value: unknown): value is string =>
  typeof value === "string" && /^0x(?:[0-9a-fA-F]{2})*$/.test(value);

export function publicSponsorshipError(error: unknown): string {
  const short =
    error && typeof error === "object" && "shortMessage" in error ? error.shortMessage : undefined;
  const message =
    typeof short === "string"
      ? short
      : error instanceof Error
        ? error.message
        : "Sponsorship unavailable";
  return message.replace(/https?:\/\/[^\s]+/g, "[service endpoint]");
}

export interface PaymasterServiceOptions {
  ready: boolean;
  paymaster: Address | undefined;
  entryPoint: (paymaster: Address) => Promise<string>;
}

// Uses the existing signer route. Eligibility, portfolio calls, cooldowns, signatures and cost caps
// stay enforced there for BOTH stub and final requests; no second, less restricted signing path.
export function mountPaymasterWebService(app: Hono, options: PaymasterServiceOptions): void {
  app.options(SERVICE_PATH, (c) => {
    c.header("Access-Control-Allow-Origin", "*");
    c.header("Access-Control-Allow-Methods", "POST, OPTIONS");
    c.header("Access-Control-Allow-Headers", "Content-Type");
    return c.body(null, 204);
  });
  app.post(SERVICE_PATH, async (c) => {
    c.header("Access-Control-Allow-Origin", "*");
    c.header("Cache-Control", "no-store");
    const raw = await c.req.text();
    if (raw.length > 32_768)
      return c.json({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Request too large" },
      });
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON" } });
    }
    const id =
      record(body) && (typeof body.id === "string" || typeof body.id === "number") ? body.id : null;
    const fail = (code: number, message: string) =>
      c.json({ jsonrpc: "2.0", id, error: { code, message } });
    if (!record(body) || body.jsonrpc !== "2.0" || id === null)
      return fail(-32600, "Invalid JSON-RPC request");
    if (body.method !== "pm_getPaymasterStubData" && body.method !== "pm_getPaymasterData")
      return fail(-32601, "Method not supported");
    if (!options.ready || !options.paymaster)
      return fail(-32000, "Lumsian sponsorship service is not configured");
    try {
      if (!Array.isArray(body.params) || body.params.length < 3 || body.params.length > 4)
        throw new Error("Expected [userOperation, entryPoint, chainId, context]");
      const [op, ep, chain, context] = body.params;
      if (
        !record(op) ||
        typeof ep !== "string" ||
        !isAddress(ep) ||
        ![V07, V08].includes(ep.toLowerCase())
      )
        throw new Error("Unsupported EntryPoint");
      if (quantity(chain) !== "8453") throw new Error("Only Base Mainnet is eligible");
      if (context !== undefined && !record(context)) throw new Error("Invalid context");
      if (
        record(context) &&
        context.paymaster !== undefined &&
        (typeof context.paymaster !== "string" ||
          context.paymaster.toLowerCase() !== options.paymaster.toLowerCase())
      )
        throw new Error("Paymaster is not the active Lumsian program");
      if (
        typeof op.sender !== "string" ||
        !isAddress(op.sender) ||
        !bytes(op.callData) ||
        op.callData.length > 24_578
      )
        throw new Error("Invalid sender or callData");
      if (
        op.paymaster !== undefined &&
        (typeof op.paymaster !== "string" ||
          op.paymaster.toLowerCase() !== options.paymaster.toLowerCase())
      )
        throw new Error("Paymaster mismatch");
      const actualEp = await options.entryPoint(options.paymaster);
      if (actualEp.toLowerCase() !== ep.toLowerCase())
        throw new Error("Account and paymaster EntryPoints do not match");
      const stub = body.method === "pm_getPaymasterStubData";
      const gasDefault = stub ? "0" : undefined;
      const payload: Record<string, unknown> = {
        paymaster: options.paymaster,
        sender: getAddress(op.sender),
        nonce: quantity(op.nonce),
        callData: op.callData,
        callGasLimit: quantity(op.callGasLimit, gasDefault),
        verificationGasLimit: quantity(op.verificationGasLimit, gasDefault),
        preVerificationGas: quantity(op.preVerificationGas, gasDefault),
        maxFeePerGas: quantity(op.maxFeePerGas),
        maxPriorityFeePerGas: quantity(op.maxPriorityFeePerGas),
        paymasterVerificationGasLimit: quantity(op.paymasterVerificationGasLimit, "140000"),
        paymasterPostOpGasLimit: quantity(op.paymasterPostOpGasLimit, "110000"),
      };
      // Account factories are not eligible in the existing program. Pass them to the existing
      // validator instead of silently discarding fields that change the operation's signature.
      if (op.factory !== undefined) payload.factory = op.factory;
      if (op.factoryData !== undefined && op.factoryData !== "0x")
        payload.factoryData = op.factoryData;
      if (op.initCode !== undefined && op.initCode !== "0x")
        throw new Error("Account factory is not eligible");
      // Only already delegated supported accounts are enabled by this adapter. A wallet upgrade
      // must be completed separately; never ignore or sign an unvalidated 7702 authorization.
      if (op.eip7702Auth !== undefined || op.authorization !== undefined)
        throw new Error("Complete the wallet account upgrade before requesting sponsorship");
      const response = await app.request(
        new Request(new URL("/api/paymaster/sign", c.req.url), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        })
      );
      const signed: unknown = await response.json();
      if (
        !response.ok ||
        !record(signed) ||
        typeof signed.paymaster !== "string" ||
        !bytes(signed.paymasterData)
      ) {
        return fail(
          -32000,
          record(signed) && typeof signed.error === "string"
            ? publicSponsorshipError(new Error(signed.error))
            : "Sponsorship declined"
        );
      }
      if (
        signed.paymaster.toLowerCase() !== options.paymaster.toLowerCase() ||
        signed.paymasterData.length !== 144
      )
        throw new Error("Invalid sponsor response");
      const result: Record<string, unknown> = {
        paymaster: signed.paymaster,
        paymasterData: signed.paymasterData,
        paymasterVerificationGasLimit: toHex(BigInt(String(signed.paymasterVerificationGasLimit))),
        paymasterPostOpGasLimit: toHex(BigInt(String(signed.paymasterPostOpGasLimit))),
      };
      if (stub) {
        result.sponsor = { name: LUMSIAN_SPONSOR.name };
        result.isFinal = false;
      }
      return c.json({ jsonrpc: "2.0", id, result });
    } catch (error) {
      return fail(-32602, publicSponsorshipError(error));
    }
  });
}
