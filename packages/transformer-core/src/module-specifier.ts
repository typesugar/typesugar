/**
 * Which module specifier a file imports another file by, decided by module
 * resolution rather than guessed from paths (PR #116 review).
 *
 * Used for the companion functions of an `@opaque` / `@adt` type: method sugar
 * rewrites `x.map(f)` to `map(x, f)` and must import `map` from a module that
 * really resolves, from the file being transformed, to the file that declares
 * it. Every candidate other than the consumer's own existing import is checked
 * by a round trip through `ts.resolveModuleName` with the program's compiler
 * options and the consumer's resolution mode (ESM or CommonJS), so a
 * specifier is never emitted on the strength of a path pattern alone.
 *
 * Browser-safe: where there is no file system to resolve against (`ts.sys`
 * is missing), the round trips are skipped and callers fall back to what the
 * provider chose.
 */

import * as ts from "typescript";
import {
  importModeOf,
  isLinkedSource,
  isNode10Resolution,
  isProjectSource,
  isSyntheticNode,
  recordCrossFileRead,
  recordProjectRead,
  relativeImportStyleOf,
  sourceSpecifierExtension,
  type RelativeImportStyle,
} from "@typesugar/core";
import { isTypeOnlyBinding } from "./import-resolution.js";

function normalizeSlashes(p: string): string {
  return p.replace(/\\/g, "/");
}

function stripScriptExtension(p: string): string {
  return p.replace(/\.d\.[cm]?ts$/, "").replace(/\.[cm]?[jt]sx?$/, "");
}

function isBareSpecifier(spec: string): boolean {
  return !spec.startsWith(".") && !spec.startsWith("/") && !/^[A-Za-z]:[/\\]/.test(spec);
}

/** The file system module resolution reads, or undefined in a browser. */
function resolutionHost(): ts.ModuleResolutionHost | undefined {
  const sys = (ts as { sys?: ts.System }).sys;
  if (!sys || typeof sys.fileExists !== "function" || typeof sys.readFile !== "function") {
    return undefined;
  }
  return sys;
}

const resolutionCaches = new WeakMap<ts.Program, ts.ModuleResolutionCache>();

function resolutionCacheFor(program: ts.Program, host: ts.ModuleResolutionHost) {
  let cache = resolutionCaches.get(program);
  if (!cache) {
    const sys = host as ts.System;
    cache = ts.createModuleResolutionCache(
      program.getCurrentDirectory(),
      (f) => (sys.useCaseSensitiveFileNames ? f : f.toLowerCase()),
      program.getCompilerOptions()
    );
    resolutionCaches.set(program, cache);
  }
  return cache;
}

/**
 * Does `specifier`, imported from `from`, resolve to `target`? `undefined`
 * when there is nothing to resolve against (no file system).
 */
export function specifierResolvesTo(
  program: ts.Program,
  from: ts.SourceFile,
  specifier: string,
  target: ts.SourceFile
): boolean | undefined {
  if (!resolutionHost()) return undefined;
  const resolved = resolveSpecifier(program, from, specifier);
  if (resolved === undefined) return false;
  return (
    program.getSourceFile(resolved) === target ||
    normalizeSlashes(resolved) === normalizeSlashes(target.fileName)
  );
}

