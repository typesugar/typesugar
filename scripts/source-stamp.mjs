/**
 * Whether a package's `dist` was built from the sources that are there now.
 *
 * `build-cached.mjs` leaves a hash of the package's sources in its `dist`. By content, because a checkout sets the file
 * times. A `dist` without one isn't checked: CI leaves none, and tsup's `clean` removes it when `build:watch` starts.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

/** No dot in front: tsup's `clean` leaves such files. */
const stampFile = (packageDir) => path.join(packageDir, "dist/source-stamp");

/** Tests are beside the sources in some packages, and no build reads them. */
const isTest = (file) => /(^|\/)__tests__\/|\.test\.ts$/.test(file);

/** Files git tracks or would track, under some paths of a folder and relative to it. */
export function sourceFiles(dir, ...paths) {
  const listed = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...paths],
    { cwd: dir, encoding: "utf-8", maxBuffer: 1 << 28 }
  );
  return [...new Set(listed.split("\0"))].filter(Boolean);
}

const packageSources = (packageDir) => sourceFiles(packageDir, "src", "tsup.config.ts");

/** The hash of a package's sources, or undefined for a package that has none in `src`. */
export function sourceStamp(packageDir, files = packageSources(packageDir)) {
  // A tracked file can be deleted in the working tree.
  const sources = files.filter(
    (file) => !isTest(file) && fs.existsSync(path.join(packageDir, file))
  );
  if (!sources.some((file) => file.startsWith("src/"))) return undefined;
  const hash = createHash("sha256");
  for (const file of sources.sort()) {
    const text = fs.readFileSync(path.join(packageDir, file));
    hash.update(`${file}:${text.length}:`).update(text);
  }
  return hash.digest("hex");
}

export function writeStamp(packageDir, stamp) {
  fs.writeFileSync(stampFile(packageDir), stamp);
}

export function removeStamp(packageDir) {
  fs.rmSync(stampFile(packageDir), { force: true });
}

/** True when the package's sources changed since its build. */
export function isOld(packageDir, files) {
  const file = stampFile(packageDir);
  return fs.existsSync(file) && fs.readFileSync(file, "utf-8") !== sourceStamp(packageDir, files);
}

/** The folders of the packages whose sources changed since their build. */
export function oldBuilds(root) {
  const packagesDir = path.join(fs.realpathSync(root), "packages");
  // One call of git for all of them.
  const files = new Map(fs.readdirSync(packagesDir).map((name) => [name, []]));
  for (const file of sourceFiles(packagesDir, ":(glob)*/src/**", ":(glob)*/tsup.config.ts")) {
    const slash = file.indexOf("/");
    files.get(file.slice(0, slash))?.push(file.slice(slash + 1));
  }
  return [...files]
    .map(([name, own]) => ({ packageDir: path.join(packagesDir, name), own }))
    .filter(({ packageDir, own }) => isOld(packageDir, own))
    .map(({ packageDir }) => packageDir);
}
