import { build } from "esbuild";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const outdir = resolve(process.argv[2] || ".tmp/flash-executor-release");
mkdirSync(outdir, { recursive: true });
await build({
  entryPoints: ["scripts/base-flash-executor.ts"],
  outfile: resolve(outdir, "worker.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  tsconfig: "scripts/tsconfig.json",
  legalComments: "none",
});
copyFileSync("config/base-flash-executor.json", resolve(outdir, "profile.json"));
copyFileSync("deploy/flash-executor/.dockerignore", resolve(outdir, ".dockerignore"));
copyFileSync("deploy/flash-executor/Dockerfile", resolve(outdir, "Dockerfile"));
copyFileSync("deploy/flash-executor/compose.yaml", resolve(outdir, "compose.yaml"));
const sha256 = createHash("sha256")
  .update(readFileSync(resolve(outdir, "worker.mjs")))
  .digest("hex");
writeFileSync(
  resolve(outdir, "manifest.json"),
  JSON.stringify(
    { builtAt: new Date().toISOString(), sha256, mode: "shadow", chainId: 8453 },
    null,
    2
  ) + "\n"
);
console.log(JSON.stringify({ outdir, sha256 }));
