// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../..");
const hosting = JSON.parse(readFileSync(resolve(root, "vercel.json"), "utf8")) as {
  headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
};

describe("Safe App hosting requirements", () => {
  it("allows only the official Safe app to embed the DEX and avoids conflicting frame headers", () => {
    const headers = hosting.headers.find((entry) => entry.source === "/(.*)")!.headers;
    const policy = headers.find((header) => header.key === "Content-Security-Policy")!.value;
    const ancestors = policy
      .split(";")
      .find((directive) => directive.trim().startsWith("frame-ancestors"));

    expect(ancestors?.trim()).toBe("frame-ancestors https://app.safe.global");
    expect(headers.some((header) => header.key.toLowerCase() === "x-frame-options")).toBe(false);
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("base-uri 'self'");
  });

  it("serves a readable Safe manifest with an existing icon and cross-origin access", () => {
    const manifest = JSON.parse(readFileSync(resolve(root, "public/manifest.json"), "utf8")) as {
      name: string;
      description: string;
      iconPath: string;
      icons: Array<{ src: string }>;
    };
    expect(manifest.name.length).toBeLessThanOrEqual(50);
    expect(manifest.description.length).toBeLessThanOrEqual(200);
    expect(existsSync(resolve(root, "public", manifest.iconPath))).toBe(true);
    expect(manifest.icons[0]?.src).toBe(`/${manifest.iconPath}`);

    const headers = hosting.headers.find((entry) => entry.source === "/manifest.json")!.headers;
    expect(headers).toContainEqual({ key: "Access-Control-Allow-Origin", value: "*" });
    expect(headers).toContainEqual({ key: "Access-Control-Allow-Methods", value: "GET" });
  });
});
