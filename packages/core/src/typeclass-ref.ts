/**
 * Typeclass identity (PEP-060 item 13).
 *
 * Inside a program, a typeclass is the declaration a reference to it resolves
 * to through the checker: imports, renamed imports (`Eq as Equal`) and type
 * aliases that forward to another type (`typesugar`'s
 * `type Ord<A> = import("@typesugar/std").Ord<A>`) are followed, and the
 * result is compared by symbol. Two typeclasses that share a name but are
 * declared in different modules are different typeclasses; one reached
 * through a re-export is the same one. Never decided by a name (CLAUDE.md
 * "Deciding what a type is: by identity, not by name").
 *
 * Outside a program (the built-in seeds, a host without module resolution
 * such as the playground) a typeclass is named by `(module, name)`: the
 * package that declares it and its declared name.
 *
 * @packageDocumentation
 */

import * as ts from "typescript";
import { declaringFiles } from "./checker-internals.js";
import { importModeOf } from "./import-mode.js";

/**
 * A typeclass. `symbol` is its declaration ({@link followTypeclassSymbol});
 * `name` is what messages call it ({@link typeclassKeyName}); `module`, for a
 * reference with no declaration, is the package that declares it.
 *
 * A reference without a `symbol` matches by `(module, name)` when both sides
 * name a module, else by name. Only references made where the checker has no
 * declaration lack one: a syntax marker or typeclass imported in a host that
 * can't resolve the module (the playground), the built-in seeds, derivation
 * strategies' `(module, name)` keys, and a name the checker resolves to no
 * type (which keeps its spelling and no module).
 */
export interface TypeclassRef {
  readonly name: string;
  readonly symbol?: ts.Symbol;
  readonly module?: string;
}

/**
 * Whether `a` and `b` are the same typeclass (see {@link TypeclassRef}): by
 * declaration when both have one ({@link sameTypeclassDeclaration}); a
 * reference with a module against one with a declaration by that
 * declaration's module and name; a reference with neither by name.
 */
export function sameTypeclassRef(a: TypeclassRef, b: TypeclassRef): boolean {
  if (a.symbol && b.symbol) return sameTypeclassDeclaration(a.symbol, b.symbol);
  if (a.name !== b.name) return false;
  const ma = a.module ?? (a.symbol && b.module ? typeclassModuleOf(a.symbol) : undefined);
  const mb = b.module ?? (b.symbol && a.module ? typeclassModuleOf(b.symbol) : undefined);
  return !ma || !mb || ma === mb;
}

/**
 * Whether two declarations are one typeclass: the same symbol, or the two
 * halves of one package's dual build. A package that ships ESM and CommonJS
 * types (`index.d.ts` and `index.d.cts`) declares each typeclass twice, and a
 * program with both an ESM and a CommonJS consumer loads both; they are the
 * same typeclass when both are declared in that package's declaration files,
 * one CommonJS (`.d.cts`) and one not, under the same name. Two same-named
 * declarations of one format stay distinct, as do any outside a package.
 */
export function sameTypeclassDeclaration(a: ts.Symbol, b: ts.Symbol): boolean {
  if (a === b) return true;
  if (a.name !== b.name) return false;
  const fa = declarationFileOf(a);
  const fb = declarationFileOf(b);
  if (!fa || !fb || isCommonJsDeclarationFile(fa) === isCommonJsDeclarationFile(fb)) return false;
  const pa = packageNameOfSourceFile(fa);
  return pa !== undefined && pa === packageNameOfSourceFile(fb);
}

/** The declaration file every declaration of `symbol` is in, if there is one. */
function declarationFileOf(symbol: ts.Symbol): ts.SourceFile | undefined {
  const files = new Set((symbol.declarations ?? []).map((d) => d.getSourceFile()));
  if (files.size !== 1) return undefined;
  const [file] = files;
  return file.isDeclarationFile ? file : undefined;
}

function isCommonJsDeclarationFile(file: ts.SourceFile): boolean {
  return /\.d\.cts$/.test(file.fileName);
}

/**
 * A set of typeclasses compared as {@link sameTypeclassRef}: by declaration,
 * or by `(module, name)` for a reference with none. Iterates in insertion
 * order.
 */
export class TypeclassRefSet implements Iterable<TypeclassRef> {
  private readonly refs: TypeclassRef[] = [];

  constructor(refs: Iterable<TypeclassRef> = []) {
    for (const r of refs) this.add(r);
  }

