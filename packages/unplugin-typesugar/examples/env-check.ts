/**
 * Builds the small app in `env-check/` with esbuild and the typesugar plugin,
 * then runs the bundle.
 *
 * Run it from packages/unplugin-typesugar: typesugar run examples/env-check.ts
 */

import "typesugar/required";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as path from "node:path";
import * as esbuild from "esbuild";
import typesugar from "unplugin-typesugar/esbuild";

async function main(): Promise<void> {
  const app = path.resolve("examples/env-check");
  const result = await esbuild.build({
    absWorkingDir: app,
    entryPoints: ["index.ts"],
    bundle: true,
    platform: "node",
    write: false,
    plugins: [typesugar({ tsconfig: path.join(app, "tsconfig.json"), strict: true })],
  });
  const bundle = result.outputFiles[0].text;

  // The interface became an array, and nothing from typesugar is in the bundle.
  assert.match(bundle, /\["DATABASE_URL", "PORT"\]/);
  assert.doesNotMatch(bundle, /typesugar/);

  const run = (env: Record<string, string>) =>
    execFileSync(process.execPath, ["-e", bundle], { env, encoding: "utf8" }).trim();
  assert.equal(run({ PORT: "80" }), "missing: DATABASE_URL");
  assert.equal(run({ PORT: "80", DATABASE_URL: "postgres://localhost/app" }), "ok");
  console.log(bundle);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
