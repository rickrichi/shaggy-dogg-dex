import { keccak256, recoverTypedDataAddress, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  APP_DATA_HASH,
  APP_DATA_JSON,
  buildLimitOrder,
  CowApiError,
  cowDomain,
  fetchMarketQuote,
  isLimitChain,
  minBuyAmount,
  ORDER_TYPES,
  PARTNER_FEE_BPS,
  PARTNER_FEE_RECIPIENT,
  submitLimitOrder,
} from "./cow";

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as const;
const WETH = "0x4200000000000000000000000000000000000006" as const;
// Throwaway test key (Anvil account #0), never funded on mainnet.
const account = privateKeyToAccount(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
);

afterEach(() => vi.restoreAllMocks());

describe("app data", () => {
  it("carries the partner fee within CoW's 100 bps cap, hashed into the signed order", () => {
    const parsed = JSON.parse(APP_DATA_JSON) as {
      version: string;
      metadata: { partnerFee: { volumeBps: number; recipient: string } };
    };
    expect(parsed.version).toBe("1.16.0");
    expect(parsed.metadata.partnerFee).toEqual({
      volumeBps: PARTNER_FEE_BPS,
      recipient: PARTNER_FEE_RECIPIENT,
    });
    expect(PARTNER_FEE_BPS).toBeGreaterThan(0);
    expect(PARTNER_FEE_BPS).toBeLessThanOrEqual(100);
    expect(APP_DATA_HASH).toBe(keccak256(toBytes(APP_DATA_JSON)));
  });
});

describe("minBuyAmount", () => {
  it("converts across decimals: 1 WETH at 3000 USDC/WETH = 3000 USDC", () => {
    expect(minBuyAmount(10n ** 18n, 18, "3000", 6)).toBe(3_000_000_000n);
  });

  it("rounds up so a fill can never be below the limit price", () => {
    // 1 USDC at 0.0003333333 WETH/USDC = 333333300000000 wei exactly; 1 base unit of USDC rounds up.
    expect(minBuyAmount(1n, 6, "0.0003333333", 18)).toBe(333_333_300n);
    expect(minBuyAmount(1n, 18, "1", 6)).toBe(1n);
  });

  it("returns 0 for zero amount or zero price", () => {
    expect(minBuyAmount(0n, 18, "3000", 6)).toBe(0n);
    expect(minBuyAmount(10n ** 18n, 18, "0", 6)).toBe(0n);
  });
});

describe("buildLimitOrder", () => {
  const base = {
    sellToken: USDC,
    buyToken: WETH,
    owner: account.address,
    sellAmount: 100_000_000n,
    buyAmount: 10n ** 16n,
    validTo: Math.floor(Date.now() / 1000) + 3600,
  };

  it("builds a fill-or-kill sell order to the owner with no signed fee", () => {
    const o = buildLimitOrder(base);
    expect(o).toMatchObject({
      receiver: account.address,
      feeAmount: 0n,
      kind: "sell",
      partiallyFillable: false,
      appData: APP_DATA_HASH,
    });
  });

  it("rejects bad input", () => {
    expect(() => buildLimitOrder({ ...base, sellAmount: 0n })).toThrow();
    expect(() => buildLimitOrder({ ...base, buyAmount: 0n })).toThrow();
    expect(() => buildLimitOrder({ ...base, buyToken: USDC })).toThrow();
    expect(() => buildLimitOrder({ ...base, validTo: 1 })).toThrow();
  });

  it("signs as EIP-712 typed data the owner's address recovers from", async () => {
    const message = buildLimitOrder(base);
    const signature = await account.signTypedData({
      domain: cowDomain(8453),
      types: ORDER_TYPES,
      primaryType: "Order",
      message,
    });
    const recovered = await recoverTypedDataAddress({
      domain: cowDomain(8453),
      types: ORDER_TYPES,
      primaryType: "Order",
      message,
      signature,
    });
    expect(recovered).toBe(account.address);
  });
});

describe("CoW API calls", () => {
  it("only Base and Ethereum are limit chains", () => {
    expect(isLimitChain(8453)).toBe(true);
    expect(isLimitChain(1)).toBe(true);
    expect(isLimitChain(42161)).toBe(false);
    expect(isLimitChain(undefined)).toBe(false);
  });

  it("submits amounts as decimal strings with app data and returns the uid", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify("0xuid"), { status: 201 }));
    const order = buildLimitOrder({
      sellToken: USDC,
      buyToken: WETH,
      owner: account.address,
      sellAmount: 5n,
      buyAmount: 7n,
      validTo: Math.floor(Date.now() / 1000) + 60,
    });
    await expect(submitLimitOrder(8453, order, account.address, "0xsig")).resolves.toBe("0xuid");
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.cow.fi/base/api/v1/orders");
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      sellAmount: "5",
      buyAmount: "7",
      feeAmount: "0",
      signingScheme: "eip712",
      appData: APP_DATA_JSON,
      appDataHash: APP_DATA_HASH,
      from: account.address,
    });
  });

  it("surfaces CoW's error type and description", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          errorType: "InsufficientBalance",
          description: "order owner must have funds",
        }),
        { status: 400 }
      )
    );
    const err = await fetchMarketQuote(1, {
      sellToken: USDC,
      buyToken: WETH,
      owner: account.address,
      sellAmount: 1n,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CowApiError);
    expect((err as CowApiError).errorType).toBe("InsufficientBalance");
  });

  it("market quote adds the fee back to the amount sold", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ quote: { sellAmount: "990", buyAmount: "500", feeAmount: "10" } })
      )
    );
    await expect(
      fetchMarketQuote(8453, {
        sellToken: USDC,
        buyToken: WETH,
        owner: account.address,
        sellAmount: 1000n,
      })
    ).resolves.toEqual({ sellAmount: 1000n, buyAmount: 500n });
  });
});
