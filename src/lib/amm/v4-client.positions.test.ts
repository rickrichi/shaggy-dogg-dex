import { describe, expect, it } from "vitest";

import { V4 } from "./uniswap-v4";
import {
  findPositionIds,
  findPositionIdsViaExplorer,
  MAX_LOG_RANGE,
  POSITION_MANAGER_START,
} from "./v4-client";

const OWNER = "0x9dC0a2E92cC1f08050D2c5F560A45229CcF47C98" as const;
const PM = V4[8453].positionManager;
const V3_NFT = "0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("findPositionIdsViaExplorer", () => {
  it("keeps only v4 PositionManager NFTs and follows pagination", async () => {
    const urls: string[] = [];
    const pages = [
      json({
        items: [
          { id: "6484271", token: { address_hash: V3_NFT } },
          { id: "123", token: { address_hash: PM } },
        ],
        next_page_params: { items_count: 50, token_contract_address_hash: PM, token_id: "123" },
      }),
      json({
        items: [{ id: "456", token: { address: PM.toLowerCase() } }],
        next_page_params: null,
      }),
    ];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      return pages.shift()!;
    }) as unknown as typeof fetch;
    await expect(findPositionIdsViaExplorer(8453, OWNER, fetchImpl)).resolves.toEqual([123n, 456n]);
    expect(urls[0]).toBe(`https://base.blockscout.com/api/v2/addresses/${OWNER}/nft?type=ERC-721`);
    expect(urls[1]).toContain("&items_count=50&");
  });

  it("returns an empty list when the wallet holds no v4 positions", async () => {
    const fetchImpl = (async () =>
      json({
        items: [{ id: "6484271", token: { address_hash: V3_NFT } }],
      })) as unknown as typeof fetch;
    await expect(findPositionIdsViaExplorer(8453, OWNER, fetchImpl)).resolves.toEqual([]);
  });

  it("returns null on an error status, a challenge page or a network failure", async () => {
    const status = (async () => json({}, 503)) as unknown as typeof fetch;
    const challenge = (async () =>
      new Response("<!DOCTYPE html><title>Just a moment...</title>")) as unknown as typeof fetch;
    const offline = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    await expect(findPositionIdsViaExplorer(8453, OWNER, status)).resolves.toBeNull();
    await expect(findPositionIdsViaExplorer(8453, OWNER, challenge)).resolves.toBeNull();
    await expect(findPositionIdsViaExplorer(8453, OWNER, offline)).resolves.toBeNull();
  });
});

describe("findPositionIds (bounded log scan)", () => {
  it("never asks for more than MAX_LOG_RANGE blocks and stops at maxRequests", async () => {
    const head = POSITION_MANAGER_START[8453] + 39_000_000n;
    const spans: bigint[] = [];
    const client = {
      getBlockNumber: async () => head,
      getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
        spans.push(toBlock - fromBlock + 1n);
        return [];
      },
    } as unknown as Parameters<typeof findPositionIds>[0];
    const r = await findPositionIds(client, 8453, OWNER, { maxRequests: 5 });
    expect(spans).toHaveLength(5);
    expect(spans.every((s) => s <= MAX_LOG_RANGE)).toBe(true);
    expect(r.complete).toBe(false);
    expect(r.scannedFrom).toBe(head - 5n * MAX_LOG_RANGE + 1n);
  });

  it("stops at the deadline", async () => {
    const client = {
      getBlockNumber: async () => POSITION_MANAGER_START[8453] + 39_000_000n,
      getLogs: async () => {
        await new Promise((r) => setTimeout(r, 30));
        return [];
      },
    } as unknown as Parameters<typeof findPositionIds>[0];
    const t = Date.now();
    const r = await findPositionIds(client, 8453, OWNER, { maxRequests: 1000, deadlineMs: 100 });
    expect(Date.now() - t).toBeLessThan(1000);
    expect(r.complete).toBe(false);
  });
});