  /** Add `ref`, unless the same typeclass is already in the set. */
  add(ref: TypeclassRef): this {
    if (!this.has(ref)) this.refs.push(ref);
    return this;
  }

  has(ref: TypeclassRef): boolean {
    return this.refs.some((r) => sameTypeclassRef(r, ref));
  }

  get size(): number {
    return this.refs.length;
  }

  [Symbol.iterator](): Iterator<TypeclassRef> {
    return this.refs[Symbol.iterator]();
  }
}

/**
 * The typeclass a symbol denotes: an import alias is followed to its target,
 * and a type alias that forwards to another named type
 * (`type Clone<A> = std.Clone<A>`) to that type. Undefined when the symbol is
 * not a type. Throws when the checker does (callers warn and degrade).
 */
export function followTypeclassSymbol(
  checker: ts.TypeChecker,
  symbol: ts.Symbol | undefined
): ts.Symbol | undefined {
  let sym = symbol;
  if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
  if (!sym || !(sym.flags & ts.SymbolFlags.Type)) return undefined;
  // `type Clone<A> = std.Clone<A>` → std's `Clone` (bounded: aliases of aliases).
  for (let i = 0; i < 8 && sym.flags & ts.SymbolFlags.TypeAlias; i++) {
    const t = checker.getDeclaredTypeOfSymbol(sym);
    const next: ts.Symbol | undefined =
      t.aliasSymbol && t.aliasSymbol !== sym ? t.aliasSymbol : t.symbol;
    const named = ts.SymbolFlags.Interface | ts.SymbolFlags.Class | ts.SymbolFlags.TypeAlias;
    if (!next || next === sym || !(next.flags & named)) break;
    sym = next;
  }
  return sym;
}

/**
 * The typeclass an import names when the host can't resolve the module (the
 * playground's in-memory host has no packages): `import type { Eq } from
 * "@typesugar/std"` names `("@typesugar/std", "Eq")`, by the import, not by
 * the spelling at the use. `start` is the symbol a name resolved to in scope;
 * undefined unless it is a named import binding (`import { Eq }`, not a
 * default or namespace import) whose module didn't resolve, from a package
 * specifier (a relative one names no package). The module is the package name, without a
 * subpath (`@typesugar/std/typeclasses` is `@typesugar/std`), as
 * {@link typeclassModuleOf} names a declaration's module; an import from the
 * `typesugar` umbrella names std's typeclass ({@link typeclassPackageOfSpecifier}).
 */
export function unresolvedImportRef(
  checker: ts.TypeChecker,
  start: ts.Symbol | undefined
): TypeclassRef | undefined {
  if (!start || !(start.flags & ts.SymbolFlags.Alias)) return undefined;
  const target = checker.getAliasedSymbol(start);
  // An alias whose module resolved has a real target; an unresolved one ends
  // at the checker's `unknown` symbol, which declares nothing.
  if (target.declarations?.length) return undefined;
  const decl = start.declarations?.[0];
  if (!decl || !ts.isImportSpecifier(decl)) return undefined;
  const spec = decl.parent.parent.parent.moduleSpecifier;
  if (!ts.isStringLiteral(spec)) return undefined;
  const module = typeclassPackageOfSpecifier(spec.text);
  return module ? { name: (decl.propertyName ?? decl.name).text, module } : undefined;
}

/**
 * The package that declares a typeclass imported from `specifier` when the
 * host can't resolve it: the specifier's package, except that the `typesugar`
 * umbrella and `@typesugar/derive` declare no typeclasses of their own. Every
 * typeclass they export is an alias of `@typesugar/std`'s (`type Eq<A> =
 * import("@typesugar/std").Eq<A>` beside the derive markers), which a
 * resolving host follows to std's declaration; this gives the same answer
 * without the declaration. `@typesugar/fp` is not mapped: it declares
 * typeclasses of its own beside the ones it re-exports from std, and without
 * its declarations nothing says which a name is.
 */
export function typeclassPackageOfSpecifier(specifier: string): string | undefined {
  const module = packageNameOfSpecifier(specifier);
  return module === "typesugar" || module === "@typesugar/derive" ? "@typesugar/std" : module;
}

/**
 * The package a bare module specifier names (`@typesugar/std` for
 * `@typesugar/std/typeclasses`); undefined for a relative or absolute one.
 */
