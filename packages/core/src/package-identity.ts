/**
 * Which package a source or declaration file belongs to.
 *
 * Macro identity is (module, export name), and the module of a declaration is
 * the package that declares the file. That package is found from facts about
 * the package, never from how its directory happens to be named:
 *
 * 1. Under `node_modules`, the last `node_modules/<pkg>` segment. npm, pnpm and
 *    yarn all install a package at a path spelled with its name, so the path
 *    there IS the name (pnpm's store puts the real package under
 *    `.pnpm/<id>/node_modules/<pkg>/`, hence the last segment). This also covers
 *    the in-memory programs tests build, which have no files on disk.
 * 2. Otherwise, the `name` of the nearest `package.json` above the file that has
 *    one (a `package.json` without a `name`, such as `{"type":"module"}` in a
 *    build folder, is skipped). This is how a workspace package, or a library's
 *    own source and tests, are identified: remeda's `packages/remeda/src/pipe.ts`
 *    belongs to `remeda`.
 * 3. Otherwise, no package.
 *
 * Until PEP-068 Wave 1 (case study finding F20), rule 2 was "any
 * `/packages/<name>/` segment is `@typesugar/<name>`", which mistook every
 * monorepo package for a typesugar one.
 *
 * File system access goes through `ts.sys`, so this works (returning only rule 1
 * results) where there is no file system, such as the playground.
 */

import * as ts from "typescript";
import { isSyntheticNode } from "./ast-utils.js";
import { declaringFiles } from "./checker-internals.js";

/** A package, and the folder that it is in, with `/` between names. */
interface PackageAt {
  readonly name: string;
  readonly folder: string;
}

/** Directory → the package found from it (`null`: none). */
const packageByDir = new Map<string, PackageAt | null>();

/** Forget cached `package.json` lookups (tests that write fixtures to disk). */
export function clearPackageIdentityCache(): void {
  packageByDir.clear();
  realFolders.clear();
  manifests.clear();
}

/** The package `fileName` belongs to, or `undefined`. See the module comment. */
export function packageNameOfFile(fileName: string): string | undefined {
  return packageOfFile(fileName)?.name;
}

/** Folder → its real path. */
const realFolders = new Map<string, string>();

/** The real path of the folder of the package that `fileName` belongs to. */
export function packageFolderOfFile(fileName: string): string | undefined {
  const folder = packageOfFile(fileName)?.folder;
  if (folder === undefined) return undefined;
  let real = realFolders.get(folder);
  if (real === undefined) {
    const sys = ts.sys as ts.System | undefined;
    real = (sys?.realpath?.(folder) ?? folder).replace(/\\/g, "/");
    realFolders.set(folder, real);
  }
  return real;
}

/** What the `package.json` in a folder says. */
const manifests = new Map<string, { readonly name?: unknown; readonly version?: unknown }>();

function manifestIn(folder: string): { readonly name?: unknown; readonly version?: unknown } {
  let manifest = manifests.get(folder);
  if (!manifest) {
    const text = (ts.sys as ts.System | undefined)?.readFile(`${folder}/package.json`);
    try {
      manifest = (JSON.parse(text ?? "{}") ?? {}) as { name?: unknown };
    } catch {
      manifest = {}; // Unreadable: it says nothing.
    }
    manifests.set(folder, manifest);
  }
  return manifest;
}

/** The version of the package in `folder`. */
export function packageVersionIn(folder: string): string | undefined {
  const { version } = manifestIn(folder);
  return typeof version === "string" ? version : undefined;
}

/**
 * Is `fileName` in a copy of the package `pkg`? Its folder may have another name: npm installs
 * `"old": "npm:pkg@1"` in `node_modules/old`.
 */
export function isFileOfPackage(fileName: string, pkg: string): boolean {
  if (packageNameOfFile(fileName) === pkg) return true;
  const folder = packageFolderOfFile(fileName);
  return folder !== undefined && manifestIn(folder).name === pkg;
}

/** Is `file` inside a `node_modules` folder? */
export function isInNodeModules(file: string): boolean {
  return file.split(/[\\/]/).includes("node_modules");
}

function packageOfFile(fileName: string): PackageAt | undefined {
  const normalized = fileName.replace(/\\/g, "/");

  const nodeModules = [...normalized.matchAll(/\/node_modules\/((?:@[^/]+\/)?[^/]+)/g)].filter(
    (m) => !m[1].startsWith(".")
  );
  const last = nodeModules[nodeModules.length - 1];
  if (last) return { name: last[1], folder: normalized.slice(0, last.index + last[0].length) };

  const slash = normalized.lastIndexOf("/");
  if (slash < 0) return undefined;
  return packageOfDir(normalized.slice(0, slash)) ?? undefined;
}

