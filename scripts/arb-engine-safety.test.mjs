import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createCoalescingRunner,
  readProfitAccountingVersion,
  realizedProfitUnits,
} from "./arb-engine-safety.mjs";

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

test("one execution stays active through receipt completion and coalesces overlapping signals", async () => {
  const receipt = deferred();
  let submissions = 0,
    followUps = 0;
  const run = createCoalescingRunner(
    async () => {
      submissions++;
      await receipt.promise;
    },
    () => followUps++
  );
  const first = run();
  assert.equal(await run(), false);
  assert.equal(await run(), false);
  assert.equal(submissions, 1);
  assert.equal(followUps, 0);
  receipt.resolve();
  assert.equal(await first, true);
  assert.equal(followUps, 1);
  await run();
  assert.equal(submissions, 2);
});

test("a rejected quote/check releases the loop so a later fresh signal can be checked", async () => {
  let count = 0;
  const run = createCoalescingRunner(
    async () => {
      if (++count === 1) throw new Error("quote unavailable");
    },
    () => {}
  );
  await assert.rejects(run(), /quote unavailable/);
  assert.equal(await run(), true);
});

test("legacy payout events subtract prior balances, v2 events already exclude them", () => {
  assert.equal(realizedProfitUnits(205n, 200n, 1), 5n);
  assert.equal(realizedProfitUnits(5n, 200n, 2), 5n);
  assert.equal(realizedProfitUnits(199n, 200n, 1), -1n);
  assert.throws(() => realizedProfitUnits(5n, 0n, 3), /Unsupported/);
  assert.throws(() => realizedProfitUnits(5, 0n, 2), /integers/);
});

test("version negotiation accepts known versions and recognizes only absent legacy selectors", async () => {
  assert.equal(await readProfitAccountingVersion(async () => 2n), 2);
  assert.equal(await readProfitAccountingVersion(async () => 1n), 1);
  assert.equal(
    await readProfitAccountingVersion(async () => {
      throw Object.assign(new Error("missing selector"), { code: "CALL_EXCEPTION", data: "0x" });
    }),
    1
  );
  assert.equal(
    await readProfitAccountingVersion(async () => {
      throw Object.assign(new Error("empty result"), { code: "BAD_DATA", value: "0x" });
    }),
    1
  );
  await assert.rejects(
    readProfitAccountingVersion(async () => 3n),
    /Unsupported/
  );
  await assert.rejects(
    readProfitAccountingVersion(async () => {
      throw Object.assign(new Error("RPC down"), { code: "NETWORK_ERROR" });
    }),
    /RPC down/
  );
  await assert.rejects(
    readProfitAccountingVersion(async () => {
      throw Object.assign(new Error("nonempty revert"), { code: "CALL_EXCEPTION", data: "0x1234" });
    }),
    /nonempty revert/
  );
});
