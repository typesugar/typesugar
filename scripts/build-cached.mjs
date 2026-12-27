/**
 * Runs a package's build, or takes its `dist` from a cache that all checkouts on this machine share.
 *
 * Usage, as a package's `build` script: `node ../../scripts/build-cached.mjs "<build command>"`
 *
 * The key covers everything a build reads: the command, the package's own files, the `dist` and files of the workspace
 * packages it depends on (as they are on disk, so a stale `dist` never matches a fresh one), the root config, `scripts/`,
 * the lockfile, what pnpm installed, every package's manifest, Node's version and the variables that change the output.
 * It is off in CI, so a release never uses it, and with TYPESUGAR_BUILD_CACHE=0. TYPESUGAR_BUILD_CACHE_DIR moves it.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { removeStamp, sourceStamp, writeStamp } from "./source-stamp.mjs";

const root = fs.realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));
const packageDir = fs.realpathSync(process.cwd());
const command = process.argv.slice(2).join(" ");
const dist = path.join(packageDir, "dist");
const cacheDir =
  process.env.TYPESUGAR_BUILD_CACHE_DIR ??
  (process.platform === "darwin"
    ? path.join(os.homedir(), "Library/Caches/typesugar-build")
    : path.join(
        process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache"),
        "typesugar-build"
      ));
/** pnpm's record of what is installed. The root lockfile only says what should be: it can be newer than `node_modules`. */
const installedLockfile = path.join(root, "node_modules/.pnpm/lock.yaml");
const MAX_AGE_DAYS = 7;
const MAX_ENTRIES = 400;

/** Variables that only steer this script or the terminal, not the output. */
const isOutputVariable = (name) =>
  name === "NODE_ENV" ||
  (name.startsWith("TYPESUGAR_") && !name.startsWith("TYPESUGAR_BUILD_CACHE"));

/** Files git tracks or would track, under some paths of the repository. */
function sourceFiles(...paths) {
  const listed = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...paths],
    { cwd: root, encoding: "utf-8", maxBuffer: 1 << 28 }
  );
  return [...new Set(listed.split("\0"))].filter(Boolean);
}

function builtFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)));
}

/** The workspace packages by name. */
function workspacePackages() {
  const packages = new Map();
  for (const name of fs.readdirSync(path.join(root, "packages"))) {
    const dir = path.join(root, "packages", name);
    const manifest = path.join(dir, "package.json");
    if (!fs.existsSync(manifest)) continue;
    const json = JSON.parse(fs.readFileSync(manifest, "utf-8"));
    packages.set(json.name, { dir, json });
  }
  return packages;
}

/** The folders of the workspace packages that one depends on, directly or not. */
function dependencyDirs(packages, own) {
  const found = new Set();
  const visit = (json) => {
    const names = Object.entries({
      ...json.peerDependencies,
      ...json.optionalDependencies,
      ...json.devDependencies,
      ...json.dependencies,
    });
    for (const [name, range] of names) {
      // `workspace:@typesugar/typescript@*` is a dependency under another name.
      const target = packages.get(/^workspace:(@?[^@]+)@/.exec(range)?.[1]) ?? packages.get(name);
      if (!target || target.dir === own || found.has(target.dir)) continue;
      found.add(target.dir);
      visit(target.json);
    }
  };
  visit(JSON.parse(fs.readFileSync(path.join(own, "package.json"), "utf-8")));
  return [...found];
}

