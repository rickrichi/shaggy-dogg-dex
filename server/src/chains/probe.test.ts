import { describe, expect, it, vi } from "vitest";

import {
  createProbeService,
  handleChainProbe,
  isPublicIpv4,
  parseRpcResult,
  validateProbe,
} from "./probe.js";
import registry from "./registry.json" with { type: "json" };

const first = registry.find((chain) => chain.urls.length > 0)!;
const input = { chainId: first.chainId, url: first.urls[0]! };
const rpcResponse = (id = input.chainId) => [
  { jsonrpc: "2.0", id: 2, result: "0x100" },
  { jsonrpc: "2.0", id: 1, result: `0x${id.toString(16)}` },
  {
    jsonrpc: "2.0",
    id: 3,
    result: { number: "0x100", timestamp: `0x${Math.floor(Date.now() / 1000).toString(16)}` },
  },
];

describe("curated RPC validation", () => {
  it("accepts an exact HTTPS URL for its own chain", () => {
    expect(validateProbe(input)).toEqual(input);
  });
  it.each([
    { ...input, url: "https://attacker.example.com/" },
    { ...input, url: "http://127.0.0.1/" },
    { ...input, url: "https://169.254.169.254/latest/meta-data/" },
    { ...input, chainId: -1 },
    { ...input, chainId: "1" },
    { ...input, method: "eth_sendRawTransaction" },
    { ...input, url: `${input.url}?redirect=localhost` },
  ])("rejects arbitrary URLs, chain IDs and user methods", (value) => {
    expect(validateProbe(value)).toBeNull();
  });
  it.each([
    "127.0.0.1",
    "10.0.0.1",
    "172.16.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "198.18.0.1",
    "203.0.113.1",
    "224.0.0.1",
    "0.0.0.0",
    "::1",
    "::ffff:8.8.8.8",
  ])("rejects non-public transport address %s", (address) => {
    expect(isPublicIpv4(address)).toBe(false);
  });
  it("allows public IPv4 addresses", () => {
    expect(isPublicIpv4("8.8.8.8")).toBe(true);
    expect(isPublicIpv4("1.1.1.1")).toBe(true);
  });
});

describe("RPC responses", () => {
  it("matches response IDs regardless of ordering and preserves integer precision", () => {
    expect(parseRpcResult(rpcResponse(), input.chainId)).toBe("256");
  });
  it("rejects a reachable endpoint on the wrong chain", () => {
    expect(() => parseRpcResult(rpcResponse(input.chainId + 1), input.chainId)).toThrow(
      "chain_id_mismatch"
    );
  });
  it("rejects frozen and implausibly future block timestamps", () => {
    const result = rpcResponse();
    expect(() => parseRpcResult(result, input.chainId, Date.now() + 86_401_000)).toThrow(
      "stale_block"
    );
    expect(() => parseRpcResult(result, input.chainId, Date.now() - 600_000)).toThrow(
      "stale_block"
    );
  });
  it.each([
    null,
    [],
    [{ id: 1, result: "0x1" }],
    [
      { jsonrpc: "2.0", id: 1, result: "0x1" },
      { jsonrpc: "2.0", id: 2, error: { code: -1 } },
    ],
    [
      { jsonrpc: "2.0", id: 1, result: "garbage" },
      { jsonrpc: "2.0", id: 2, result: "0x1" },
    ],
  ])("rejects incomplete/error/malformed responses", (response) => {
    expect(() => parseRpcResult(response, input.chainId)).toThrow("invalid_response");
  });
});

describe("bounded cached probe service", () => {
  it("coalesces concurrent requests and caches results for 45 seconds", async () => {
    let now = 100_000;
    const transport = vi.fn(async () => rpcResponse());
    const service = createProbeService(transport, () => now);
    const [a, b] = await Promise.all([service(input, "a"), service(input, "b")]);
    expect(a).toEqual(b);
    expect(transport).toHaveBeenCalledTimes(1);
    now += 44_000;
    await service(input, "a");
    expect(transport).toHaveBeenCalledTimes(1);
    now += 2000;
    await service(input, "a");
    expect(transport).toHaveBeenCalledTimes(2);
  });
  it("rate limits cached requests too", async () => {
    const service = createProbeService(async () => rpcResponse());
    for (let i = 0; i < 20; i++) expect((await service(input, "a")).status).toBe(200);
    expect((await service(input, "a")).status).toBe(429);
    expect((await service(input, "b")).status).toBe(200);
  });
  it("does not contact URLs outside the registry even when called directly", async () => {
    const transport = vi.fn();
    expect(
      (await createProbeService(transport)({ ...input, url: "https://example.com/" }, "a")).status
    ).toBe(400);
    expect(transport).not.toHaveBeenCalled();
  });
  it("reports mismatch without exposing exception details", async () => {
    const service = createProbeService(async () => rpcResponse(input.chainId + 1));
    const result = await service(input, "a");
    expect(result.body).toMatchObject({ ok: false, error: "chain_id_mismatch", height: null });
  });
  it("redacts transport errors", async () => {
    const service = createProbeService(async () => {
      throw new Error("sensitive details");
    });
    const result = await service(input, "a");
    expect(result.body).toMatchObject({ ok: false, error: "unavailable" });
  });
});

describe("HTTP request boundary", () => {
  const make = (body: string, headers = { "content-type": "application/json" }) =>
    new Request("https://dex.lumsian.com/api/chains/probe", { method: "POST", headers, body });
  it("rejects unsupported methods and content types", async () => {
    expect(
      (await handleChainProbe(new Request("https://dex.lumsian.com/api/chains/probe"))).status
    ).toBe(405);
    expect((await handleChainProbe(make("{}", { "content-type": "text/plain" }))).status).toBe(415);
  });
  it("bounds streamed bodies even without content-length", async () => {
    expect((await handleChainProbe(make("x".repeat(4097)))).status).toBe(413);
  });
  it("rejects malformed JSON and unlisted URLs before probing", async () => {
    expect((await handleChainProbe(make("{"))).status).toBe(400);
    const response = await handleChainProbe(
      make(JSON.stringify({ ...input, url: "https://example.com/" }))
    );
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
