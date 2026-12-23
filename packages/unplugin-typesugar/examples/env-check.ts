/**
 * Builds the small app in `env-check/` with esbuild and the typesugar plugin,
 * then runs the bundle.
 *
 * Run it from packages/unplugin-typesugar: typesugar run examples/env-check.ts
 */

import "typesugar/required";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import * as path from "node:path";
import typesugar from "unplugin-typesugar/esbuild";

// `typesugar run` bundles what this file imports, and esbuild can't run from
// inside a bundle. In a build script run by Node, import it as usual.
const esbuild: typeof import("esbuild") = createRequire(import.meta.url)("esbuild");

async function main(): Promise<void> {
  // `typesugar run` starts a script in the script's own directory.
  const app = path.resolve("env-check");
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
