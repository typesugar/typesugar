#!/usr/bin/env node
/**
 * Build each `examples/standalone/*` app, and a project from each template of
 * `typesugar create`, against THIS checkout's packages.
 *
 * The standalone examples install typesugar from the npm registry (they are
 * deliberately outside the pnpm workspace, so they can be copied out of the
 * repo), and their dependency ranges name the NEXT release, which may not be
 * published yet. `scripts/release-smoke.mjs` builds them against the registry
 * after a release; this script checks the same source against the code being
 * changed, so an API change that breaks them fails CI instead of the smoke
 * test after the release.
 *
 * It packs every public workspace package (`pnpm pack`, which rewrites
 * `workspace:*` to versions, as a publish would), copies each standalone app
 * to a temp dir, points its typesugar dependencies at the tarballs (direct
 * dependencies, and `overrides` for the transitive ones), then runs
 * `npm install`, `npm run check` and `npm run build`. Each scaffolded project
 * runs its own `typecheck`, `build` and `test` scripts, and must ask for the
 * versions this checkout has. The packages must already be built
 * (`pnpm build`, or CI's build-dist artifact).
 *
 * The macro package that `typesugar create macro-plugin` makes is then installed
 * in a project on TypeScript 7, which must check, build and run.
 *
 * Usage:
 *   node scripts/build-standalone-examples.mjs          # every standalone example and template
 *   node scripts/build-standalone-examples.mjs hello-world create-app   # only these
 *   node scripts/build-standalone-examples.mjs --keep   # keep the temp dir
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const keep = process.argv.includes("--keep");
const only = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const isWanted = (name) => only.length === 0 || only.includes(name);
const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-standalone-"));
const tarballs = path.join(tmp, "tarballs");
fs.mkdirSync(tarballs);

function run(cmd, args, cwd) {
  console.log(`$ ${cmd} ${args.join(" ")}   (in ${path.relative(tmp, cwd) || cwd})`);
  return execFileSync(cmd, args, {
    cwd,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, CI: "1" },
  });
}

// --- 1. pack every public workspace package ---------------------------------
/** package name → `file:` spec of its tarball */
const packed = new Map();
/** package name → its version in this checkout */
const versions = new Map();
/** package name → its package.json in this checkout */
const manifests = new Map();
for (const dir of fs.readdirSync(path.join(repo, "packages"))) {
  const pkgDir = path.join(repo, "packages", dir);
  const manifest = path.join(pkgDir, "package.json");
  if (!fs.existsSync(manifest)) continue;
  const pkg = JSON.parse(fs.readFileSync(manifest, "utf-8"));
  if (pkg.private) continue;
  const out = run("pnpm", ["pack", "--pack-destination", tarballs], pkgDir);
  // pnpm prints the tarball path last.
  const file = out.trim().split("\n").pop().trim();
  if (!file.endsWith(".tgz") || !fs.existsSync(file)) {
    throw new Error(`pnpm pack in ${pkgDir} did not report a tarball (got: ${file})`);
  }
  packed.set(pkg.name, `file:${file}`);
  versions.set(pkg.name, pkg.version);
  manifests.set(pkg.name, pkg);
}
console.log(`packed ${packed.size} packages`);

/**
 * npm `overrides` that give every typesugar package its tarball. The packages' `typescript` is
 * `npm:@typesugar/typescript@…` (core's is the real one), and an override by the package's own
 * name doesn't reach an alias, so each package that has the alias gets its own entry.
 */
const overrides = Object.fromEntries(
  [...packed].map(([name, file]) => {
    const { dependencies } = manifests.get(name);
    const typescript = dependencies?.typescript;
    if (!typescript) return [name, file];
    const isShim = typescript.includes("@typesugar/typescript");
    return [
      name,
      { ".": file, typescript: isShim ? packed.get("@typesugar/typescript") : typescript },
    ];
  })
);

