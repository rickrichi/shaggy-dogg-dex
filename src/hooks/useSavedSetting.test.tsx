import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { isSavedAmount, isSavedFlag, useSavedSetting } from "./useSavedSetting";

describe("useSavedSetting", () => {
  const stored = new Map<string, string>();
  beforeEach(() => {
    stored.clear();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    });
  });
  afterEach(() => vi.unstubAllGlobals());
  const amount = () => renderHook(() => useSavedSetting("target", 5, isSavedAmount));

  it("restores the saved value on the next visit", () => {
    const first = amount();
    expect(first.result.current[0]).toBe(5);
    act(() => first.result.current[1](1000));
    first.unmount();
    expect(amount().result.current[0]).toBe(1000);
  });

  it.each(["0", "-3", "null", '"1000"', "{broken"])("ignores a stored %s", (bad) => {
    stored.set("target", bad);
    expect(amount().result.current[0]).toBe(5);
  });

  it("keeps a switch that was turned off", () => {
    stored.set("flag", "false");
    const flag = renderHook(() => useSavedSetting<boolean>("flag", true, isSavedFlag));
    expect(flag.result.current[0]).toBe(false);
  });

  it("still works when the browser blocks storage", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    const hook = amount();
    act(() => hook.result.current[1](7));
    expect(hook.result.current[0]).toBe(7);
  });
});
