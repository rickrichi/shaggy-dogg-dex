import { afterEach, describe, expect, it, vi } from "vitest";

import { agentAssistant, ASSISTANT_TIMEOUT_MS } from "./agents-api";

const encoder = new TextEncoder();
/** A streamed NDJSON response delivered in the given chunks (split anywhere, even mid-line). */
const ndjson = (...chunks: string[]) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
    { status: 200, headers: { "content-type": "application/x-ndjson" } }
  );
const stub = (response: Response) => {
  const fetch = vi.fn(async () => response);
  vi.stubGlobal("fetch", fetch);
  return fetch;
};
afterEach(() => vi.unstubAllGlobals());

describe("agentAssistant", () => {
  it("asks for a streamed reply with the credential and a timeout past the relay's", async () => {
    const fetch = stub(ndjson('{"type":"result","data":{"message":"Hi."}}\n'));
    await expect(agentAssistant({ messages: [] }, "lag_x")).resolves.toEqual({ message: "Hi." });
    const init = (fetch.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((fetch.mock.calls[0] as unknown as [string])[0]).toBe("/api/agents/assistant");
    expect(init.headers).toMatchObject({
      Accept: "application/x-ndjson, application/json",
      Authorization: "Bearer lag_x",
    });
    expect(ASSISTANT_TIMEOUT_MS).toBeGreaterThan(175_000);
  });

  it("skips keep-alive lines and joins a result split across chunks", async () => {
    stub(
      ndjson(
        '{"type":"started"}\n{"type":"pi',
        'ng"}\n{"type":"ping"}\n{"type":"result","data":{"message":"Long ',
        'answer."}}\n'
      )
    );
    await expect(agentAssistant({}, "t")).resolves.toEqual({ message: "Long answer." });
  });

  it("raises the error line's message", async () => {
    stub(
      ndjson(
        '{"type":"started"}\n{"type":"error","status":422,"message":"Assistant tool limit reached; narrow the request"}\n'
      )
    );
    await expect(agentAssistant({}, "t")).rejects.toThrow(
      "Assistant tool limit reached; narrow the request"
    );
  });

  it("explains a stream that closes without a result", async () => {
    stub(ndjson('{"type":"started"}\n{"type":"ping"}\n'));
    await expect(agentAssistant({}, "t")).rejects.toThrow(/took too long/);
  });

  it("accepts a plain JSON reply and reports a JSON error status", async () => {
    stub(Response.json({ message: "Plain." }));
    await expect(agentAssistant({}, "t")).resolves.toEqual({ message: "Plain." });
    stub(Response.json({ error: "Invalid tool arguments or review request" }, { status: 400 }));
    await expect(agentAssistant({}, "t")).rejects.toThrow("Invalid tool arguments");
    stub(new Response("<html>Gateway Timeout</html>", { status: 504 }));
    await expect(agentAssistant({}, "t")).rejects.toThrow("Request failed (504)");
  });
});