// The CLI as a user gets it: only what the published package contains.
const cliDir = path.join(tmp, "cli");
fs.mkdirSync(cliDir);
run("tar", ["-xzf", packed.get("@typesugar/transformer").slice("file:".length)], cliDir);
fs.symlinkSync(
  path.join(repo, "packages", "transformer", "node_modules"),
  path.join(cliDir, "package", "node_modules")
);
const cli = path.join(cliDir, "package", "dist", "cli.js");

// --- 2. install, check, build (and test) each project against the tarballs --
let failed = 0;

/** Point `dir`'s typesugar dependencies at the tarballs, then run `scripts` in order. */
function buildProject(name, dir, scripts, verify) {
  const manifest = path.join(dir, "package.json");
  const pkg = JSON.parse(fs.readFileSync(manifest, "utf-8"));
  for (const field of ["dependencies", "devDependencies"]) {
    for (const dep of Object.keys(pkg[field] ?? {})) {
      if (packed.has(dep)) pkg[field][dep] = packed.get(dep);
    }
  }
  pkg.overrides = { ...pkg.overrides, ...overrides };
  fs.writeFileSync(manifest, JSON.stringify(pkg, null, 2) + "\n");

  console.log(`\n▶ ${name}`);
  try {
    run("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], dir);
    for (const script of scripts) {
      if (pkg.scripts?.[script]) process.stdout.write(run("npm", ["run", script], dir));
    }
    verify?.();
    console.log(`✓ ${name}`);
  } catch (err) {
    failed++;
    if (err.stdout) process.stdout.write(err.stdout);
    console.log(`✗ ${name}: ${err.message.split("\n")[0]}`);
  }
}

// The standalone examples, as they are in the repo.
const standaloneRoot = path.join(repo, "examples", "standalone");
for (const name of fs.readdirSync(standaloneRoot)) {
  const src = path.join(standaloneRoot, name);
  if (!isWanted(name) || !fs.existsSync(path.join(src, "package.json"))) continue;
  const dir = path.join(tmp, name);
  fs.cpSync(src, dir, {
    recursive: true,
    filter: (p) => !/(^|[\\/])(node_modules|dist)([\\/]|$)/.test(path.relative(src, p)),
  });
  buildProject(name, dir, ["check", "build"]);
}

// Each template, scaffolded by the packed CLI's `typesugar create`.
const read = (dir, file) => fs.readFileSync(path.join(dir, file), "utf-8");

/** Scaffold `template`, check what it asks for, then run its `scripts` and `verify`. */
function buildTemplate(template, scripts, verify) {
  const name = `create-${template}`;
  if (!isWanted(name)) return;
  const dir = path.join(tmp, name);
  run(process.execPath, [cli, "create", template, name], tmp);
  if (!fs.existsSync(path.join(dir, ".gitignore"))) problem(name, "no .gitignore");
  const pkg = JSON.parse(read(dir, "package.json"));
  for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
    for (const [dep, range] of Object.entries(pkg[field] ?? {})) {
      const expected = `^${versions.get(dep)}`;
      if (packed.has(dep) && !range.startsWith(">=") && range !== expected) {
        problem(name, `${field} asks for ${dep} ${range}, but this checkout has ${expected}`);
      }
    }
  }
  buildProject(name, dir, scripts, () => verify(dir));
}

function problem(name, message) {
  failed++;
  console.log(`✗ ${name}: ${message}`);
}

