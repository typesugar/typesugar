#!/usr/bin/env node
/**
 * check-runtime-purity — enforce PEP-050's Case-1/Case-2 separation.
 *
 * A typesugar *runtime library* must not pull `typescript` into its `.` runtime
 * entry: `typescript` is multi-MB and build-time only. Macro definitions (which
 * import `typescript`) belong in an isolated `./macros` entry that the transformer
 * loads at build time and bundlers tree-shake out of the app.
 *
 * This check inspects each package's built `.` entry (dist/index.js[.cjs]) and
 * fails if it imports/requires `typescript`. It also loads every CommonJS entry
 * the package exports: each has to load, and only those in BUILD_ENTRIES may load
 * TypeScript, themselves or through a dependency. Build-time/infra packages
 * (compiler, transformer, plugins, macro provider) are exempt via ALLOWLIST.
 *
 * Run: node scripts/check-runtime-purity.mjs   (exits 1 on any leak)
 * Requires packages to be built first (CI builds before checking).
 */
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = process.cwd();
const PKGS_DIR = join(ROOT, "packages");

/**
 * Build-time / compiler-infrastructure packages: importing `typescript` is correct
 * (they run inside the toolchain, never in an app's runtime bundle).
 */
const ALLOWLIST = new Set([
  "core", // MacroContext, registry, hygiene — the macro authoring API
  "macros", // the central macro provider
  "schema-provider", // imported only by provider packages' ./macros entries (PEP-067)
  "transformer", // the transformer itself
  "transformer-core", // shared transformer helpers
  "lsp-common",
  "eslint-plugin",
  "prettier-plugin",
  "ts-plugin",
  "typescript", // the TypeScript that the packages in this list share
  "vscode",
  "testing", // test harness (MacroContext mocks)
  "playground",
  "unplugin-typesugar", // bundler plugin (Vite/Rollup/Webpack/esbuild) — build-time
]);

const TS_IMPORT_RE = /(?:from\s*|import\s*|(?:require|import)\(\s*)["']typescript(?:\/[^"']*)?["']/;

/** The entry's code plus that of every sibling chunk it reaches through relative imports. */
function bundledCode(entry, seen = new Set()) {
  if (seen.has(entry)) return "";
  seen.add(entry);
  const code = readFileSync(entry, "utf8");
  const chunks = [
    ...code.matchAll(/(?:from\s*|import\s*\(?\s*|require\(\s*)["'](\.\.?\/[^"']+)["']/g),
  ]
    .map(([, specifier]) => join(dirname(entry), specifier))
    .filter((file) => existsSync(file) && statSync(file).isFile());
  return [code, ...chunks.map((chunk) => bundledCode(chunk, seen))].join("\n");
}

const leaks = [];
const unbuilt = [];
for (const name of readdirSync(PKGS_DIR)) {
  if (ALLOWLIST.has(name)) continue;
  const pkgDir = join(PKGS_DIR, name);
  if (!existsSync(join(pkgDir, "package.json"))) continue;
  const entries = [join(pkgDir, "dist/index.js"), join(pkgDir, "dist/index.cjs")].filter(
    existsSync
  );
  if (entries.length === 0) unbuilt.push(name);
  for (const entry of entries) {
    const code = bundledCode(entry);
    // Ignore the sourcemap comment line; only count real import/require.
    if (TS_IMPORT_RE.test(code)) {
      const count = (code.match(new RegExp(TS_IMPORT_RE.source, "g")) || []).length;
      leaks.push({ name, entry: entry.replace(ROOT + "/", ""), count });
      break; // one report per package
    }
  }
}

if (unbuilt.length > 0) {
  console.error(`✗ Nothing to check: no dist/index.js in ${unbuilt.join(", ")}. Build first.`);
  process.exit(1);
}

/** Entries that only a build imports. */
const BUILD_ENTRIES = new Set([
  "./macros",
  // Of the `typesugar` package:
  "./core",
  "./transformer",
  ...["./vite", "./webpack", "./esbuild", "./tsup", "./rollup", "./rolldown"],
]);

/** The CommonJS file of each entry in `exports`, with the build entries last. */
function commonJsEntries(pkgDir) {
  const { exports = {} } = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
  return Object.entries(exports)
    .map(([entry, target]) => {
      const file =
        typeof target === "string" ? target : (target.require?.default ?? target.require);
      return { entry, file, build: BUILD_ENTRIES.has(entry) };
    })
    .filter(({ entry, file }) => typeof file === "string" && !entry.includes("*"))
    .filter(({ file }) => /\.c?js$/.test(file))
    .map((e) => ({ ...e, file: join(pkgDir, e.file) }))
    .sort((a, b) => Number(a.build) - Number(b.build));
}

/** Runs in a fresh node: loads the entries in turn, and prints what is wrong with them. */
function loadEntries(entries) {
  const loaded = () =>
    Object.keys(require.cache).find((k) => /[\\/]node_modules[\\/]typescript[\\/]/.test(k));
  const problems = [];
  let reported = false;
  for (const { entry, file, build } of entries) {
    try {
      require(file);
    } catch (e) {
      problems.push(`${entry} fails to load: ${e}`);
    }
    if (!build && !reported && loaded()) {
      reported = true;
      problems.push(`${entry} loads ${loaded()}`);
    }
  }
  console.log(JSON.stringify(problems));
}

const broken = [];
for (const name of readdirSync(PKGS_DIR)) {
  if (ALLOWLIST.has(name) || !existsSync(join(PKGS_DIR, name, "package.json"))) continue;
  const entries = commonJsEntries(join(PKGS_DIR, name));
  const r = spawnSync(process.execPath, ["-e", `(${loadEntries})(${JSON.stringify(entries)})`], {
    encoding: "utf8",
  });
  // An entry may print something, or end the process.
  const last = r.stdout.trim().split("\n").at(-1);
  const problems = r.status === 0 && last ? JSON.parse(last) : [`node failed: ${r.stderr.trim()}`];
  broken.push(...problems.map((problem) => `${name}: ${problem}`));
}
if (broken.length > 0) {
  console.error("✗ Runtime-purity check failed: these packages' CommonJS entries are wrong:");
  for (const line of broken) console.error(`  - ${line}`);
  console.error("\nWhat needs TypeScript belongs in the `./macros` entry.");
  process.exit(1);
}

if (leaks.length > 0) {
  console.error(
    "✗ Runtime-purity check failed — these runtime libraries pull `typescript` into their `.` entry:"
  );
  for (const l of leaks) {
    console.error(`  - ${l.name}: ${l.count} typescript import(s) in ${l.entry}`);
  }
  console.error(
    "\nMove macro definitions to an isolated `./macros` entry (PEP-050 Wave 2) so the\n" +
      "runtime `.` entry stays typescript-free. If a package is genuinely build-time\n" +
      "infrastructure, add it to ALLOWLIST in scripts/check-runtime-purity.mjs."
  );
  process.exit(1);
}

console.log(
  "✓ Runtime-purity check passed: every entry loads, and no runtime entry loads TypeScript."
);