function cacheKey() {
  const packages = workspacePackages();
  const dependencies = dependencyDirs(packages, packageDir);
  const files = new Set([
    ...sourceFiles(
      "scripts",
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      ".npmrc",
      ":(glob)tsconfig*.json"
    ),
    ...sourceFiles(":(glob)packages/*/package.json"),
    ...sourceFiles(...[packageDir, ...dependencies].map((dir) => path.relative(root, dir))),
    ...dependencies.flatMap((dir) => builtFiles(path.join(dir, "dist"))),
  ]);
  const hash = createHash("sha256");
  const add = (...parts) => {
    for (const part of parts) hash.update(`${Buffer.byteLength(part)}:`).update(part);
  };
  add(path.relative(root, packageDir), command, process.version, process.platform, process.arch);
  add(fs.readFileSync(installedLockfile));
  for (const name of Object.keys(process.env).filter(isOutputVariable).sort())
    add(name, process.env[name]);
  for (const file of [...files].sort()) {
    const full = path.join(root, file);
    // A tracked file can be deleted in the working tree.
    if (fs.existsSync(full) && fs.statSync(full).isFile()) add(file, fs.readFileSync(full));
  }
  return hash.digest("hex");
}

const copy = (from, to) =>
  fs.cpSync(from, to, { recursive: true, mode: fs.constants.COPYFILE_FICLONE });

function restore(entry) {
  // The folder itself stays: it can carry attributes, such as an exclusion from backups.
  fs.mkdirSync(dist, { recursive: true });
  for (const name of fs.readdirSync(dist))
    fs.rmSync(path.join(dist, name), { recursive: true, force: true });
  copy(entry, dist);
  fs.utimesSync(entry, new Date(), new Date());
}

function store(entry) {
  const partial = `${entry}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    copy(dist, partial);
    fs.renameSync(partial, entry);
  } catch (error) {
    fs.rmSync(partial, { recursive: true, force: true });
    // Another checkout may have stored the same build first.
    if (!fs.existsSync(entry)) throw error;
  }
}

function prune() {
  const entries = fs.readdirSync(cacheDir).flatMap((name) => {
    const full = path.join(cacheDir, name);
    const stat = fs.statSync(full, { throwIfNoEntry: false });
    return stat ? [{ full, usedAt: stat.mtimeMs }] : [];
  });
  entries.sort((a, b) => b.usedAt - a.usedAt);
  const oldest = Date.now() - MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
  for (const [i, { full, usedAt }] of entries.entries()) {
    if (i >= MAX_ENTRIES || usedAt < oldest) fs.rmSync(full, { recursive: true, force: true });
  }
}

function build() {
  const { status } = spawnSync(command, { cwd: packageDir, stdio: "inherit", shell: true });
  return status ?? 1;
}

/** Leaves the hash of the sources in `dist`, so that the tests can tell an old build. */
function buildWithStamp() {
  const stamp = sourceStamp(packageDir);
  removeStamp(packageDir);
  const status = build();
  if (status === 0 && stamp) writeStamp(packageDir, stamp);
  return status;
}

if (!command) {
  console.error('Usage: build-cached.mjs "<build command>"');
  process.exit(2);
}
if (process.env.CI || /(^|\s)--watch\b/.test(command)) {
  removeStamp(packageDir);
  process.exit(build());
}
if (process.env.TYPESUGAR_BUILD_CACHE === "0") process.exit(buildWithStamp());

if (!fs.existsSync(installedLockfile)) {
  console.warn(
    "Built without the build cache: node_modules/.pnpm/lock.yaml is missing, so what is installed isn't known"
  );
  process.exit(buildWithStamp());
}

const key = cacheKey();
const entry = path.join(cacheDir, key);
if (fs.existsSync(entry)) {
  restore(entry);
  console.log(
    `dist taken from the build cache (${key.slice(0, 12)}); TYPESUGAR_BUILD_CACHE=0 builds it`
  );
  process.exit(0);
}
const status = buildWithStamp();
if (status === 0) {
  try {
    // A file that changed during the build may or may not be in the output, so that build isn't kept.
    if (cacheKey() === key) {
      store(entry);
      prune();
    }
  } catch (error) {
    // The build itself is done, so this isn't a failure.
    console.warn(`The build cache in ${cacheDir} doesn't work: ${error.message}`);
  }
}
process.exit(status);
