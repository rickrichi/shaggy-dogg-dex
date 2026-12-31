import { createConfig, createStorage, http } from "@wagmi/core";
import { base } from "viem/chains";
import { describe, expect, it, vi } from "vitest";

import { createSafeAppConnector } from "./safe-app";

const ADDRESS = "0x1234567890123456789012345678901234567890";

function setupConnector() {
  const values = new Map<string, string>();
  const config = createConfig({
    chains: [base],
    connectors: [createSafeAppConnector()],
    multiInjectedProviderDiscovery: false,
    storage: createStorage({
      storage: {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => {
          values.set(key, value);
        },
        removeItem: (key) => {
          values.delete(key);
        },
      },
    }),
    transports: { [base.id]: http() },
  });
  return config.connectors[0]!;
}

// Emulate only the iframe messaging transport; use the installed connector,
// Safe SDK, and SafeAppProvider to validate the handshake and origin checks.
function emulateParent(origin: string) {
  const parent = {
    postMessage: vi.fn((request: { id: string; method: string }) => {
      if (request.method !== "getSafeInfo") return;
      queueMicrotask(() => {
        window.dispatchEvent(
          new MessageEvent("message", {
            origin,
            source: parent as unknown as Window,
            data: {
              id: request.id,
              success: true,
              version: "1.0.0",
              data: { safeAddress: ADDRESS, chainId: base.id, owners: [], threshold: 1 },
            },
          })
        );
      });
    }),
  };
  vi.spyOn(window, "parent", "get").mockReturnValue(parent as unknown as Window);
  return parent;
}

describe("Safe App connector handshake", () => {
  it("does not offer a native Safe provider outside an iframe", async () => {
    vi.spyOn(window, "parent", "get").mockReturnValue(window);
    const connector = setupConnector();
    expect(await connector.getProvider()).toBeUndefined();
    expect(await connector.isAuthorized()).toBe(false);
  });

  it("connects the hosting Safe on Base and respects disconnect until an explicit reconnect", async () => {
    const parent = emulateParent("https://app.safe.global");
    const connector = setupConnector();

    expect(await connector.isAuthorized()).toBe(true);
    expect(parent.postMessage).toHaveBeenCalled();
    const result = await connector.connect({});
    expect(result.accounts).toEqual([ADDRESS]);
    expect(result.chainId).toBe(base.id);

    await connector.disconnect();
    expect(await connector.isAuthorized()).toBe(false);
    await connector.connect({});
    expect(await connector.isAuthorized()).toBe(true);
  });

  it("rejects iframe messages from a lookalike Safe domain", async () => {
    const parent = emulateParent("https://app.safe.global.attacker.example");
    const connector = setupConnector();

    await expect(connector.getProvider()).rejects.toThrow();
    expect(parent.postMessage).toHaveBeenCalled();
  });
});