function packageOfDir(dir: string): PackageAt | null {
  const cached = packageByDir.get(dir);
  if (cached !== undefined) return cached;

  let found: PackageAt | null = null;
  const sys = ts.sys as ts.System | undefined;
  if (sys && dir !== "") {
    const pkgJson = `${dir}/package.json`;
    let name: unknown;
    if (sys.fileExists(pkgJson)) {
      try {
        name = (JSON.parse(sys.readFile(pkgJson) ?? "{}") as { name?: unknown }).name;
      } catch {
        // An unreadable package.json names nothing; keep looking above it.
      }
    }
    if (typeof name === "string" && name !== "") {
      found = { name, folder: dir };
    } else {
      const slash = dir.lastIndexOf("/");
      const parent = slash > 0 ? dir.slice(0, slash) : slash === 0 && dir !== "/" ? "/" : "";
      found = parent && parent !== dir ? packageOfDir(parent) : null;
    }
  }
  packageByDir.set(dir, found);
  return found;
}

/**
 * The declaration an expression refers to, as (module, name): the package that
 * declares it (`packageNameOfFile`) and the name it is declared under, after
 * following import aliases and re-exports through the checker. This is a
 * declaration's identity, the same one macros are registered under, so
 * `import { lazy as l }` and `import * as F` both resolve to
 * ("@typesugar/fusion", "lazy"), and a `lazy` of any other package does not.
 *
 * Returns `undefined` for a macro-generated node (the checker can't be asked
 * about it), for a node the checker has no symbol for, and when the checker
 * throws.
 */
export function declaredExportOf(
  checker: ts.TypeChecker,
  expr: ts.Expression
): { module: string; name: string } | undefined {
  if (isSyntheticNode(expr)) return undefined;
  try {
    const symbol = checker.getSymbolAtLocation(
      ts.isPropertyAccessExpression(expr) ? expr.name : expr
    );
    return symbol && declaredExportOfSymbol(checker, symbol);
  } catch {
    return undefined;
  }
}

/**
 * {@link declaredExportOf}, for a symbol the checker has already found. Whoever looks for some
 * exports says which with `isWanted`: what isn't one needn't be looked for in its file's exports.
 */
export function declaredExportOfSymbol(
  checker: ts.TypeChecker,
  found: ts.Symbol,
  isWanted?: (module: string, name: string) => boolean
): { module: string; name: string } | undefined {
  let symbol = found;
  while (symbol.flags & ts.SymbolFlags.Alias) {
    const next = checker.getAliasedSymbol(symbol);
    if (next === symbol) break;
    symbol = next;
  }
  const file = declaringFiles(symbol).at(0);
  // A script exports nothing.
  if (!file || !ts.isExternalModule(file)) return undefined;
  const module = packageNameOfFile(file.fileName);
  if (!module || isWanted?.(module, symbol.name) === false) return undefined;
  // Only what its file exports is part of a package's identity: a local
  // function that happens to share an export's name (in the same package)
  // is not that export.
  return isExportOfItsFile(checker, symbol, file) ? { module, name: symbol.name } : undefined;
}

function isExportOfItsFile(
  checker: ts.TypeChecker,
  symbol: ts.Symbol,
  file: ts.SourceFile
): boolean {
  const fileSymbol = checker.getSymbolAtLocation(file);
  if (!fileSymbol) return false;
  return checker.getExportsOfModule(fileSymbol).some((e) => {
    let s = e;
    while (s.flags & ts.SymbolFlags.Alias) {
      const next = checker.getAliasedSymbol(s);
      if (next === s) break;
      s = next;
    }
    return s === symbol;
  });
}

/**
 * The package an import specifier names: `@scope/name` for a scoped
 * specifier, the first segment otherwise (`@typesugar/std/syntax/do` →
 * `@typesugar/std`, `lodash/fp` → `lodash`). A relative or absolute specifier
 * names no package and is returned unchanged.
 */
export function packageOfSpecifier(specifier: string): string {
  if (specifier.startsWith(".") || specifier.startsWith("/")) return specifier;
  const parts = specifier.split("/");
  if (specifier.startsWith("@")) return parts.slice(0, 2).join("/");
  return parts[0];
}
