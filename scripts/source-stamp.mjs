/**
 * Whether a package's `dist` was built from the sources that are there now.
 *
 * `build-cached.mjs` leaves a hash of the package's sources in its `dist`. By content, because a checkout sets the file
 * times. A build in CI leaves none, and neither does `--watch`: those builds aren't checked.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const packagesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../packages");
const stampFile = (packageDir) => path.join(packageDir, "dist/.source-stamp");

/** Tests are beside the sources in some packages, and no build reads them. */
const isTest = (file) => /(^|[\\/])__tests__[\\/]|\.test\.ts$/.test(file);

/** The hash of a package's sources, or undefined for a package that has no `src`. */
export function sourceStamp(packageDir) {
  const src = path.join(packageDir, "src");
  if (!fs.existsSync(src)) return undefined;
  const files = fs
    .readdirSync(src, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(packageDir, path.join(entry.parentPath, entry.name)))
    .filter((file) => !isTest(file));
  const hash = createHash("sha256");
  if (fs.existsSync(path.join(packageDir, "tsup.config.ts"))) files.push("tsup.config.ts");
  for (const file of files.sort()) {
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

/** The folder names of the packages whose sources changed since their build. */
export function oldBuilds() {
  return fs.readdirSync(packagesDir).filter((name) => {
    const packageDir = path.join(packagesDir, name);
    const file = stampFile(packageDir);
    return fs.existsSync(file) && fs.readFileSync(file, "utf-8") !== sourceStamp(packageDir);
  });
}