export function packageNameOfSpecifier(specifier: string): string | undefined {
  return /^((?:@[^/.][^/]*\/)?[^/.@][^/]*)(?:\/.*)?$/.exec(specifier)?.[1];
}

/**
 * The name a typeclass is keyed by in messages and generated names, for the
 * typeclass {@link followTypeclassSymbol} resolved from `start`: its
 * declaration's own name, except when a `.d.ts` bundler renamed the
 * declaration to avoid a clash and re-exported it under the real name.
 * @typesugar/sql's dist declares `interface Read$1<A>` and exports
 * `Read$1 as Read` (its legacy `meta.ts` also declares a `Read`). The renamed
 * name is recognised only through the export specifier on the alias chain
 * from `start` that really is this declaration (`Read$1 as Read`, in a
 * declaration file), not by the spelling alone.
 */
export function typeclassKeyName(
  checker: ts.TypeChecker,
  start: ts.Symbol | undefined,
  resolved: ts.Symbol
): string {
  const own = resolved.name;
  const renamed = /^(.+)\$\d+$/.exec(own);
  if (!renamed) return own;
  const files = declaringFiles(resolved);
  if (files.length === 0 || !files.every((f) => f.isDeclarationFile)) return own;
  let sym = start;
  for (let i = 0; i < 16 && sym && sym.flags & ts.SymbolFlags.Alias; i++) {
    for (const d of sym.declarations ?? []) {
      if (
        ts.isExportSpecifier(d) &&
        d.getSourceFile().isDeclarationFile &&
        d.propertyName &&
        ts.isIdentifier(d.propertyName) &&
        d.propertyName.text === own &&
        ts.isIdentifier(d.name) &&
        d.name.text === renamed[1]
      ) {
        return renamed[1];
      }
    }
    sym = checker.getImmediateAliasedSymbol(sym);
  }
  return own;
}

/**
 * Whether every declaration of `symbol` is in a default lib file
 * ({@link isDefaultLibFile}): a global that a name in scope falls through
 * to, never a typeclass. A name that resolves only to one (lib.dom's
 * `Range`) counts as unresolved.
 */
export function isDeclaredOnlyInDefaultLib(symbol: ts.Symbol): boolean {
  const files = declaringFiles(symbol);
  return files.length > 0 && files.every(isDefaultLibFile);
}

/**
 * A TypeScript lib file (`lib.dom.d.ts`, `lib.es5.d.ts`, …). TypeScript 5
 * marks them `no-default-lib`; TypeScript 6 dropped that directive, so a lib
 * file is also recognised as what it is: a global declaration script (no
 * imports or exports) named `lib.<name>.d.ts`. The program isn't at hand
 * here (`program.isSourceFileDefaultLibrary` only knows the root lib file
 * anyway), and in the playground there is no lib directory to compare with.
 */
export function isDefaultLibFile(sf: ts.SourceFile): boolean {
  if (sf.hasNoDefaultLib) return true;
  if (!sf.isDeclarationFile || ts.isExternalModule(sf)) return false;
  return /(?:^|[\\/])lib(?:\.[\w-]+)*\.d\.ts$/.test(sf.fileName);
}

/** `{ name, symbol }` for a symbol followed from `start`, or undefined when it is not a type. */
export function typeclassRefOfSymbol(
  checker: ts.TypeChecker,
  start: ts.Symbol | undefined
): TypeclassRef | undefined {
  const tc = followTypeclassSymbol(checker, start);
  return tc ? { name: typeclassKeyName(checker, start, tc), symbol: tc } : undefined;
}

/**
 * What reading a package.json needs: the program's compiler host, or the
 * file-system calls it uses.
 */
export interface PackageJsonHost {
  fileExists(fileName: string): boolean;
  readFile(fileName: string): string | undefined;
}

/**
 * Each source file's package name (null: none), keyed by the SourceFile, so
 * it lives exactly as long as the file. Only strings are kept: a SourceFile
 * outlives its program wherever something keeps one of its nodes (the
 * resolution scope keeps import declarations), and a link from it to the
 * host would keep the host, and through it a whole pipeline, alive.
 */
const sourceFilePackageNames = new WeakMap<ts.SourceFile, string | null>();
/** Files whose name was read through their own program's host. */
const readThroughProgramHost = new WeakSet<ts.SourceFile>();

/**
 * Read the package.json files of `program`'s source files through `host`, the
 * host the program was created with (a virtual or in-memory host sees files
 * the disk doesn't). Call it where a program is created. A file of a program
 * that wasn't registered is read through `ts.sys`, when there is one. Files
 * this program shares with an earlier registered one keep their name; new
 * SourceFiles (a rebuilt program's changed files) are read again.
 */
