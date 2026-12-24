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
 * the package exports, each in its own node: all have to load, and only build
 * entries such as `./macros` may load TypeScript, directly or through a dependency. Build-time/infra packages
 * (compiler, transformer, plugins, macro provider) are exempt via ALLOWLIST.
 *
 * Run: node scripts/check-runtime-purity.mjs   (exits 1 on any leak)
 * Requires packages to be built first (CI builds before checking).
 */
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { execFile } from "node:child_process";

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

/** What of the `typesugar` package only a build imports, beside `./macros`. */
const TYPESUGAR_BUILD_ENTRIES = new Set([
  ...["./core", "./transformer"],
  ...["./vite", "./webpack", "./esbuild", "./tsup", "./rollup", "./rolldown"],
]);

const isBuildEntry = (name, entry) =>
  /^\.\/macros($|\/)/.test(entry) || (name === "typesugar" && TYPESUGAR_BUILD_ENTRIES.has(entry));

/** The file that `require` gets for a target in `exports`. */
const requiredFile = (target) =>
  typeof target === "object" ? requiredFile(target?.require ?? target?.default) : target;

/** Has a target in `exports` only declarations (`./required`), or is it `null`? */
const isTypesOnly = (target) =>
  typeof target === "object" &&
  Object.entries(target ?? {}).every(([condition, t]) => condition === "types" || isTypesOnly(t));

/** Each entry of the package `name` with its CommonJS file, `./*` written out. */
function commonJsEntries(name) {
  const dir = join(PKGS_DIR, name);
  const { exports, main } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const targets = typeof exports === "object" ? exports : { ".": exports ?? main };
  const entries = Object.entries(targets)
    .filter(([, target]) => !isTypesOnly(target))
    .flatMap(([entry, target]) => {
      const file = requiredFile(target);
      if (!file?.includes("*")) return [{ entry, file }];
      const [before, after] = file.split("*");
      return readdirSync(dir, { recursive: true })
        .map((path) => `./${path.replaceAll("\\", "/")}`)
        .filter((path) => path.startsWith(before) && path.endsWith(after))
        .map((path) => ({
          entry: entry.replace("*", path.slice(before.length, -after.length)),
          file: path,
        }));
    });
  return entries.map(({ entry, file }) => ({
    label: `${name} ${entry}`,
    file: file && join(dir, file),
    build: isBuildEntry(name, entry),
  }));
}

/** What is wrong with an entry, found by loading it in a fresh node, or undefined. */
function problemWith({ file, build }) {
  if (!file) return "has no file for `require`";
  // Not 0: an entry may end the process itself.
  const [CLEAN, HAS_TYPESCRIPT] = [40, 41];
  const probe =
    `require(${JSON.stringify(file)});` +
    `const isTypeScript = (k) => /[\\\\/]node_modules[\\\\/]typescript[\\\\/]/.test(k);` +
    `process.exit(Object.keys(require.cache).some(isTypeScript) ? ${HAS_TYPESCRIPT} : ${CLEAN});`;
  return new Promise((resolve) => {
    execFile(process.execPath, ["-e", probe], { timeout: 60_000 }, (error, _stdout, stderr) => {
      const code = error?.code;
      if (code === CLEAN || (code === HAS_TYPESCRIPT && build)) resolve(undefined);
      else if (code === HAS_TYPESCRIPT) resolve("loads TypeScript");
      else {
        const why = stderr.match(/^\w*Error\b.*/m)?.[0] ?? `node ended with ${code ?? "code 0"}`;
        resolve(`fails to load: ${why}`);
      }
    });
  });
}

const entries = readdirSync(PKGS_DIR)
  .filter((name) => !ALLOWLIST.has(name) && existsSync(join(PKGS_DIR, name, "package.json")))
  .flatMap(commonJsEntries);
const broken = [];
const queue = [...entries];
const worker = async () => {
  for (let next = queue.shift(); next; next = queue.shift()) {
    const problem = await problemWith(next);
    if (problem) broken.push(`${next.label} ${problem}`);
  }
};
await Promise.all([worker(), worker(), worker(), worker()]);
if (broken.length > 0) {
  console.error("✗ Runtime-purity check failed: these CommonJS entries are wrong:");
  for (const line of broken.sort()) console.error(`  - ${line}`);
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
  `✓ Runtime-purity check passed: all ${entries.length} CommonJS entries load, and only build entries load TypeScript.`
);
