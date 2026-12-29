import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { loadSeed } from "./seed";

// Both Vitest configs run from the repository root; the root one uses a DOM environment.
const BUNDLED = resolve(".gemini/flash-arbitrage/seed.json");
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "flash-seed-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function scan(name: string, expanded: boolean, complete = true) {
  const directory = join(root, name);
  mkdirSync(directory);
  const write = (file: string, value: unknown) =>
    writeFileSync(join(directory, file), JSON.stringify(value));
  write("summary.json", { context: { expanded }, rpcCoverageComplete: complete });
  write("context.json", { chainId: 8453 });
  write("quotes.json", { rows: [{ tokens: ["0x1", "0x2", "0x1"], tag: { asset: "WETH" } }] });
  return directory;
}

describe("monitor seed", () => {
  it("uses the bundled Base routes in a clean checkout", () => {
    const loaded = loadSeed(join(root, "missing"), BUNDLED);
    expect(loaded.path).toBe(BUNDLED);
    expect(loaded.seed.chainId).toBe(8453);
    expect(loaded.routes.length).toBeGreaterThan(0);
    for (const { asset, tokens } of loaded.routes) {
      const start = asset === "USDC" ? loaded.seed.venues.usdc : loaded.seed.venues.weth;
      expect(tokens[0]?.toLowerCase()).toBe(start.toLowerCase());
      expect(tokens.at(-1)?.toLowerCase()).toBe(start.toLowerCase());
    }
  });
  it("prefers the newest complete expanded scan", () => {
    scan("flash-profit-2026-01-01", true);
    const newest = scan("flash-profit-2026-01-02", true);
    scan("flash-profit-2026-01-03", true, false);
    scan("flash-profit-2026-01-04", false);
    const loaded = loadSeed(root, BUNDLED);
    expect(loaded.path).toBe(newest);
    expect(loaded.routes).toEqual([{ asset: "WETH", tokens: ["0x1", "0x2", "0x1"] }]);
  });
  it("reports an explicit scan that cannot be read", () => {
    expect(() => loadSeed(root, BUNDLED, join(root, "absent"))).toThrow();
  });
});
