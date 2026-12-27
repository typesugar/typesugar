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
  collectedFrom,
  fileImported,
  fileRead,
  getOrCreateWeak,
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
  return isFileAt(program, target, resolved);
}

const isFileAt = (program: ts.Program, file: ts.SourceFile, fileName: string): boolean =>
  fileRead(program, fileName) === file ||
  normalizeSlashes(fileName) === normalizeSlashes(file.fileName);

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
    const mode = resolutionModeOf(program, from, host);
    return ts.resolveModuleName(specifier, from.fileName, options, host, cache, undefined, mode)
      .resolvedModule?.resolvedFileName;
  } catch {
    return undefined;
  }
}

/**
 * Do the imports of `from` have the conditions of an ES module, or of CommonJS? A SourceFile made
 * without its module format (a host that passed only a languageVersion to createSourceFile) has
 * none recorded; it is worked out from the file name and its package.json, as the program would,
 * rather than resolve an ESM file's imports with CommonJS conditions.
 */
function resolutionModeOf(
  program: ts.Program,
  from: ts.SourceFile,
  host: ts.ModuleResolutionHost
): ts.ResolutionMode {
  const options = program.getCompilerOptions();
  const packages = resolutionCacheFor(program, host).getPackageJsonInfoCache();
  return (
    importModeOf(from, options) ??
    ts.getImpliedNodeFormatForFile(from.fileName as ts.Path, packages, host, options)
  );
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

/** The name that a package is imported by: `money` for `@types/money`, which only has its types. */
function importNameOf({ json }: PackageInfo): string {
  const name = json.name as string;
  if (!name.startsWith("@types/")) return name;
  const typed = name.slice("@types/".length);
  return typed.includes("__") ? `@${typed.replace("__", "/")}` : typed;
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
  const name = importNameOf(pkg);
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

/** The specifiers that `target`'s package may offer it by, and the file each leads to from `from`. */
function* entriesFrom(
  program: ts.Program,
  from: ts.SourceFile,
  target: ts.SourceFile
): Generator<{ readonly specifier: string; readonly fileName: string }> {
  const pkg = packageOf(program, target.fileName);
  if (!pkg) return;
  for (const specifier of packageCandidates(pkg, target.fileName)) {
    const fileName = resolveSpecifier(program, from, specifier);
    if (fileName !== undefined) yield { specifier, fileName };
  }
}

/**
 * A specifier of `target`'s package that resolves, from `from`, to `target`
 * (the subpath its `exports` map gives it, or its file path in a package
 * without one). Undefined when none does, or when `target` is in no package.
 */
function packageSpecifierResolvingTo(
  program: ts.Program,
  from: ts.SourceFile,
  target: ts.SourceFile
): string | undefined {
  for (const { specifier, fileName } of entriesFrom(program, from, target)) {
    if (isFileAt(program, target, fileName)) return specifier;
  }
  return undefined;
}

/**
 * Why `from` can't import a function of `target`, which {@link moduleSpecifierFor} found no
 * specifier for:
 *
 * - `node10`: `"moduleResolution": "node10"` doesn't read the `exports` of its package. Another
 *   setting may take other declaration files from it, so whether it would give a specifier can't
 *   be asked about `target`;
 * - `not-installed`: `from` finds no package of that name;
 * - `other-copy`: the one that it finds is in another folder than `target`, `installed`;
 * - `not-for-format`: the `exports` have nothing for the module format of `from`;
 * - `not-exported`: no entry that the program read exports the function;
 * - `no-package`: `target` is in no package, or in the package of `from`.
 */
export type Unreachable =
  | { readonly because: "no-package" }
  | {
      readonly because: "node10" | "not-installed" | "not-exported";
      readonly library: string;
    }
  | {
      readonly because: "not-for-format";
      readonly library: string;
      readonly isCommonJS: boolean;
    }
  | {
      readonly because: "other-copy";
      readonly library: string;
      readonly root: string;
      readonly installed: string;
    };

export function whyUnreachable(
  program: ts.Program,
  from: ts.SourceFile,
  target: ts.SourceFile
): Unreachable {
  const host = resolutionHost();
  const pkg = packageOf(program, target.fileName);
  if (!host || !pkg || pkg.root === packageOf(program, from.fileName)?.root) {
    return { because: "no-package" };
  }
  const { root } = pkg;
  const library = importNameOf(pkg);
  if (pkg.json.exports !== undefined && isNode10Resolution(program.getCompilerOptions())) {
    return { because: "node10", library };
  }
  const found = [...entriesFrom(program, from, target)].map((entry) => entry.fileName);
  if (found.some((file) => normalizeSlashes(file).startsWith(`${root}/`))) {
    return { because: "not-exported", library };
  }
  const installed =
    installedIn(host, from.fileName, pkg.json.name as string) ??
    (found.length > 0 ? packageOf(program, found[0]!)?.root : undefined);
  if (installed === undefined) return { because: "not-installed", library };
  if (installed !== root) return { because: "other-copy", library, root, installed };
  // It is this one, and none of its entries resolved: there is none for the file, or for the format.
  if (packageCandidates(pkg, target.fileName).length === 0) {
    return { because: "not-exported", library };
  }
  const isCommonJS = resolutionModeOf(program, from, host) === ts.ModuleKind.CommonJS;
  return { because: "not-for-format", library, isCommonJS };
}

/** The folder of the package `name` that an import in the file `from` finds, by its real path. */
function installedIn(
  host: ts.ModuleResolutionHost,
  from: string,
  name: string
): string | undefined {
  let dir = normalizeSlashes(from);
  while (dir.includes("/")) {
    dir = dir.slice(0, dir.lastIndexOf("/"));
    const folder = `${dir}/node_modules/${name}`;
    if (!host.fileExists(`${folder}/package.json`)) continue;
    return normalizeSlashes(host.realpath?.(folder) ?? folder);
  }
  return undefined;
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
 * A specifier that `from` can import `name` by, which `target`, a file of another package,
 * exports: a module that `from` loads already, else the package's main entry, else another
 * entry, else a module that `from` only takes types from (which may not be meant to run here),
 * else one that another file of the project has a name of its own for (`"cash": "npm:money@1"`).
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
  const isExportedFrom = (specifier: string): boolean => {
    const file = fileRead(program, resolveSpecifier(program, from, specifier) ?? "");
    return file !== undefined && isExportedBy(file, new Set());
  };
  const entry = (): string | undefined => {
    const pkg = packageOf(program, target.fileName);
    if (!pkg) return undefined;
    const main = importNameOf(pkg);
    const others = packageCandidates(pkg, target.fileName).filter(
      (candidate) => candidate !== main && !typesOnly.some((spec) => spec.text === candidate)
    );
    return [main, ...others].find(isExportedFrom);
  };
  const named = (): string | undefined => {
    recordProjectRead(); // Any file can have the import, and lose it.
    const root = packageOf(program, target.fileName)?.root;
    for (const [specifier, files] of packageImportsIn(program)) {
      for (const file of files) {
        if (packageOf(program, file.fileName)?.root !== root) continue;
        // Without a file system, what it leads to from the other file is all there is to go by.
        const isExported = resolutionHost()
          ? isExportedFrom(specifier)
          : isExportedBy(file, new Set());
        if (isExported) return specifier;
      }
    }
    return undefined;
  };
  return exporting(loaded) ?? entry() ?? exporting(typesOnly) ?? named();
}

const packageImportsByProgram = new WeakMap<
  ts.Program,
  ReadonlyMap<string, ReadonlySet<ts.SourceFile>>
>();

/** The specifiers that the project's files import packages by, and the declaration files they lead to. */
function packageImportsIn(program: ts.Program): ReadonlyMap<string, ReadonlySet<ts.SourceFile>> {
  return getOrCreateWeak(packageImportsByProgram, program, () => {
    const found = new Map<string, Set<ts.SourceFile>>();
    for (const file of program.getSourceFiles()) {
      if (!isProjectSource(program, file)) continue;
      for (const specifier of collectedFrom(file).imports ?? []) {
        if (!isBareSpecifier(specifier.text)) continue;
        const target = fileImported(program, file, specifier);
        if (!target?.isDeclarationFile) continue;
        const files = found.get(specifier.text) ?? new Set();
        found.set(specifier.text, files.add(target));
      }
    }
    return found;
  });
}

const reachedByPathByProgram = new WeakMap<ts.Program, ReadonlySet<ts.SourceFile>>();

/**
 * The declaration files that relative imports lead to from the project's sources: a hand-written
 * `types.d.ts` beside its JavaScript, or what a referenced project was built to. Not those that
 * only `paths` lead to: they may describe JavaScript that is somewhere else.
 */
function reachedByPath(program: ts.Program): ReadonlySet<ts.SourceFile> {
  return getOrCreateWeak(reachedByPathByProgram, program, () => {
    const reached = new Set<ts.SourceFile>();
    const stack = program.getSourceFiles().filter((file) => isProjectSource(program, file));
    while (stack.length > 0) {
      const file = stack.pop()!;
      for (const specifier of collectedFrom(file).imports ?? []) {
        if (!specifier.text.startsWith(".")) continue;
        const target = fileImported(program, file, specifier);
        if (!target?.isDeclarationFile || reached.has(target)) continue;
        reached.add(target);
        stack.push(target);
      }
    }
    return reached;
  });
}

/** Is `target` in a `node_modules` that `from` isn't in? No path leads there once `from` is built elsewhere. */
function isInstalledApart(from: ts.SourceFile, target: ts.SourceFile): boolean {
  const folder = /^.*\/node_modules\//.exec(normalizeSlashes(target.fileName))?.[0];
  return folder !== undefined && !normalizeSlashes(from.fileName).startsWith(folder);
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
 * 1. `chosen`, the package specifier that a provider of its own gives the type (it may name a
 *    barrel); for a published `.d.ts` it doesn't resolve to from here, the package subpath that
 *    does is preferred;
 * 2. a specifier `consumer` already imports or re-exports, which the checker
 *    resolves to `declaringFile`;
 * 3. for a file in another package (a published `.d.ts`, or another workspace
 *    package's source): the subpath of that package that resolves to it;
 * 4. for a published `.d.ts`, and a source of a package that is linked into `node_modules`: a
 *    module that exports `name` from it (`specifierExporting`). For a `.d.ts` of a package without
 *    `exports` this comes before 3: a path in it needn't have JavaScript where it has types;
 * 5. for any other source file of the program, and a `.d.ts` that the project's own relative
 *    imports lead to: a relative path in `consumer`'s style.
 *
 * Undefined when nothing fits; {@link whyUnreachable} says why. It is asked for the one file and
 * the one function: what a package name leads to, and which entries there are, can be otherwise for
 * the next file of the project.
 */
export function moduleSpecifierFor(
  program: ts.Program,
  consumer: ts.SourceFile,
  declaringFile: ts.SourceFile,
  name: string,
  chosen?: string
): string | undefined {
  const projectSource = isProjectSource(program, declaringFile);

  if (chosen && isBareSpecifier(chosen)) {
    if (specifierResolvesTo(program, consumer, chosen, declaringFile) !== false) return chosen;
    if (projectSource) return chosen;
    return packageSpecifierResolvingTo(program, consumer, declaringFile) ?? chosen;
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
    const isLinked = isLinkedSource(program, declaringFile);
    const own = () => packageSpecifierResolvingTo(program, consumer, declaringFile);
    const exporting = () =>
      isLinked || !projectSource
        ? specifierExporting(program, consumer, declaringFile, name)
        : undefined;
    const isByPath = !projectSource && declaringPackage?.json.exports === undefined;
    const found = isByPath ? (exporting() ?? own()) : (own() ?? exporting());
    if (found || isLinked) return found;
  }

  if (projectSource) return relativeSpecifier(program, consumer, declaringFile, style);
  recordProjectRead(); // Any file can have the import that leads to it, and lose it.
  if (!reachedByPath(program).has(declaringFile) || isInstalledApart(consumer, declaringFile)) {
    return undefined;
  }
  // A `.d.ts` is imported by its JavaScript file, never as TypeScript.
  return relativeSpecifier(program, consumer, declaringFile, style === ".ts" ? ".js" : style);
}
