/**
 * Copy the packages a playground function needs into its `node_modules`.
 *
 * On Vercel a prebuilt function sees only its own directory. The compiler and
 * the language service read real files at request time (TypeScript's lib.*.d.ts,
 * each package's .d.ts, the macro entries of the packages the user's code
 * imports), so bundling the JavaScript alone is not enough.
 */

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync } from "fs";
import { basename, dirname, join, relative, sep } from "path";

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

/** Editor and build tooling: published, but nothing playground code can import. */
const TOOLING = new Set([
  "@typesugar/eslint-plugin",
  "@typesugar/lsp-common",
  "@typesugar/ts-plugin",
  "unplugin-typesugar",
]);

/** Directories of the workspace packages that playground code can import. */
function playgroundPackageDirs(root) {
  return readdirSync(join(root, "packages"))
    .map((d) => join(root, "packages", d))
    .filter((dir) => {
      const manifest = join(dir, "package.json");
      if (!existsSync(manifest)) return false;
      const { name, private: isPrivate } = readJson(manifest);
      return !isPrivate && !TOOLING.has(name);
    });
}

/** The installed directory of `name` as seen from `fromDir`, or undefined. */
function resolvePackageDir(name, fromDir) {
  for (let dir = fromDir; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    if (dirname(dir) === dir) return undefined;
  }
}

/** What a package needs at run time or for its types; not sources, tests or maps. */
function copyPackage(from, to) {
  const isWorkspace = !from.split(sep).includes("node_modules");
  mkdirSync(to, { recursive: true });
  cpSync(from, to, {
    recursive: true,
    dereference: true,
    filter(file) {
      const parts = relative(from, file).split(sep);
      if (parts[0] === "") return true;
      if (parts.includes("node_modules") || parts[0].startsWith(".")) return false;
      if (isWorkspace && ["src", "tests", "test", "examples"].includes(parts[0])) return false;
      return !/\.(map|tsbuildinfo)$/.test(basename(file));
    },
  });
}

/**
 * Fill `<funcDir>/node_modules` with the playground's packages, the `extra`
 * ones, and everything they depend on. A package is placed at the top level;
 * a second version of one goes under the package that needs it.
 *
 * Optional peers stay out, also when they are installed here for a package's
 * own tests: one that playground code needs is named in `extra`.
 */
export function copyFunctionPackages(root, funcDir, extra) {
  const top = join(funcDir, "node_modules");
  const topSource = new Map();
  const queue = [
    ...playgroundPackageDirs(root).map((dir) => ({
      dir,
      name: readJson(join(dir, "package.json")).name,
    })),
    ...extra.map((name) => ({ dir: resolvePackageDir(name, root), name })),
  ];

  while (queue.length > 0) {
    const { dir, name, parent } = queue.shift();
    if (!dir) throw new Error(`cannot find package "${name}" to ship with ${basename(funcDir)}`);
    let target = join(top, name);
    if (!topSource.has(name)) topSource.set(name, dir);
    else if (topSource.get(name) === dir) continue;
    else target = join(parent, "node_modules", name);
    if (existsSync(target)) continue;
    copyPackage(dir, target);

    const {
      dependencies = {},
      peerDependencies = {},
      peerDependenciesMeta = {},
    } = readJson(join(dir, "package.json"));
    for (const dep of Object.keys(dependencies)) {
      queue.push({ dir: resolvePackageDir(dep, dir), name: dep, parent: target });
    }
    for (const peer of Object.keys(peerDependencies)) {
      if (peerDependenciesMeta[peer]?.optional) continue;
      queue.push({ dir: resolvePackageDir(peer, dir), name: peer, parent: target });
    }
  }
}
