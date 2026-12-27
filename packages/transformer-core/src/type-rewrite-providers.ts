/**
 * The built-in type-rewrite providers (PEP-060 D2).
 *
 * `@typesugar/core`'s per-Program type-rewrite index runs these over a
 * program's interface and type-alias declarations; each derives the rewrite a
 * declaration makes from the declaration itself:
 *
 * - an `@opaque` interface in one of the program's own source files (what the
 *   `@opaque` attribute macro validates);
 * - an `@adt` type alias in one of the program's own source files;
 * - an `@opaque`-tagged type alias or interface in a published `.d.ts`
 *   (e.g. `@typesugar/fp`'s `dist/data/option.d.ts`, whose JSDoc keeps the
 *   `@opaque A | null` tag), with its companion functions imported from the
 *   package subpath that declares them.
 *
 * Nothing here is keyed by a type name: the index stores each entry under its
 * declaration node, and a value's type is resolved to that node through the
 * checker. So two packages that each declare an `@opaque Option` never
 * collide, and a consumer needs no import of the type name.
 *
 * Registered with core by {@link ensureTypeRewriteProviders}, which every
 * entry point that consults the index calls (idempotent). An explicit call,
 * not a module side effect: this package is `"sideEffects": false`, so a
 * bundler may drop a side-effect-only import.
 */

import * as ts from "typescript";
import * as path from "path";
import {
  OPAQUE_IDENTITY_TAG,
  ResolutionScopeTracker,
  collectedFrom,
  getOrCreateWeak,
  getModuleExportSymbols,
  isInOptedOutScope,
  isJSDocTagAtLineStart,
  mayHaveTag,
  onlyValueOf,
  registerTypeRewriteProvider,
  scanImportsForScope,
  typeInTag,
  valueAccessorOf,
  type ConstructorRewrite,
  type TypeRewriteDeclaration,
  type TypeRewriteEntry,
  type TypeRewriteProvider,
  isProjectSource,
  keepWithTags,
  mentions,
  fileOfModule,
} from "@typesugar/core";
import {
  deriveAdtTypeRewrite,
  deriveOpaqueInterfaceRewrite,
  opaqueTagType,
} from "@typesugar/macros";
import { jsDocTagMacroName } from "./macro-helpers.js";
import { packageEntriesFrom, packageOf, packageSpecifierResolvingTo } from "./module-specifier.js";

// ---------------------------------------------------------------------------
// Project sources: @opaque interfaces and @adt type aliases
// ---------------------------------------------------------------------------

/** Opt-out scopes per file, built once per program. */
const scopesByProgram = new WeakMap<ts.Program, WeakMap<ts.SourceFile, ResolutionScopeTracker>>();

function scopeFor(sourceFile: ts.SourceFile, program: ts.Program): ResolutionScopeTracker {
  let byFile = scopesByProgram.get(program);
  if (!byFile) {
    byFile = new WeakMap();
    scopesByProgram.set(program, byFile);
  }
  let scope = byFile.get(sourceFile);
  if (!scope) {
    scope = new ResolutionScopeTracker();
    scanImportsForScope(sourceFile, scope, program);
    byFile.set(sourceFile, scope);
  }
  return scope;
}

/**
 * Would the attribute macro `macroName` run on `declaration`: its tag starts a
 * line, the file's imports make the tag that macro, and the declaration is not
 * in an opted-out scope.
 */
function macroWouldRun(
  declaration: TypeRewriteDeclaration,
  macroName: string,
  program: ts.Program
): boolean {
  const triggers = ts
    .getJSDocTags(declaration)
    .some(
      (tag) =>
        tag.tagName.text === macroName &&
        isJSDocTagAtLineStart(tag) &&
        jsDocTagMacroName(tag, declaration) === macroName
    );
  if (!triggers) return false;
  const sourceFile = declaration.getSourceFile();
  return !isInOptedOutScope(sourceFile, declaration, scopeFor(sourceFile, program), "macros");
}

const sourceOpaqueProvider: TypeRewriteProvider = {
  name: "@opaque (source)",
  fallback: true,
  mayDeclareIn: (sourceFile, program) =>
    isProjectSource(program, sourceFile) && mentions(sourceFile, "@opaque"),
  derive(declaration, program) {
    if (!ts.isInterfaceDeclaration(declaration)) return undefined;
    if (!macroWouldRun(declaration, "opaque", program)) return undefined;
    return deriveOpaqueInterfaceRewrite(declaration, declaration.getSourceFile(), program);
  },
  representation: (declaration, program) =>
    macroWouldRun(declaration, "opaque", program) ? opaqueTagType(declaration) : undefined,
};