export function registerProgramHost(program: ts.Program, host: PackageJsonHost): void {
  programHosts.set(program, host);
  const dirs = new Map<string, PackageJson | undefined>();
  for (const sf of program.getSourceFiles()) {
    if (readThroughProgramHost.has(sf)) continue;
    sourceFilePackageNames.set(sf, readPackageName(sf, host, dirs) ?? null);
    readThroughProgramHost.add(sf);
  }
}

/**
 * The host each registered program was created with. Keyed by the program, so
 * the entry lives exactly as long as the program (which holds its host
 * anyway); never by a SourceFile, which can outlive its program.
 */
const programHosts = new WeakMap<ts.Program, PackageJsonHost>();

/** The host `program` was {@link registerProgramHost registered} with. */
export function hostOfProgram(program: ts.Program): PackageJsonHost | undefined {
  return programHosts.get(program);
}

/** What resolving a module specifier may use beyond reading files. */
type ResolvingHost = PackageJsonHost &
  Partial<Pick<ts.CompilerHost, "resolveModuleNames" | "directoryExists" | "realpath">>;

/**
 * The file `specifier`, imported from `from`, resolves to in `program`,
 * resolved the way the program resolves its own imports: through the host it
 * was created with ({@link registerProgramHost}), including that host's own
 * `resolveModuleNames` (a virtual or in-memory host resolves files the disk
 * doesn't have), with the program's compiler options and `from`'s module
 * format. A program that wasn't registered resolves through `ts.sys`, when
 * there is one (not in a browser). Undefined when the specifier doesn't
 * resolve, or resolves to a file outside the program.
 */
export function resolveModuleInProgram(
  program: ts.Program,
  specifier: string,
  from: ts.SourceFile
): ts.SourceFile | undefined {
  const resolved = resolveModuleFileName(program, specifier, from);
  return resolved ? program.getSourceFile(resolved) : undefined;
}

/**
 * The file `specifier` resolves to from `from`, in the program or not: as
 * {@link resolveModuleInProgram}, for a module the project could import but
 * doesn't yet. Undefined also when there is no host to resolve through.
 */
export function resolveModuleFileName(
  program: ts.Program,
  specifier: string,
  from: ts.SourceFile
): string | undefined {
  const sys = ts.sys as ts.System | undefined;
  const host: ResolvingHost | undefined =
    programHosts.get(program) ?? (typeof sys?.fileExists === "function" ? sys : undefined);
  if (!host) return undefined;
  const options = program.getCompilerOptions();
  let resolved: string | undefined;
  if (typeof host.resolveModuleNames === "function") {
    resolved = host.resolveModuleNames(
      [specifier],
      from.fileName,
      undefined,
      undefined,
      options,
      from
    )[0]?.resolvedFileName;
  } else {
    resolved = ts.resolveModuleName(
      specifier,
      from.fileName,
      options,
      host,
      undefined,
      undefined,
      importModeOf(from, options)
    ).resolvedModule?.resolvedFileName;
  }
  return resolved;
}

/**
 * The package a source file belongs to: the `name` of the nearest package.json
 * at or above it, read through its program's host (see
 * {@link registerProgramHost}); else, with no package.json to read (a host
 * with no file system, such as the playground), the package directory its
 * path names under the last `node_modules`. Undefined outside any package.
 */
export function packageNameOfSourceFile(sf: ts.SourceFile): string | undefined {
  const cached = sourceFilePackageNames.get(sf);
  if (cached !== undefined) return cached ?? undefined;
  // `ts.sys` is undefined in a browser build of TypeScript (the playground).
  const sys = ts.sys as ts.System | undefined;
  const name = readPackageName(sf, typeof sys?.fileExists === "function" ? sys : undefined);
  sourceFilePackageNames.set(sf, name ?? null);
  return name;
}

function readPackageName(
  sf: ts.SourceFile,
  host: PackageJsonHost | undefined,
  dirs?: Map<string, PackageJson | undefined>
): string | undefined {
  const name = host && packageJsonAt(directoryOf(sf), host, dirs)?.name;
  return name ?? nodeModulesPackageOf(sf.fileName.replace(/\\/g, "/"));
}

function directoryOf({ fileName }: ts.SourceFile): string {
  const file = fileName.replace(/\\/g, "/");
  return file.slice(0, file.lastIndexOf("/"));
}

