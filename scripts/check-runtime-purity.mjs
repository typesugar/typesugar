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
 * fails if it imports/requires `typescript`. Build-time/infra packages (compiler,
 * transformer, plugins, macro provider) are exempt via ALLOWLIST.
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

/**
 * PEP-060 item 1: a package that marks its `typescript` peer optional
 * (`peerDependenciesMeta.typescript.optional`) promises its `.` runtime entry
 * never loads TypeScript — not directly (checked above) and not transitively
 * through a dependency such as `@typesugar/core`. Load the built CJS entry in a
 * fresh node and fail if `typescript` ends up in `require.cache`.
 */
const optionalPeerLeaks = [];
for (const name of readdirSync(PKGS_DIR)) {
  const pkgDir = join(PKGS_DIR, name);
  const pkgJson = join(pkgDir, "package.json");
  if (!existsSync(pkgJson)) continue;
  const pkg = JSON.parse(readFileSync(pkgJson, "utf8"));
  if (!pkg.peerDependenciesMeta?.typescript?.optional) continue;
  const entry = join(pkgDir, "dist/index.cjs");
  if (!existsSync(entry)) continue;
  const probe =
    `require(${JSON.stringify(entry)});` +
    `const hit = Object.keys(require.cache).find((k) => /[\\\\/]node_modules[\\\\/]typescript[\\\\/]/.test(k));` +
    `if (hit) { console.log(hit); process.exit(3); }`;
  const r = spawnSync(process.execPath, ["-e", probe], { encoding: "utf8" });
  if (r.status !== 0) {
    optionalPeerLeaks.push({
      name,
      detail:
        r.status === 3
          ? `loads ${r.stdout.trim()}`
          : `failed to load: ${r.stderr.trim().split("\n")[0]}`,
    });
  }
}
if (optionalPeerLeaks.length > 0) {
  console.error(
    "✗ Runtime-purity check failed — these packages mark `typescript` an optional peer, but their `.` entry loads it:"
  );
  for (const l of optionalPeerLeaks) console.error(`  - ${l.name}: ${l.detail}`);
  console.error(
    "\nEither keep the runtime entry TypeScript-free or drop the `optional` flag from\n" +
      "its `peerDependenciesMeta.typescript` (PEP-060 item 1)."
  );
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
  "✓ Runtime-purity check passed — no runtime library leaks `typescript` into its `.` entry," +
    " and every optional-typescript-peer package's entry stays TypeScript-free."
);