/** The file that `specifier`, imported from `from`, resolves to, if any. */
function resolveSpecifier(
  program: ts.Program,
  from: ts.SourceFile,
  specifier: string
): string | undefined {
  const host = resolutionHost();
  if (!host) return undefined;
  try {
    const options = program.getCompilerOptions();
    const cache = resolutionCacheFor(program, host);
    // A SourceFile made without its module format (a host that passed only a
    // languageVersion to createSourceFile) has none recorded; work it out
    // from the file name and its package.json, as the program would, rather
    // than resolve an ESM file's imports with CommonJS conditions.
    const mode =
      importModeOf(from, options) ??
      ts.getImpliedNodeFormatForFile(
        from.fileName as ts.Path,
        cache.getPackageJsonInfoCache(),
        host,
        options
      );
    return ts.resolveModuleName(specifier, from.fileName, options, host, cache, undefined, mode)
      .resolvedModule?.resolvedFileName;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Packages: the nearest package.json and the subpaths its exports offer
// ---------------------------------------------------------------------------

interface PackageInfo {
  readonly root: string;
  readonly json: {
    name?: unknown;
    exports?: unknown;
    types?: unknown;
    typings?: unknown;
    main?: unknown;
  };
}

/** Per program, so an edited package.json is read again by the next program. */
const packagesByProgram = new WeakMap<ts.Program, Map<string, PackageInfo | null>>();

/** The nearest enclosing directory with a named package.json. */
export function packageOf(program: ts.Program, fileName: string): PackageInfo | undefined {
  const host = resolutionHost();
  if (!host) return undefined;
  let packageByDir = packagesByProgram.get(program);
  if (!packageByDir) {
    packageByDir = new Map();
    packagesByProgram.set(program, packageByDir);
  }
  const seen: string[] = [];
  let dir = normalizeSlashes(fileName).replace(/\/[^/]*$/, "");
  let found: PackageInfo | null = null;
  while (dir) {
    const cached = packageByDir.get(dir);
    if (cached !== undefined) {
      found = cached;
      break;
    }
    seen.push(dir);
    const pj = `${dir}/package.json`;
    if (host.fileExists(pj)) {
      try {
        const json = JSON.parse(host.readFile(pj) ?? "{}") as PackageInfo["json"];
        if (typeof json.name === "string" && json.name.length > 0) {
          found = { root: dir, json };
          break;
        }
      } catch {
        // An unreadable package.json names no package; keep walking up.
      }
    }
    const parent = dir.replace(/\/[^/]*$/, "");
    if (parent === dir || !parent.includes("/")) break;
    dir = parent;
  }
  for (const d of seen) packageByDir.set(d, found);
  return found ?? undefined;
}

/** Every string leaf of an `exports` condition object (`./dist/*.d.ts`, ...). */
function exportTargets(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) exportTargets(v, out);
  else if (value && typeof value === "object") {
    for (const v of Object.values(value)) exportTargets(v, out);
  }
  return out;
}

/**
 * The specifiers `pkg` might expose `fileName` under, most specific first:
 * its `exports` keys (a `./*` pattern expanded against the file's path), then,
 * for a package without `exports`, the bare name and `name/<path>` relative to
 * the package root and to its types/main entry's directory. Candidates only:
 * each is confirmed by {@link specifierResolvesTo} before use.
 */
function packageCandidates(pkg: PackageInfo, fileName: string): string[] {
  const name = pkg.json.name as string;
  const rel = normalizeSlashes(fileName).slice(pkg.root.length + 1);
  const relStem = stripScriptExtension(rel);
  const out: string[] = [];
  const add = (sub: string) => {
    const spec = sub === "" || sub === "." ? name : `${name}/${sub}`;
    if (!out.includes(spec)) out.push(spec);
  };

  let exportsField = pkg.json.exports;
  if (typeof exportsField === "string" || Array.isArray(exportsField)) {
    exportsField = { ".": exportsField };
  } else if (
    exportsField &&
    typeof exportsField === "object" &&
    !Object.keys(exportsField).some((k) => k.startsWith("."))
  ) {
    exportsField = { ".": exportsField }; // a bare conditions object
  }
  if (exportsField && typeof exportsField === "object") {
    const entries = Object.entries(exportsField as Record<string, unknown>);
    const plain = entries.filter(([k]) => k.startsWith(".") && !k.includes("*"));
    const patterns = entries.filter(([k]) => k.startsWith(".") && k.includes("*"));
    for (const [key] of plain) add(key === "." ? "" : key.slice(2));
    for (const [key, value] of patterns) {
      for (const target of exportTargets(value)) {
        const star = target.indexOf("*");
        if (star < 0 || !target.startsWith("./")) continue;
        const prefix = target.slice(2, star);
        const suffixStem = stripScriptExtension(target.slice(star + 1));
        if (!relStem.startsWith(prefix) || !relStem.endsWith(suffixStem)) continue;
        const middle = relStem.slice(prefix.length, relStem.length - suffixStem.length);
        if (middle.length === 0) continue;
        add(key.slice(2).replace("*", middle));
      }
    }
    return out;
  }

  // No exports map: subpaths are file paths.
  add("");
  const bases = [""];
  for (const field of [pkg.json.types, pkg.json.typings, pkg.json.main]) {
    if (typeof field !== "string") continue;
    const dir = normalizeSlashes(field)
      .replace(/^\.\//, "")
      .replace(/\/?[^/]*$/, "");
    if (dir && !bases.includes(`${dir}/`)) bases.push(`${dir}/`);
  }
  for (const base of bases) {
    if (!relStem.startsWith(base)) continue;
    const sub = relStem.slice(base.length);
    add(sub);
    if (sub.endsWith("/index")) add(sub.slice(0, -"/index".length));
  }
  return out;
}

/**
 * A specifier of `target`'s package that resolves, from `from`, to `target`
 * (the subpath its `exports` map gives it, or its file path in a package
 * without one). Undefined when none does, or when `target` is in no package.
 */
export function packageSpecifierResolvingTo(
  program: ts.Program,
  from: ts.SourceFile,
  target: ts.SourceFile
): string | undefined {
  const pkg = packageOf(program, target.fileName);
  if (!pkg) return undefined;
  for (const candidate of packageCandidates(pkg, target.fileName)) {
    if (specifierResolvesTo(program, from, candidate, target)) return candidate;
  }
  return undefined;
}

/** The files of the program that entries of `target`'s package resolve to, from `from`. */
export function packageEntriesFrom(
  program: ts.Program,
  from: ts.SourceFile,
  target: ts.SourceFile
): { readonly specifier: string; readonly file: ts.SourceFile }[] {
  const pkg = packageOf(program, target.fileName);
  if (!pkg) return [];
  return packageCandidates(pkg, target.fileName).flatMap((specifier) => {
    const resolved = resolveSpecifier(program, from, specifier);
    const file = resolved === undefined ? undefined : program.getSourceFile(resolved);
    return file ? [{ specifier, file }] : [];
  });
}

/**
 * Why `from` can't import a declaration file that no specifier was found for:
 *
 * - `node10`: `"moduleResolution": "node10"` doesn't read the `exports` of its package. Another
 *   setting may take other declaration files from it, so whether it would give a specifier can't
 *   be asked about `target`;
 * - `not-installed`: nothing of its package resolves from here;
 * - `other-copy`: the package resolves to another folder than the one `target` is in;
 * - `not-exported`: the package resolves, and gives no entry for `target`;
 * - `no-package`: it is in no package, or in the package of `from`.
 */
export type UnreachableBecause =
  | "node10"
  | "not-installed"
  | "other-copy"
  | "not-exported"
  | "no-package";

export function whyUnreachable(
  program: ts.Program,
  from: ts.SourceFile,
  target: ts.SourceFile
): { readonly because: UnreachableBecause; readonly library: string } {
  const pkg = packageOf(program, target.fileName);
  if (!pkg || pkg.root === packageOf(program, from.fileName)?.root) {
    return { because: "no-package", library: "" };
  }
  const library = pkg.json.name as string;
  if (pkg.json.exports !== undefined && isNode10Resolution(program.getCompilerOptions())) {
    return { because: "node10", library };
  }
  const entries = packageCandidates(pkg, target.fileName).flatMap(
    (specifier) => resolveSpecifier(program, from, specifier) ?? []
  );
  if (entries.length === 0) return { because: "not-installed", library };
  const isOfPackage = (file: string) => normalizeSlashes(file).startsWith(`${pkg.root}/`);
  return { because: entries.some(isOfPackage) ? "not-exported" : "other-copy", library };
}

/** The module that an import or export of `consumer` names, if the checker has its source. */
function moduleOf(checker: ts.TypeChecker, specifier: ts.Expression): ts.SourceFile | undefined {
  try {
    return checker
      .getSymbolAtLocation(specifier)
      ?.declarations?.find((d): d is ts.SourceFile => ts.isSourceFile(d));
  } catch {
    return undefined;
  }
}

/**
 * A specifier that `from` can import `name` by, which `target`, a file of a linked package,
 * exports: a module that `from` loads already, else the package's main entry, else another
 * entry, else a module that `from` only takes types from (which may not be meant to run here).
 * It has to re-export it under its own name, and not only as a type.
 */
function specifierExporting(
  program: ts.Program,
  from: ts.SourceFile,
  target: ts.SourceFile,
  name: string
): string | undefined {
  const checker = program.getTypeChecker();
  const ownExport = (file: ts.SourceFile): ts.Symbol | undefined =>
    checker.getSymbolAtLocation(file)?.exports?.get(ts.escapeLeadingUnderscores(name));
  const meantBy = (symbol: ts.Symbol): ts.Symbol =>
    symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  const targetModule = checker.getSymbolAtLocation(target);
  const declared = targetModule && checker.tryGetMemberInModuleExports(name, targetModule);
  if (!declared) return undefined;
  const wanted = meantBy(declared);

  const isExportedBy = (file: ts.SourceFile, seen: Set<ts.SourceFile>): boolean => {
    if (seen.has(file)) return false;
    seen.add(file);
    recordCrossFileRead(program, file, "seen");
    const own = ownExport(file);
    if (own) return meantBy(own) === wanted && !isTypeOnlyBinding(checker, own);
    return file.statements.some((stmt) => {
      if (!ts.isExportDeclaration(stmt) || stmt.exportClause || stmt.isTypeOnly) return false;
      const module = stmt.moduleSpecifier && moduleOf(checker, stmt.moduleSpecifier);
      return module !== undefined && isExportedBy(module, seen);
    });
  };

  const loaded: ts.StringLiteral[] = [];
  const typesOnly: ts.StringLiteral[] = [];
  for (const stmt of from.statements) {
    if (!ts.isImportDeclaration(stmt) && !ts.isExportDeclaration(stmt)) continue;
    const spec = stmt.moduleSpecifier;
    if (!spec || !ts.isStringLiteral(spec) || isSyntheticNode(spec)) continue;
    const { isTypeOnly } = ts.isImportDeclaration(stmt) ? (stmt.importClause ?? {}) : stmt;
    (isTypeOnly ? typesOnly : loaded).push(spec);
  }
  const exporting = (specifiers: ts.StringLiteral[]): string | undefined =>
    specifiers.find((spec) => {
      const module = moduleOf(checker, spec);
      return module !== undefined && isExportedBy(module, new Set());
    })?.text;
  const pkg = packageOf(program, target.fileName);
  const entry = (): string | undefined => {
    if (!pkg) return undefined;
    const main = pkg.json.name as string;
    const others = packageCandidates(pkg, target.fileName).filter(
      (candidate) => candidate !== main && !typesOnly.some((spec) => spec.text === candidate)
    );
    return [main, ...others].find((candidate) => {
      const fileName = resolveSpecifier(program, from, candidate);
      const file = fileName === undefined ? undefined : program.getSourceFile(fileName);
      return file !== undefined && isExportedBy(file, new Set());
    });
  };
  return exporting(loaded) ?? entry() ?? exporting(typesOnly);
}

// ---------------------------------------------------------------------------
// The specifier a consumer imports a declaring file by
// ---------------------------------------------------------------------------

/** `./x` / `../x` from the directory of `fromFile` to `toPath` (both absolute, `/`-separated). */
function relativeModulePath(fromFile: string, toPath: string): string {
  const from = fromFile.split("/").slice(0, -1);
  const to = toPath.split("/");
  let common = 0;
  while (common < from.length && common < to.length - 1 && from[common] === to[common]) common++;
  const up = from.length - common;
  return (up === 0 ? "./" : "../".repeat(up)) + to.slice(common).join("/");
}

/** A relative specifier from `consumer` to the source file `target`, in `consumer`'s style. */
function relativeSpecifier(
  program: ts.Program,
  consumer: ts.SourceFile,
  target: ts.SourceFile,
  style: RelativeImportStyle
): string {
  const targetPath = normalizeSlashes(target.fileName);
  const extension = sourceSpecifierExtension(targetPath, style, program.getCompilerOptions());
  return (
    relativeModulePath(normalizeSlashes(consumer.fileName), stripScriptExtension(targetPath)) +
    extension
  );
}

/**
 * The module specifier `consumer` should import `name`, a declaration of
 * `declaringFile`, by, in order:
 *
 * 1. `hint`, when it is a bare specifier (what a provider chose, e.g.
 *    `@typesugar/fp/data/option`); for a published `.d.ts` it doesn't resolve
 *    to from here, the package subpath that does is preferred;
 * 2. a specifier `consumer` already imports or re-exports, which the checker
 *    resolves to `declaringFile`;
 * 3. for a file in another package (a published `.d.ts`, or another workspace
 *    package's source): the subpath of that package that resolves to it;
 * 4. for a file of a package that is linked into `node_modules`: a module that
 *    exports `name` from it (`specifierExporting`);
 * 5. for any other source file of the program, and a `.d.ts` that `hint` names itself: a
 *    relative path in `consumer`'s style.
 *
 * Undefined when nothing fits (a file that its package's `exports` leaves out).
 */
export function moduleSpecifierFor(
  program: ts.Program,
  consumer: ts.SourceFile,
  declaringFile: ts.SourceFile,
  name: string,
  hint?: string
): string | undefined {
  const projectSource = isProjectSource(program, declaringFile);

  if (hint && isBareSpecifier(hint)) {
    // A package specifier the provider chose. Used when it resolves to the
    // declaring file from here (or there is nothing to check it against);
    // for a published .d.ts that it doesn't resolve to from here (another
    // resolution mode), the package's own subpath is tried first. A custom
    // provider's explicit choice is otherwise kept (it may name a barrel).
    if (specifierResolvesTo(program, consumer, hint, declaringFile) !== false) return hint;
    if (!projectSource) {
      const viaPackage = packageSpecifierResolvingTo(program, consumer, declaringFile);
      if (viaPackage) return viaPackage;
    }
    return hint;
  }

  const checker = program.getTypeChecker();
  let style: RelativeImportStyle;
  for (const stmt of consumer.statements) {
    if (!ts.isImportDeclaration(stmt) && !ts.isExportDeclaration(stmt)) continue;
    const spec = stmt.moduleSpecifier;
    if (!spec || !ts.isStringLiteral(spec) || isSyntheticNode(spec)) continue;
    if (spec.text.startsWith(".")) style ??= relativeImportStyleOf(spec.text);
    if (moduleOf(checker, spec) === declaringFile) return spec.text;
  }

  const declaringPackage = packageOf(program, declaringFile.fileName);
  const consumerPackage = packageOf(program, consumer.fileName);
  const otherPackage =
    !projectSource ||
    (declaringPackage !== undefined && declaringPackage.root !== consumerPackage?.root);
  if (otherPackage) {
    const viaPackage = packageSpecifierResolvingTo(program, consumer, declaringFile);
    if (viaPackage) return viaPackage;
    if (isLinkedSource(program, declaringFile)) {
      return specifierExporting(program, consumer, declaringFile, name);
    }
  }

  if (projectSource) return relativeSpecifier(program, consumer, declaringFile, style);
  if (hint !== declaringFile.fileName) return undefined;
  recordProjectRead(); // Any file can have the import that leads to it, and lose it.
  // A `.d.ts` is imported by its JavaScript file, never as TypeScript.
  return relativeSpecifier(program, consumer, declaringFile, style === ".ts" ? ".js" : style);
}
