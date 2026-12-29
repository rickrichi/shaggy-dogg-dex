import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

// public/agent-platform.md is the published copy of docs/AGENT_PLATFORM.md. Vercel uploads
// exclude docs/ and scripts/, so the copy is committed rather than generated at build time.
// Regenerate with `npm run agents:docs`.
describe("published agent guide", () => {
  it("matches docs/AGENT_PLATFORM.md", () => {
    const source = readFileSync(resolve(process.cwd(), "docs/AGENT_PLATFORM.md"), "utf8");
    const published = readFileSync(resolve(process.cwd(), "public/agent-platform.md"), "utf8");
    expect(published).toBe(source);
  });
});