const adtProvider: TypeRewriteProvider = {
  name: "@adt",
  fallback: true,
  mayDeclareIn: (sourceFile, program) =>
    isProjectSource(program, sourceFile) && mentions(sourceFile, "@adt"),
  derive(declaration, program) {
    if (!ts.isTypeAliasDeclaration(declaration)) return undefined;
    if (!macroWouldRun(declaration, "adt", program)) return undefined;
    return deriveAdtTypeRewrite(declaration, declaration.getSourceFile(), program.getTypeChecker());
  },
};

// ---------------------------------------------------------------------------
// Published .d.ts: @opaque-tagged types
// ---------------------------------------------------------------------------

const dtsOpaqueProvider: TypeRewriteProvider = {
  name: "@opaque (.d.ts)",
  fallback: true,
  mayDeclareIn: (sourceFile) => sourceFile.isDeclarationFile && mayHaveTag(sourceFile, "@opaque"),
  derive(declaration, program) {
    const dtsFile = declaration.getSourceFile();
    const underlying = dtsOpaqueTagType(declaration);
    if (!underlying) return undefined;
    // Where the consumer imports the companion functions from: a package specifier, or the
    // file itself, for a relative path to it. The methods of a .d.ts that has neither (its
    // package's `exports` leaves it out) can't be rewritten: calls of them are reported (TS9228).
    const sourceModule =
      packageSpecifierFor(program, dtsFile) ??
      (reachedByPath(program).has(dtsFile) ? dtsFile.fileName : undefined);
    // Everything else is read from the file, what it imports, and what tags name.
    const what = `@opaque at ${declaration.pos} from ${sourceModule ?? "nowhere"}`;
    const found = keepWithTags(program, what, dtsFile.fileName, () => {
      const typeSymbol = program.getTypeChecker().getSymbolAtLocation(declaration.name);
      return (
        typeSymbol &&
        deriveDtsOpaqueRewrite(declaration, underlying, typeSymbol, dtsFile, sourceModule, program)
      );
    });
    if (found?.warning) console.warn(found.warning);
    return found?.entry;
  },
  representation: dtsOpaqueTagType,
};

/** The type the `@opaque` tag of a declaration in a `.d.ts` names. */
function dtsOpaqueTagType(declaration: TypeRewriteDeclaration): string | undefined {
  const comment = leadingTag(declaration, "opaque");
  return comment && (typeInTag(comment)?.text ?? comment);
}

/**
 * The entry for an `@opaque` type in a `.d.ts`: methods are the exported
 * functions whose first parameter is the type, constructors the PascalCase
 * functions that return it and are marked `@opaque-identity`, and constants the
 * PascalCase ones whose type allows one value (`None:
 * Option<never>`). "Is the type" is symbol identity.
 */
