import { describe, expect, it } from "vitest";

import { agentPath } from "./agents-relay";

describe("agent relay path mapping", () => {
  it("maps rewritten paths, including multi-segment ones", () => {
    expect(agentPath("https://dex.lumsian.com/api/agents-relay?__path=capabilities")).toBe(
      "/api/agents/capabilities"
    );
    expect(agentPath("https://dex.lumsian.com/api/agents-relay?__path=tools/get_token")).toBe(
      "/api/agents/tools/get_token"
    );
    expect(agentPath("https://dex.lumsian.com/api/agents-relay?__path=metadata")).toBe(
      "/.well-known/oauth-protected-resource/api/agents/mcp"
    );
  });
  it("falls back to the original path when no __path is given", () => {
    expect(agentPath("https://dex.lumsian.com/api/agents/plans/abc/challenge")).toBe(
      "/api/agents/plans/abc/challenge"
    );
    expect(agentPath("https://dex.lumsian.com/.well-known/oauth-protected-resource")).toBe(
      "/.well-known/oauth-protected-resource/api/agents/mcp"
    );
  });
  it("refuses traversal, encoded characters and non-agent paths", () => {
    expect(agentPath("https://dex.lumsian.com/api/agents-relay?__path=../admin")).toBeNull();
    expect(agentPath("https://dex.lumsian.com/api/agents-relay?__path=tools/%2e%2e")).toBeNull();
    expect(agentPath("https://dex.lumsian.com/api/agents-relay?__path=")).toBeNull();
    expect(agentPath("https://dex.lumsian.com/api/quote")).toBeNull();
  });
});
