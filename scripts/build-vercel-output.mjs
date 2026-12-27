#!/usr/bin/env node
/**
 * Build the .vercel/output directory for --prebuilt deployment.
 *
 * 1. Copies docs/.vitepress/dist → .vercel/output/static
 * 2. Writes .vercel/output/config.json
 * 3. Bundles each api/*.ts → .vercel/output/functions/api/<name>.func/
 * 4. Loads every built function and sends it one request
 *    (scripts/check-vercel-functions.mjs) — a bundle that crashes on import
 *    fails here instead of shipping as a production 500.
 * 5. Counts the files, because Vercel refuses a deployment with too many.
 *
 * Run after `pnpm build && pnpm docs:build`.
 *
 * Flags (for CI / local checks — deploys use the defaults):
 *   --out <dir>        write somewhere other than .vercel/output
 *   --functions-only   skip the static docs copy (no docs build needed)
 */

import { mkdirSync, cpSync, writeFileSync, readdirSync, rmSync, existsSync } from "fs";
import { join, basename, resolve } from "path";
import { spawnSync } from "child_process";
import { build } from "esbuild";
import { copyFunctionPackages } from "./vercel-function-packages.mjs";

const root = process.cwd();
const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const outputDir = outIdx >= 0 ? resolve(args[outIdx + 1]) : join(root, ".vercel/output");
const functionsOnly = args.includes("--functions-only");

// Clean previous output
if (existsSync(outputDir)) {
  rmSync(outputDir, { recursive: true });
}

// 1. Static files
mkdirSync(join(outputDir, "static"), { recursive: true });
if (!functionsOnly) {
  console.log("Copying static files...");
  cpSync(join(root, "docs/.vitepress/dist"), join(outputDir, "static"), { recursive: true });
}

// 2. Output config
writeFileSync(
  join(outputDir, "config.json"),
  JSON.stringify(
    {
      version: 3,
      routes: [
        {
          src: "/(?:(.+)/)?index(?:\\.html)?/?$",
          headers: { Location: "/$1" },
          status: 308,
        },
        { src: "/(.*)\\.html/?$", headers: { Location: "/$1" }, status: 308 },
        // Pages that moved.
        {
          src: "/guides/match/?$",
          headers: { Location: "/guides/pattern-matching" },
          status: 308,
        },
        { handle: "filesystem" },
      ],
      cleanUrls: true,
    },
    null,
    2
  )
);

// 3. Bundle API functions
const apiDir = join(root, "api");
const apiFunctions = readdirSync(apiDir).filter(
  (f) => f.endsWith(".ts") && f !== "playground-declarations.ts"
);

/** The functions that compile or type-check user code, so need the real packages. */
const FUNCTIONS_WITH_PACKAGES = new Set(["compile", "ls"]);

for (const fn of apiFunctions) {
  const name = basename(fn, ".ts");
  const funcDir = join(outputDir, `functions/api/${name}.func`);
  mkdirSync(funcDir, { recursive: true });

  console.log(`Bundling api/${name}...`);

  await build({
    entryPoints: [join(apiDir, fn)],
    bundle: true,
    platform: "node",
    target: "node22",
    // ESM, not CJS: a CJS bundle empties `import.meta`, which api/*.ts pass to
    // `createRequire`.
    format: "esm",
    outfile: join(funcDir, "index.mjs"),
    // Packages stay packages, in the function's own node_modules: they read
    // files next to themselves, and one copy of @typesugar/core means one
    // macro registry.
    packages: "external",
  });
  if (FUNCTIONS_WITH_PACKAGES.has(name)) {
    copyFunctionPackages(root, funcDir, ["typescript", "effect"]);
  }

  // Function config
  writeFileSync(
    join(funcDir, ".vc-config.json"),
    JSON.stringify(
      {
        // The Node major CI runs the function check on (deploy.yml, ci.yml).
        // Vercel refuses a deployment that names a discontinued runtime.
        runtime: "nodejs22.x",
        handler: "index.mjs",
        launcherType: "Nodejs",
        // The handlers use `req.body`, `res.status()` and `res.json()`. Vercel
        // adds those only when asked; without this every request is a 500.
        shouldAddHelpers: true,
        memory: 1024,
        maxDuration: 10,
      },
      null,
      2
    )
  );
}

// 4. Prove every function loads and answers one request before anything ships.
const check = spawnSync(
  process.execPath,
  [join(root, "scripts/check-vercel-functions.mjs"), outputDir],
  { stdio: "inherit" }
);
if (check.status !== 0) {
  console.error("Vercel function check failed — not ready to deploy.");
  process.exit(1);
}

// 5. Vercel refuses a deployment with more files than this, which would only show after the merge.
const MAX_FILES = 15_000;
/** Kept for the docs pages in a run without them; they were about 600 files in December 2026. */
const ROOM_FOR_PAGES = 2_500;

const countFiles = (dir) =>
  readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).length;
const files = countFiles(outputDir) + (functionsOnly ? ROOM_FOR_PAGES : 0);
const parts = apiFunctions
  .map((fn) => basename(fn, ".ts"))
  .map((name) => `${countFiles(join(outputDir, `functions/api/${name}.func`))} in api/${name}`);
parts.push(
  functionsOnly
    ? `${ROOM_FOR_PAGES} kept for the docs pages`
    : `${countFiles(join(outputDir, "static"))} docs pages`
);
console.log(`\n${files} files: ${parts.join(", ")}`);
if (files > MAX_FILES) {
  console.error(
    `Too many files: Vercel takes ${MAX_FILES}. A function ships every published package with its ` +
      "dependencies, and the packages this script names in copyFunctionPackages(). Look for a new " +
      "dependency, or a new name there."
  );
  process.exit(1);
}

console.log(`\nOutput ready: ${outputDir}`);
console.log("Deploy with: npx vercel deploy --prebuilt --prod --yes");