buildTemplate("app", ["typecheck", "build"], (dir) => {
  if (!fs.existsSync(path.join(dir, "dist", "index.html"))) throw new Error("no dist/index.html");
  const doctor = run("npx", ["typesugar", "doctor"], dir);
  if (!doctor.includes("All checks passed")) throw new Error(`doctor:\n${doctor}`);
  // The built app too, in Node: of the browser, Vite's preload code needs only this much.
  const browser =
    "globalThis.document = { createElement: () => ({ relList: { supports: () => true } }) };";
  const assets = path.join(dir, "dist", "assets");
  const [built] = fs.readdirSync(assets).filter((file) => file.endsWith(".js"));
  const outputs = {
    "typesugar run": run("npx", ["typesugar", "run", "src/main.ts"], dir),
    "the built app": run(
      process.execPath,
      ["--import", `data:text/javascript,${encodeURIComponent(browser)}`, path.join(assets, built)],
      dir
    ),
  };
  for (const [how, output] of Object.entries(outputs)) {
    for (const line of ["alice@example.com", "Equal: true", "Parsed: User {", "WHERE id = "]) {
      if (!output.includes(line)) throw new Error(`${how} didn't print ${line}:\n${output}`);
    }
  }
});

// Its tsup build must emit declarations (withTypesugar).
buildTemplate("library", ["typecheck", "build", "test"], (dir) => {
  for (const f of ["index.js", "index.cjs", "index.d.ts", "index.d.cts"]) {
    if (!fs.existsSync(path.join(dir, "dist", f))) throw new Error(`no dist/${f}`);
  }
  // The derived companions are only in the EXPANDED program's declarations.
  const dts = read(dir, "dist/index.d.ts");
  if (!/namespace Point/.test(dts) || !/Eq/.test(dts)) {
    throw new Error(`dist/index.d.ts has no Point companion namespace:\n${dts}`);
  }
});

// `example` expands a file with the built macros, found through package.json.
buildTemplate("macro-plugin", ["typecheck", "test", "build"], (dir) => {
  const output = run("npm", ["run", "example"], dir);
  for (const line of ["Result: 3", "fib(50) = 12586269025", "[ 'age must be a number' ]"]) {
    if (!output.includes(line)) throw new Error(`the example didn't print ${line}:\n${output}`);
  }
  useOnTypeScript7(dir);
});

/** A project on TypeScript 7 that uses the macro package in `pluginDir`, built, from its tarball. */
function useOnTypeScript7(pluginDir) {
  const name = "typescript-7";
  const dir = path.join(tmp, name);
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  const plugin = JSON.parse(read(pluginDir, "package.json"));
  // npm prints the tarball's name last.
  const packing = run("npm", ["pack", "--ignore-scripts", "--loglevel=error"], pluginDir);
  const tarball = packing.trim().split("\n").pop();
  const dependencies = {
    [plugin.name]: `file:${path.join(pluginDir, tarball)}`,
    typescript: "7.1.2",
    typesugar: "*",
  };
  for (const dep of ["core", "derive", "macros", "transformer"]) {
    dependencies[`@typesugar/${dep}`] = "*";
  }
  const manifest = {
    name,
    private: true,
    type: "module",
    // The default check doesn't see a function that a package's own derive generates.
    scripts: {
      check: "typesugar check --check=expanded",
      build: "typesugar build --check=expanded",
    },
    dependencies,
    typesugar: { security: { allowedMacroPackages: [plugin.name] } },
  };
  write("package.json", JSON.stringify(manifest));
  const compilerOptions = {
    target: "ES2026", // TypeScript 6 has no such target, nor `Math.sumPrecise`.
    module: "NodeNext",
    rootDir: "src",
    outDir: "out",
    types: [],
  };
  write("tsconfig.json", JSON.stringify({ compilerOptions, include: ["src"] }));
  const usage = read(pluginDir, "examples/usage.ts").replace("../src/index.js", plugin.name);
  write("src/main.ts", `${usage}\nexport const total = (): number => Math.sumPrecise([1, 2]);\n`);

  buildProject(name, dir, ["check", "build"], () => {
    const versions = run("npx", ["--no", "--", "tsc", "--version"], dir);
    if (!versions.includes("7.1.2")) throw new Error(`the project's tsc is ${versions}`);
    const output = run(process.execPath, ["out/main.js"], dir);
    if (!output.includes("fib(50) = 12586269025")) throw new Error(`out/main.js:\n${output}`);
  });
}

if (keep) console.log(`\nkept ${tmp}`);
else fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