function deriveDtsOpaqueRewrite(
  declaration: TypeRewriteDeclaration,
  underlying: string,
  typeSymbol: ts.Symbol,
  dtsFile: ts.SourceFile,
  sourceModule: string | undefined,
  program: ts.Program
): { entry: TypeRewriteEntry; warning?: string } {
  const checker = program.getTypeChecker();
  // "Is the type" by symbol identity: a type reference is resolved through
  // the checker to its declaration (`Option<never>` for a `type Option<A> =
  // A | null` collapses to `null`, so the reference, not the type, is what
  // names the opaque type); anything else by the type it denotes.
  const isOpaque = (node: ts.TypeNode | undefined): boolean => {
    if (!node) return false;
    try {
      if (ts.isParenthesizedTypeNode(node)) return isOpaque(node.type);
      if (ts.isUnionTypeNode(node)) return node.types.some(isOpaque);
      if (ts.isTypeReferenceNode(node)) {
        let symbol = checker.getSymbolAtLocation(node.typeName);
        if (symbol && symbol.flags & ts.SymbolFlags.Alias)
          symbol = checker.getAliasedSymbol(symbol);
        if (symbol === typeSymbol) return true;
      }
      return typeIsOpaqueType(checker.getTypeFromTypeNode(node), typeSymbol);
    } catch {
      return false;
    }
  };

  // Exportedness through the checker (the module's exports, aliases
  // resolved), not an `export` keyword on each declaration: a bundled .d.ts
  // (rollup-plugin-dts) declares everything bare and exports it in one
  // `export { ... }` list, possibly renamed (`mapImpl as map`). Keys are the
  // EXPORTED names, which is what a consumer imports.
  const methods = new Map<string, string>();
  const constructors = new Map<string, ConstructorRewrite>();
  for (const [name, symbol] of getModuleExportSymbols(checker, dtsFile)) {
    const declarations = symbol.declarations ?? [];
    const fn = declarations.find(ts.isFunctionDeclaration);
    if (fn) {
      if (isOpaque(fn.parameters[0]?.type)) {
        methods.set(name, name);
      } else if (
        isPascalCase(name) &&
        isOpaque(fn.type) &&
        // No body to read, and no signature says what a function does: its
        // author has to, on every overload. Without it the call stays.
        declarations
          .filter(ts.isFunctionDeclaration)
          .every((d) => leadingTag(d, OPAQUE_IDENTITY_TAG) !== undefined)
      ) {
        constructors.set(name, { kind: "identity" });
      }
      continue;
    }
    const variable = declarations.find(ts.isVariableDeclaration);
    if (variable && isPascalCase(name)) {
      // Its value isn't in the .d.ts: erased only when its type allows one
      // (`None: Option<never>`). `Marathon: Km` stays a reference.
      const value = onlyValueOf(variable, declaration, underlying, program);
      if (value !== undefined) constructors.set(name, { kind: "constant", value });
    }
  }

  // `value`, where it reads the representation (`m.value` → `m`), as in the source.
  const value = ts.isInterfaceDeclaration(declaration)
    ? valueAccessorOf(declaration, underlying, program)
    : undefined;
  // The library's author would see an error; a consumer can only be told.
  const warning =
    value?.problem === "unknown"
      ? `[typesugar] can't tell what 'value' of the @opaque type '${declaration.name.text}' ` +
        `(${dtsFile.fileName}) reads: TypeScript finds no type for its tag, '${underlying}'. ` +
        `Reads of it give the representation.`
      : undefined;

  const entry: TypeRewriteEntry = {
    typeName: declaration.name.text,
    underlyingTypeText: underlying,
    // With no module to import from, there is nothing that would be imported.
    sourceModule: sourceModule ?? dtsFile.fileName,
    declarationFile: dtsFile.fileName,
    methods: methods.size > 0 && sourceModule ? methods : undefined,
    unreachableMethods: methods.size > 0 && !sourceModule ? new Set(methods.keys()) : undefined,
    constructors: constructors.size > 0 && sourceModule ? constructors : undefined,
    accessors:
      value?.reads === "representation" ? new Map([["value", { kind: "identity" }]]) : undefined,
    // Consumers rewrite; the library's own compiled code is not ours to touch.
    transparent: false,
  };
  return { entry, warning };
}

/** `type` is the opaque type itself, or a union with it as a member. */
function typeIsOpaqueType(type: ts.Type, typeSymbol: ts.Symbol): boolean {
  if (type.aliasSymbol === typeSymbol || type.getSymbol() === typeSymbol) return true;
  return type.isUnion() && type.types.some((t) => typeIsOpaqueType(t, typeSymbol));
}

function isPascalCase(name: string): boolean {
  if (name.length === 0) return false;
  if (name[0] !== name[0].toUpperCase() || name[0] === name[0].toLowerCase()) return false;
  // Reject ALL_CAPS_SNAKE_CASE
  return !/^[A-Z][A-Z0-9_]*$/.test(name);
}

/**
 * The text of the tag `@name` in the JSDoc before `node`, a declaration in a
 * `.d.ts`; undefined without one. TypeScript may not parse the JSDoc of a
 * program's files (`jsDocParsingMode`), so the comment is parsed here, by the
 * same parser the source's tags are read with.
 */
