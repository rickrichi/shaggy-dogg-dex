import { readFileSync } from "node:fs";

import { type Address, encodeAbiParameters, getCreate2Address, type Hex } from "viem";
import { describe, expect, it, vi } from "vitest";

import {
  MORPHO_FLASH_POOL_ARBITRUM,
  MORPHO_FLASH_POOL_BASE,
  MORPHO_FLASH_POOL_ETHEREUM,
} from "@/config/contracts";

import { routerLoanPool } from "./loan-pool";

const AAVE = "0x00000000000000000000000000000000000000Aa" as Address;
const MORPHO = "0x00000000000000000000000000000000000000Bb" as Address;
const ROUTER = "0x67def53adffdbbce8d6f5c9761f91fb2258a5292" as Address;
const pools = { aavePool: AAVE, morphoPool: MORPHO };
const reads = (answer: () => Promise<unknown>) => ({ readContract: vi.fn(answer) }) as never;

describe("where the flash router borrows", () => {
  it("follows the router's own setting", async () => {
    expect(
      await routerLoanPool(
        reads(async () => MORPHO.toLowerCase()),
        ROUTER,
        pools
      )
    ).toEqual({
      address: MORPHO,
      lender: "Morpho",
    });
    expect(
      (
        await routerLoanPool(
          reads(async () => AAVE),
          ROUTER,
          pools
        )
      ).lender
    ).toBe("Aave");
  });

  it("never trusts another pool, an unreadable router or a bad address", async () => {
    for (const client of [
      reads(async () => ROUTER),
      reads(async () => {
        throw new Error("rpc");
      }),
    ])
      expect(await routerLoanPool(client, ROUTER, pools)).toEqual({
        address: AAVE,
        lender: "Aave",
      });
    expect(
      (
        await routerLoanPool(
          reads(async () => MORPHO),
          "0x12",
          pools
        )
      ).lender
    ).toBe("Aave");
    expect(
      (
        await routerLoanPool(
          reads(async () => MORPHO),
          ROUTER,
          { aavePool: AAVE }
        )
      ).lender
    ).toBe("Aave");
  });

  it("knows the address each chain's free pool gets from its recorded code", () => {
    const record = JSON.parse(readFileSync("deployments/morpho-flash-pool.json", "utf8")) as {
      factory: Address;
      salt: Hex;
      creationCode: Hex;
      chains: Record<"base" | "arbitrum" | "ethereum", { morpho: Address; address: Address }>;
    };
    const expected = {
      base: MORPHO_FLASH_POOL_BASE,
      arbitrum: MORPHO_FLASH_POOL_ARBITRUM,
      ethereum: MORPHO_FLASH_POOL_ETHEREUM,
    };
    for (const chain of ["base", "arbitrum", "ethereum"] as const) {
      const { morpho, address } = record.chains[chain];
      const args = encodeAbiParameters([{ type: "address" }], [morpho]).slice(2);
      const bytecode: Hex = `${record.creationCode}${args}`;
      expect(getCreate2Address({ from: record.factory, salt: record.salt, bytecode })).toBe(
        address
      );
      expect(expected[chain]).toBe(address);
    }
  });
});
