import { type Address, parseEther } from "viem";
import { describe, expect, it, vi } from "vitest";

import { bufferedGasFee, MEASURED_GAS_UNITS } from "./gas-cost";
import { searchTriangularCycles, triangularSearchSizes } from "./triangular-search";

import type { BotQuoteVenues } from "./bot-market-snapshot";

const W = "0x4200000000000000000000000000000000000006" as Address;
const U = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" as Address;
const candidates = [1, 2, 3, 4].map((n) => ({
  address: `0x${String(n).padStart(40, "0")}` as Address,
  symbol: String.fromCharCode(64 + n),
  decimals: n === 4 ? 8 : 18,
}));
const venues: BotQuoteVenues = {
  weth: W,
  usdc: U,
  candidates,
  uniswapV3Quoter: W,
  uniswapV3Router: W,
  aerodromeRouter: W,
  aerodromeFactory: W,
};
const E = 10n ** 18n,
  fees = [100, 500, 3000, 10000];
const dec = (a: string) =>
  a.toLowerCase() === U.toLowerCase()
    ? 6
    : (candidates.find((c) => c.address.toLowerCase() === a.toLowerCase())?.decimals ?? 18);
function edge(from: string, to: string, input: bigint, fee: number) {
  let x = input * 10n ** BigInt(18 - dec(from));
  const asEth = from.toLowerCase() === U.toLowerCase() ? x / 2000n : x;
  if (from.toLowerCase() === U.toLowerCase()) x /= 2000n;
  if (to.toLowerCase() === U.toLowerCase()) x *= 2000n;
  const d = candidates[3]!.address;
  if (from === d && to === U) x = (x * 102n) / 100n;
  if (from === U && to === d) x = (x * 100n) / 102n;
  if (from === d || to === d) {
    // A shallow cheap pool competes with a deeper higher-fee tier; outputs stay monotone.
    const impact = fee === 100 ? 15n : 3n;
    x = (x * E) / (E + (asEth * impact) / 100n);
  }
  return (x * BigInt(1000000 - fee)) / 1000000n / 10n ** BigInt(18 - dec(to));
}
function decodePath(path: string) {
  const tokens: string[] = [path.slice(0, 42)];
  const tiers: number[] = [];
  for (let i = 42; i < path.length; i += 46) {
    tiers.push(parseInt(path.slice(i, i + 6), 16));
    tokens.push(`0x${path.slice(i + 6, i + 46)}`);
  }
  return { tokens, fees: tiers };
}
function modelClient(degradeFull = false) {
  return {
    multicall: vi.fn(
      async ({ contracts }: { contracts: Array<{ functionName: string; args: unknown[] }> }) =>
        contracts.map((call) => {
          let out: bigint;
          if (call.functionName === "quoteExactInputSingle") {
            const a = call.args[0] as {
              tokenIn: string;
              tokenOut: string;
              amountIn: bigint;
              fee: number;
            };
            out = edge(a.tokenIn, a.tokenOut, a.amountIn, a.fee);
          } else {
            const p = decodePath(call.args[0] as string);
            out = call.args[1] as bigint;
            p.fees.forEach((f, i) => {
              out = edge(p.tokens[i]!, p.tokens[i + 1]!, out, f);
            });
            if (degradeFull) out = (out * 95n) / 100n;
          }
          return { status: "success" as const, result: [out, [], [], 0n] };
        })
    ),
  };
}
describe("triangular opportunity search", () => {
  it("finds a reverse-direction win on the fourth candidate and a smaller size", async () => {
    const client = modelClient();
    const r = await searchTriangularCycles(client as never, venues, 2, 6000000n);
    expect(r.candidates).toBe(4);
    expect(r.routesScreened).toBe(32);
    expect(r.fullPathsVerified).toBe(32);
    expect(r.quote?.midAsset.symbol).toBe("D");
    expect(r.quote?.diagnostics.direction).toBe("WETH_MID_USDC_WETH");
    expect(r.quote!.tradeWeth).toBeLessThan(2);
    expect(r.rows[0]!.netAfterL2Wei).toBeGreaterThan(0n);
    expect(r.quoteCalls).toBeLessThan(4 * 2 * 4 * 64); // shared first-hop reads are deduplicated
  });
  it("matches an independent exhaustive fee-path search on monotone pool curves", async () => {
    const result = await searchTriangularCycles(modelClient() as never, venues, 2, 6000000n);
    let best: bigint | undefined;
    const gas = bufferedGasFee(MEASURED_GAS_UNITS.triangular * 6000000n);
    for (const amount of triangularSearchSizes(parseEther("2")))
      for (const c of candidates)
        for (const tokens of [
          [W, U, c.address, W],
          [W, c.address, U, W],
        ])
          for (const a of fees)
            for (const b of fees)
              for (const cfee of fees) {
                const out = edge(
                  tokens[2]!,
                  tokens[3]!,
                  edge(tokens[1]!, tokens[2]!, edge(tokens[0]!, tokens[1]!, amount, a), b),
                  cfee
                );
                const net = out - amount - gas;
                if (best === undefined || net > best) best = net;
              }
    expect(result.rows[0]!.netAfterL2Wei).toBe(best);
  });
  it("uses full-path output rather than optimistic single-hop output to label wins", async () => {
    const r = await searchTriangularCycles(modelClient(true) as never, venues, 2, 6000000n);
    expect(r.rows.every((row) => row.netAfterL2Wei < 0n)).toBe(true);
    expect(r.quote!.intermediateAmounts[3]).toBe(r.quote!.triangularTerminalWei);
  });
  it("keeps every input within the available budget and correctly handles an empty wallet", async () => {
    const client = modelClient();
    const available = parseEther("0.012");
    const r = await searchTriangularCycles(client as never, venues, 2, 6000000n, available);
    expect(r.sizesWei.every((x) => x <= available && x > 0n)).toBe(true);
    expect(r.rows.every((x) => x.principal <= available)).toBe(true);
    const empty = await searchTriangularCycles(modelClient() as never, venues, 2, 6000000n, 0n);
    expect(empty.quote).toBeNull();
    expect(empty.quoteCalls).toBe(0);
  });
  it("fails closed on RPC transport failure", async () => {
    await expect(
      searchTriangularCycles(
        { multicall: vi.fn().mockRejectedValue(new Error("offline")) } as never,
        venues,
        1,
        6000000n
      )
    ).rejects.toThrow("offline");
  });
  it("bounds batches and retries transient RPC failures without treating them as EVM reverts", async () => {
    const client = modelClient();
    const normal = client.multicall.getMockImplementation()!;
    client.multicall.mockImplementationOnce(
      async ({ contracts }) =>
        contracts.map(() => ({
          status: "failure",
          error: { name: "ResourceNotFoundRpcError", shortMessage: "Requested resource not found" },
        })) as never
    );
    const r = await searchTriangularCycles(client as never, venues, 2, 6000000n);
    expect(r.rpcRetries).toBeGreaterThan(0);
    expect(r.rpcUnavailable).toBe(0);
    expect(r.fullPathsVerified).toBe(32);
    expect(client.multicall.mock.calls.every(([a]) => a.contracts.length <= 12)).toBe(true);
    expect(normal).toBeDefined();
  });
  const gasCapError = {
    name: "TransactionRejectedRpcError",
    shortMessage: "Transaction creation failed.",
    details: "out of gas: gas required exceeds: 50000000",
    code: -32003,
  };

  it("re-quotes batches refused by an RPC gas cap one call at a time", async () => {
    const client = modelClient();
    const normal = client.multicall.getMockImplementation()!;
    client.multicall.mockImplementation((async (args: { contracts: unknown[] }) =>
      args.contracts.length > 1
        ? args.contracts.map(() => ({ status: "failure", error: gasCapError }))
        : normal(args as never)) as never);
    const r = await searchTriangularCycles(client as never, venues, 2, 6000000n);
    expect(r.fullPathsVerified).toBe(32);
    expect(r.rpcUnavailable).toBe(0);
    expect(r.rpcRetries).toBeGreaterThan(0);
  });

  it("reports quotes still refused for gas as incomplete coverage, not missing pools", async () => {
    const client = modelClient();
    client.multicall.mockImplementation((async (args: { contracts: unknown[] }) =>
      args.contracts.map(() => ({ status: "failure", error: gasCapError }))) as never);
    const r = await searchTriangularCycles(client as never, venues, 2, 6000000n);
    expect(r.fullPathsVerified).toBe(0);
    expect(r.rpcUnavailable).toBeGreaterThan(0);
  });
});
