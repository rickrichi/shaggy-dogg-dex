import { describe, expect, it } from "vitest";

import { V4 } from "@/lib/amm/uniswap-v4";

import { FEE_RECIPIENT, fetchFeePayments } from "./dex-fees";

const FR = "0x61b5250d80c5338faDFEf386a617597e27c231b0";
const PM = V4[8453].poolManager;
const UR = V4[8453].universalRouter;
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const OTHER = "0x00000000000000000000000000000000000000aa";

const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });

describe("fetchFeePayments", () => {
  it("counts fee payments from other wallets' /swap and /v4 swaps, not the recipient's own", async () => {
    const fetchImpl = (async (url: string) => {
      if (url.includes("token-transfers"))
        return json({
          items: [
            // /swap fee in USDC from someone else's swap: counted
            {
              from: { hash: FR },
              token: { address_hash: USDC, symbol: "USDC", decimals: "6" },
              total: { value: "2500", decimals: "6" },
              transaction_hash: "0x01",
              timestamp: "2026-11-30T15:00:00Z",
            },
            // /v4 fee via the Universal Router from someone else: counted
            {
              from: { hash: PM },
              token: { address_hash: USDC, symbol: "USDC", decimals: "6" },
              total: { value: "4154", decimals: "6" },
              transaction_hash: "0x02",
              timestamp: "2026-11-30T16:00:00Z",
            },
            // the recipient's own v4 swap output: not income
            {
              from: { hash: PM },
              token: { address_hash: USDC, symbol: "USDC", decimals: "6" },
              total: { value: "999999", decimals: "6" },
              transaction_hash: "0x03",
              timestamp: "2026-11-30T17:00:00Z",
            },
            // a transfer from an unrelated address: ignored
            {
              from: { hash: OTHER },
              token: { address_hash: USDC, symbol: "USDC", decimals: "6" },
              total: { value: "5", decimals: "6" },
              transaction_hash: "0x04",
              timestamp: "2026-11-30T18:00:00Z",
            },
            // before the fees existed: dropped, and paging stops
            {
              from: { hash: FR },
              token: { address_hash: USDC, symbol: "USDC", decimals: "6" },
              total: { value: "7", decimals: "6" },
              transaction_hash: "0x05",
              timestamp: "2026-11-29T10:00:00Z",
            },
          ],
          next_page_params: { block_number: 1 },
        });
      return json({
        items: [
          // /swap fee in native ETH: counted
          {
            from: { hash: FR },
            value: "2500000000000",
            transaction_hash: "0x06",
            timestamp: "2026-11-30T19:00:00Z",
            success: true,
          },
          // failed internal call: ignored
          {
            from: { hash: FR },
            value: "1",
            transaction_hash: "0x07",
            timestamp: "2026-11-30T19:00:00Z",
            success: false,
          },
        ],
      });
    }) as unknown as typeof fetch;
    const senders: Record<string, { from: string; to: string }> = {
      "0x01": { from: OTHER, to: FR },
      "0x02": { from: OTHER, to: UR },
      "0x03": { from: FEE_RECIPIENT, to: UR },
      "0x06": { from: OTHER, to: FR },
    };
    const client = {
      getTransaction: async ({ hash }: { hash: string }) => senders[hash]!,
    };
    const payments = await fetchFeePayments(8453, client as never, fetchImpl);
    expect(payments.map((p) => [p.tx, p.source, p.symbol, p.amount])).toEqual([
      ["0x01", "/swap", "USDC", 2500n],
      ["0x02", "/v4", "USDC", 4154n],
      ["0x06", "/swap", "ETH", 2500000000000n],
    ]);
  });

  it("fails loudly when the explorer refuses", async () => {
    const fetchImpl = (async () =>
      new Response("challenge", { status: 403 })) as unknown as typeof fetch;
    await expect(
      fetchFeePayments(8453, { getTransaction: async () => ({}) } as never, fetchImpl)
    ).rejects.toThrow("403");
  });
});