/** `@scope/pkg` or `pkg` from the path segment after the last `node_modules`. */
function nodeModulesPackageOf(fileName: string): string | undefined {
  const m = /\/node_modules\/((?:@[^/]+\/)?[^/]+)\/(?!.*\/node_modules\/)/.exec(fileName);
  return m?.[1];
}

interface PackageJson {
  readonly name?: string;
  readonly version?: string;
}

/**
 * The nearest package.json at or above `dir`, read through `host`; `cache` remembers directories
 * for one registration. Undefined when there is none. One that can't be read has no name.
 */
function packageJsonAt(
  dir: string,
  host: PackageJsonHost,
  cache?: Map<string, PackageJson | undefined>
): PackageJson | undefined {
  if (cache?.has(dir)) return cache.get(dir);
  const file = `${dir}/package.json`;
  const parent = dir.replace(/\/[^/]*$/, "");
  const found = host.fileExists(file)
    ? readPackageJson(host.readFile(file) ?? "{}")
    : parent && parent !== dir
      ? packageJsonAt(parent, host, cache)
      : undefined;
  cache?.set(dir, found);
  return found;
}

function readPackageJson(text: string): PackageJson {
  const stringOf = (value: unknown) => (typeof value === "string" ? value : undefined);
  try {
    const { name, version } = JSON.parse(text) as Record<string, unknown>;
    return { name: stringOf(name), version: stringOf(version) };
  } catch {
    return {};
  }
}

function packageHostOf(program: ts.Program): PackageJsonHost | undefined {
  const sys = ts.sys as ts.System | undefined;
  return hostOfProgram(program) ?? (typeof sys?.fileExists === "function" ? sys : undefined);
}

interface PackageAt {
  readonly folder: string;
  readonly json: { readonly name: string; readonly version?: unknown; readonly exports?: unknown };
}

/**
 * The package that `sf` is in. A `package.json` without a name isn't one of a package:
 * `{ "type": "module" }` in `dist/esm` only says what kind of files are there.
 */
function packageAt(program: ts.Program, sf: ts.SourceFile): PackageAt | undefined {
  const host = packageHostOf(program);
  let folder = sf.fileName.replace(/\\/g, "/");
  while (host && folder) {
    folder = folder.slice(0, Math.max(folder.lastIndexOf("/"), 0));
    const file = `${folder}/package.json`;
    if (!host.fileExists(file)) continue;
    try {
      const json = JSON.parse(host.readFile(file) ?? "{}") as Partial<PackageAt["json"]>;
      if (typeof json.name === "string") return { folder, json: { ...json, name: json.name } };
    } catch {
      // An unreadable one names no package.
    }
  }
  return undefined;
}

/** The folder of the package that `sf` is in: two installed copies of a package have two. */
export function packageFolderOf(program: ts.Program, sf: ts.SourceFile): string | undefined {
  return packageAt(program, sf)?.folder;
}

/** The version of the package that `sf` is in. */
export function packageVersionOfSourceFile(
  program: ts.Program,
  sf: ts.SourceFile
): string | undefined {
  const version = packageAt(program, sf)?.json.version;
  return typeof version === "string" ? version : undefined;
}

/**
 * What the package that `sf` is in can be imported by, as its `exports` say: `graph` and
 * `graph/links`. Not what a pattern in them stands for (`./*`).
 */
export function packageEntriesOf(program: ts.Program, sf: ts.SourceFile): readonly string[] {
  const { name, exports } = packageAt(program, sf)?.json ?? {};
  if (!name || !exports) return [];
  const paths = typeof exports === "object" ? Object.keys(exports) : [];
  // `"exports": "./index.js"`, or only conditions: `{ "import": … }`.
  if (!paths.some((path) => path.startsWith("."))) return [name];
  return paths
    .filter((path) => /^\.(\/[^*]+)?$/.test(path) && path !== "./package.json")
    .map((path) => name + path.slice(1));
}

/**
 * The module that declares a typeclass, for matching it against a
 * `(module, name)` registration: its package ({@link packageNameOfSourceFile}),
 * or the declaration's file path outside any package.
 */
export function typeclassModuleOf(symbol: ts.Symbol): string | undefined {
  const sf = declaringFiles(symbol).at(0);
  if (!sf) return undefined;
  return packageNameOfSourceFile(sf) ?? sf.fileName;
}