function leadingTag(node: ts.Node, name: string): string | undefined {
  const { text } = node.getSourceFile();
  for (const range of ts.getLeadingCommentRanges(text, node.getFullStart()) ?? []) {
    const comment = text.slice(range.pos, range.end);
    if (!comment.startsWith("/**") || !comment.includes(`@${name}`)) continue;
    const parsed = ts.createSourceFile(
      "tag.ts",
      `${comment}\nlet x;`,
      ts.ScriptTarget.Latest,
      true
    );
    const tag = ts
      .getJSDocTags(parsed.statements[0]!)
      .find((t) => t.tagName.text === name && isJSDocTagAtLineStart(t));
    if (tag) return ts.getTextOfJSDocComment(tag.comment)?.trim() ?? "";
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// .d.ts file → the package specifier consumers import it by
// ---------------------------------------------------------------------------

/**
 * A project file's import of a package entry (`import ... from "@typesugar/fp"`),
 * and the `.d.ts` files reachable from that entry by relative re-exports.
 */
interface PackageImport {
  readonly importer: ts.SourceFile;
  readonly specifier: string;
  readonly moduleSymbol: ts.Symbol;
  readonly reachable: ReadonlySet<ts.SourceFile>;
}

/**
 * Does the module `barrel` export every function `dtsFile` exports, under the
 * same name and resolving (aliases followed) to the same symbol?
 */
function barrelExportsCompanions(
  program: ts.Program,
  barrel: ts.Symbol,
  dtsFile: ts.SourceFile
): boolean {
  const checker = program.getTypeChecker();
  const own = getModuleExportSymbols(checker, dtsFile);
  const functions = [...own].filter(([, symbol]) =>
    (symbol.declarations ?? []).some(ts.isFunctionDeclaration)
  );
  if (functions.length === 0) return false;
  const viaBarrel = new Map<string, ts.Symbol>();
  try {
    for (const exported of checker.getExportsOfModule(barrel)) {
      let target = exported;
      if (target.flags & ts.SymbolFlags.Alias) target = checker.getAliasedSymbol(target);
      viaBarrel.set(exported.getName(), target);
    }
  } catch {
    return false;
  }
  return functions.every(([name, symbol]) => viaBarrel.get(name) === symbol);
}

/**
 * Per program: every package entry a project file imports by a bare
 * specifier. Built once per program from every project file's imports, so it
 * doesn't depend on which file is transformed first.
 */
const packageImportsByProgram = new WeakMap<ts.Program, PackageImport[]>();
const specifiersByProgram = new WeakMap<ts.Program, Map<ts.SourceFile, string | undefined>>();

/**
 * The specifier consumers import the companions of an `@opaque` type in
 * `dtsFile` from, decided by module resolution (PR #116 review): a subpath of
 * the file's package that resolves to it from a project file that imports the
 * package (the `exports` key, e.g. `@typesugar/fp/data/option`, or the path
 * in a package without `exports`), checked by a `ts.resolveModuleName` round
 * trip. Failing that (no file system, or the file is exported under no
 * subpath of its own), the entry specifier whose relative re-exports reach it
 * (its barrel), provided it exports the type's companion functions themselves. A
 * package that no project file imports is looked for in the same two ways from the
 * project. Undefined for a `.d.ts` that no package specifier reaches.
 *
 * The companions live in the module that declares the type, and a library
 * can't expose same-named companions (Option.map vs Either.map) from one
 * entry, so the declaring module's own subpath comes first.
 */
function packageSpecifierFor(program: ts.Program, dtsFile: ts.SourceFile): string | undefined {
  let cache = specifiersByProgram.get(program);
  if (!cache) {
    cache = new Map();
    specifiersByProgram.set(program, cache);
  }
  if (cache.has(dtsFile)) return cache.get(dtsFile);
  let imports = packageImportsByProgram.get(program);
  if (!imports) {
    imports = collectPackageImports(program);
    packageImportsByProgram.set(program, imports);
  }
  let result: string | undefined;
  const reaching = imports.filter((i) => i.reachable.has(dtsFile));
  const pkg = packageOf(program, dtsFile.fileName);
  const samePackage = pkg
    ? imports.filter((i) => {
        const entry = [...i.reachable][0];
        return entry !== undefined && packageOf(program, entry.fileName)?.root === pkg.root;
      })
    : [];
  for (const { importer } of [...reaching, ...samePackage]) {
    result = packageSpecifierResolvingTo(program, importer, dtsFile);
    if (result) break;
  }
  // The barrel fallback only when the barrel really exports the type's
  // companions: every function `dtsFile` exports must be exported by the
  // barrel under the same name, resolving to the same declaration. A root
  // entry that re-exports only the type (`export type { Option }`) or another
  // type's same-named `map` is no place to import Option's `map` from.
  result ??= reaching.find((i) =>
    barrelExportsCompanions(program, i.moduleSymbol, dtsFile)
  )?.specifier;
  result ??= unimportedPackageSpecifier(program, dtsFile);
  cache.set(dtsFile, result);
  return result;
}

/**
 * The specifier for a package that no project file imports: the values come from another package,
 * whose types name this one. Undefined when the project can't import it either, as when only
 * the other package has it installed.
 */
function unimportedPackageSpecifier(
  program: ts.Program,
  dtsFile: ts.SourceFile
): string | undefined {
  const checker = program.getTypeChecker();
  // What a name resolves to is the same for all the files of a package.
  const importers = new Map<string | undefined, ts.SourceFile>();
  for (const file of program.getSourceFiles()) {
    if (!isProjectSource(program, file)) continue;
    const root = packageOf(program, file.fileName)?.root;
    if (!importers.has(root)) importers.set(root, file);
  }
  for (const importer of importers.values()) {
    const own = packageSpecifierResolvingTo(program, importer, dtsFile);
    if (own) return own;
    for (const { specifier, file } of packageEntriesFrom(program, importer, dtsFile)) {
      const module = checker.getSymbolAtLocation(file);
      if (module && barrelExportsCompanions(program, module, dtsFile)) return specifier;
    }
  }
  return undefined;
}

const reachedByPathByProgram = new WeakMap<ts.Program, ReadonlySet<ts.SourceFile>>();

/**
 * The `.d.ts` files that relative imports lead to from the project's sources: a hand-written
 * `types.d.ts` beside its JavaScript, or what a referenced project was built to.
 */
function reachedByPath(program: ts.Program): ReadonlySet<ts.SourceFile> {
  return getOrCreateWeak(reachedByPathByProgram, program, () => {
    const reached = new Set<ts.SourceFile>();
    const stack = program.getSourceFiles().filter((file) => isProjectSource(program, file));
    while (stack.length > 0) {
      const file = stack.pop()!;
      for (const { text } of collectedFrom(file).imports ?? []) {
        if (!text.startsWith(".")) continue;
        const target = resolveRelativeDts(file.fileName, text, program);
        if (!target || reached.has(target)) continue;
        reached.add(target);
        stack.push(target);
      }
    }
    return reached;
  });
}

function collectPackageImports(program: ts.Program): PackageImport[] {
  const out: PackageImport[] = [];
  const checker = program.getTypeChecker();
  for (const sourceFile of program.getSourceFiles()) {
    if (!isProjectSource(program, sourceFile)) continue;
    for (const stmt of sourceFile.statements) {
      if (!ts.isImportDeclaration(stmt) && !ts.isExportDeclaration(stmt)) continue;
      const spec = stmt.moduleSpecifier;
      if (!spec || !ts.isStringLiteral(spec)) continue;
      // Relative imports are the project's own files (the source providers).
      if (spec.text.startsWith(".") || spec.text.startsWith("/")) continue;
      let moduleSymbol: ts.Symbol | undefined;
      let entryFile: ts.SourceFile | undefined;
      try {
        moduleSymbol = checker.getSymbolAtLocation(spec);
        entryFile = fileOfModule(moduleSymbol);
      } catch {
        entryFile = undefined;
      }
      if (!moduleSymbol || !entryFile?.isDeclarationFile) continue;
      out.push({
        importer: sourceFile,
        specifier: spec.text,
        moduleSymbol,
        reachable: new Set(reExportedDtsFiles(entryFile, program)),
      });
    }
  }
  return out;
}

/**
 * `entry` and every .d.ts of the program reachable from it via *relative*
 * re-exports (`export ... from "./x"`). Relative-only keeps the walk inside the
 * package; another package's files are mapped when a project file imports it.
 * Only files in the program matter: a type no file of the program declares is
 * never a value's type.
 */
function reExportedDtsFiles(entry: ts.SourceFile, program: ts.Program): ts.SourceFile[] {
  const out: ts.SourceFile[] = [];
  const seen = new Set<string>();
  const stack: ts.SourceFile[] = [entry];
  while (stack.length > 0) {
    const file = stack.pop()!;
    if (seen.has(file.fileName)) continue;
    seen.add(file.fileName);
    if (!file.isDeclarationFile) continue;
    out.push(file);
    // As the program collected them: a file's statements may not be parsed yet (PEP-072).
    for (const { parent, text } of collectedFrom(file).imports ?? []) {
      if (!parent || !ts.isExportDeclaration(parent) || !text.startsWith(".")) continue;
      const target = resolveRelativeDts(file.fileName, text, program);
      if (target && !seen.has(target.fileName)) stack.push(target);
    }
  }
  return out;
}

function resolveRelativeDts(
  fromFile: string,
  specifier: string,
  program: ts.Program
): ts.SourceFile | undefined {
  const dir = path.dirname(fromFile);
  const base = specifier.replace(/\.[cm]?js$/, "");
  for (const candidate of [
    `${base}.d.ts`,
    `${base}.d.mts`,
    `${base}.d.cts`,
    `${base}/index.d.ts`,
  ]) {
    const found = program.getSourceFile(path.resolve(dir, candidate));
    if (found) return found;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

/**
 * Register the built-in providers with `@typesugar/core`'s type-rewrite index.
 * Idempotent (core ignores a provider registered twice).
 */
export function ensureTypeRewriteProviders(): void {
  registerTypeRewriteProvider(sourceOpaqueProvider);
  registerTypeRewriteProvider(adtProvider);
  registerTypeRewriteProvider(dtsOpaqueProvider);
}
