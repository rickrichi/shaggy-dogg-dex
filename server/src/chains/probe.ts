import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { isIP } from "node:net";

import registry from "./registry.json" with { type: "json" };

const MAX_BODY = 4096;
const MAX_RESPONSE = 524_288;
const TIMEOUT = 4000;
const CACHE_MS = 45_000;
const MAX_INFLIGHT = 12;
const MAX_BUCKETS = 5000;
const allowlist = new Map(registry.map((chain) => [chain.chainId, new Set(chain.urls)]));

export interface ProbeInput {
  chainId: number;
  url: string;
}
export interface ProbeResult {
  url: string;
  ok: boolean;
  height: string | null;
  latencyMs: number | null;
  checkedAt: string;
  error: string | null;
}
export interface ProbeReply {
  status: number;
  body: ProbeResult | { error: string };
}

export function validateProbe(value: unknown): ProbeInput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  if (
    Object.keys(input).some((key) => !["chainId", "url"].includes(key)) ||
    typeof input.chainId !== "number" ||
    !Number.isSafeInteger(input.chainId) ||
    typeof input.url !== "string" ||
    input.url.length > 2048 ||
    !allowlist.get(input.chainId)?.has(input.url)
  )
    return null;
  try {
    const url = new URL(input.url);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.hash ||
      (url.port && url.port !== "443")
    )
      return null;
  } catch {
    return null;
  }
  return { chainId: input.chainId, url: input.url };
}

// Deliberately use public IPv4 only. Reject IPv6 (including mapped/transition forms),
// loopback, private, link-local, CGNAT, multicast, documentation and reserved ranges.
export function isPublicIpv4(address: string): boolean {
  if (isIP(address) !== 4) return false;
  const [a = 0, b = 0, c = 0] = address.split(".").map(Number);
  if (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99) || b === 2)) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  )
    return false;
  return true;
}

export async function pinnedRpc(urlValue: string): Promise<unknown> {
  const url = new URL(urlValue);
  const signal = AbortSignal.timeout(TIMEOUT);
  // Bound DNS too; the HTTPS lookup below never resolves the hostname a second time.
  const addresses = await new Promise<Awaited<ReturnType<typeof lookup>>>((resolve, reject) => {
    const abort = () => reject(new Error("timeout"));
    signal.addEventListener("abort", abort, { once: true });
    void lookup(url.hostname, { family: 4 })
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
  if (!isPublicIpv4(addresses.address)) throw new Error("blocked_address");
  // Single calls also work with providers that intentionally disable JSON-RPC batches.
  const call = (id: number, method: string, params: unknown[]): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const body = JSON.stringify({ jsonrpc: "2.0", id, method, params });
      const upstream = request(
        url,
        {
          method: "POST",
          signal,
          agent: false,
          family: 4,
          // Pin transport address while retaining the original Host header and TLS SNI.
          lookup: (_hostname, _options, callback) => callback(null, addresses.address, 4),
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            "content-length": Buffer.byteLength(body),
            "user-agent": "ShaggyMutt-ChainProbe/1.0",
          },
        },
        (response) => {
          if (
            response.statusCode !== 200 ||
            response.headers["content-encoding"] ||
            Number(response.headers["content-length"] ?? 0) > MAX_RESPONSE
          ) {
            response.destroy();
            reject(new Error("unavailable"));
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          response.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_RESPONSE) {
              response.destroy();
              reject(new Error("response_too_large"));
            } else chunks.push(chunk);
          });
          response.on("error", reject);
          response.on("end", () => {
            try {
              resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
            } catch {
              reject(new Error("invalid_response"));
            }
          });
        }
      );
      upstream.on("error", (error) =>
        reject(new Error(signal.aborted ? "timeout" : "unavailable", { cause: error }))
      );
      upstream.end(body);
    });
  const [chain, height] = await Promise.all([
    call(1, "eth_chainId", []),
    call(2, "eth_blockNumber", []),
  ]);
  const heightResult = height as { result?: unknown } | null;
  if (typeof heightResult?.result !== "string" || !/^0x[\da-f]{1,64}$/i.test(heightResult.result))
    throw new Error("invalid_response");
  const block = await call(3, "eth_getBlockByNumber", [heightResult.result, false]);
  return [chain, height, block];
}

export function parseRpcResult(value: unknown, chainId: number, now = Date.now()): string {
  if (!Array.isArray(value) || value.length !== 3) throw new Error("invalid_response");
  const chain = value.find(
    (entry: unknown) =>
      typeof entry === "object" && entry !== null && (entry as Record<string, unknown>).id === 1
  ) as Record<string, unknown> | undefined;
  const height = value.find(
    (entry: unknown) =>
      typeof entry === "object" && entry !== null && (entry as Record<string, unknown>).id === 2
  ) as Record<string, unknown> | undefined;
  if (
    chain?.jsonrpc !== "2.0" ||
    height?.jsonrpc !== "2.0" ||
    chain.error ||
    height.error ||
    typeof chain.result !== "string" ||
    typeof height.result !== "string" ||
    !/^0x[\da-f]{1,64}$/i.test(chain.result) ||
    !/^0x[\da-f]{1,64}$/i.test(height.result)
  )
    throw new Error("invalid_response");
  if (BigInt(chain.result) !== BigInt(chainId)) throw new Error("chain_id_mismatch");
  const block = value.find(
    (entry: unknown) =>
      typeof entry === "object" && entry !== null && (entry as Record<string, unknown>).id === 3
  ) as Record<string, unknown> | undefined;
  const result = block?.result as Record<string, unknown> | null;
  if (
    block?.jsonrpc !== "2.0" ||
    block.error ||
    !result ||
    typeof result.timestamp !== "string" ||
    !/^0x[\da-f]{1,16}$/i.test(result.timestamp) ||
    typeof result.number !== "string" ||
    !/^0x[\da-f]{1,64}$/i.test(result.number) ||
    BigInt(result.number) !== BigInt(height.result)
  )
    throw new Error("invalid_response");
  const timestamp = Number(BigInt(result.timestamp)) * 1000;
  if (timestamp < now - 86_400_000 || timestamp > now + 300_000 || BigInt(height.result) === 0n)
    throw new Error("stale_block");
  return BigInt(height.result).toString();
}

export function createProbeService(
  transport: (url: string) => Promise<unknown> = pinnedRpc,
  clock: () => number = Date.now
) {
  const buckets = new Map<string, { count: number; until: number }>();
  const cache = new Map<string, { until: number; result: ProbeResult }>();
  const pending = new Map<string, Promise<ProbeResult>>();
  let windowStart = 0,
    globalCount = 0;
  return async (input: ProbeInput, client: string): Promise<ProbeReply> => {
    const now = clock();
    for (const [key, bucket] of buckets) if (bucket.until <= now) buckets.delete(key);
    for (const [key, item] of cache) if (item.until <= now) cache.delete(key);
    let bucket = buckets.get(client);
    if (!bucket) {
      if (buckets.size >= MAX_BUCKETS) return { status: 429, body: { error: "rate_limited" } };
      bucket = { count: 0, until: now + 60_000 };
      buckets.set(client, bucket);
    }
    if (now - windowStart >= 60_000) {
      windowStart = now;
      globalCount = 0;
    }
    if (++bucket.count > 20 || ++globalCount > 200)
      return { status: 429, body: { error: "rate_limited" } };
    // Defense in depth: callers cannot bypass validation by importing this service.
    const verified = validateProbe(input);
    if (!verified)
      return {
        status: 400,
        body: { error: "RPC is not in the curated HTTPS registry for this chain" },
      };
    const key = `${verified.chainId}:${verified.url}`;
    const cached = cache.get(key);
    if (cached) return { status: 200, body: cached.result };
    const existing = pending.get(key);
    if (existing) return { status: 200, body: await existing };
    if (pending.size >= MAX_INFLIGHT) return { status: 503, body: { error: "probe_busy" } };
    const probe = (async (): Promise<ProbeResult> => {
      try {
        const height = parseRpcResult(await transport(verified.url), verified.chainId);
        return {
          url: verified.url,
          ok: true,
          height,
          latencyMs: Math.max(0, clock() - now),
          checkedAt: new Date(clock()).toISOString(),
          error: null,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : "unavailable";
        const publicErrors = [
          "chain_id_mismatch",
          "invalid_response",
          "blocked_address",
          "timeout",
          "response_too_large",
          "stale_block",
        ];
        return {
          url: verified.url,
          ok: false,
          height: null,
          latencyMs: null,
          checkedAt: new Date(clock()).toISOString(),
          error: publicErrors.includes(message) ? message : "unavailable",
        };
      }
    })();
    pending.set(key, probe);
    try {
      const result = await probe;
      if (cache.size >= MAX_BUCKETS) cache.delete(cache.keys().next().value!);
      cache.set(key, { until: clock() + CACHE_MS, result });
      return { status: 200, body: result };
    } finally {
      pending.delete(key);
    }
  };
}

const probe = createProbeService();

export async function handleChainProbe(req: Request, client = "unknown"): Promise<Response> {
  const json = (body: unknown, status: number) =>
    Response.json(body, {
      status,
      headers: {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        ...(status === 429 ? { "Retry-After": "60" } : {}),
      },
    });
  if (req.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  if (!req.headers.get("content-type")?.toLowerCase().startsWith("application/json"))
    return json({ error: "JSON required" }, 415);
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY)
    return json({ error: "Request too large" }, 413);
  // No credentials or ambient cookies are forwarded to RPC providers.
  const reader = req.body?.getReader();
  if (!reader) return json({ error: "JSON required" }, 400);
  let raw = "";
  let size = 0;
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) {
        await reader.cancel();
        return json({ error: "Request too large" }, 413);
      }
      raw += decoder.decode(value, { stream: true });
    }
    raw += decoder.decode();
    const input = validateProbe(JSON.parse(raw));
    if (!input)
      return json({ error: "RPC is not in the curated HTTPS registry for this chain" }, 400);
    const result = await probe(input, client.slice(0, 128));
    return json(result.body, result.status);
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  } finally {
    reader.releaseLock();
  }
}
