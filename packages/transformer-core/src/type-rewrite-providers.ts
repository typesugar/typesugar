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
  ResolutionScopeTracker,
  hasExportModifier,
  isInOptedOutScope,
  isJSDocTagAtLineStart,
  registerTypeRewriteProvider,
  scanImportsForScope,
  type ConstructorRewrite,
  type TypeRewriteDeclaration,
  type TypeRewriteEntry,
  type TypeRewriteProvider,
} from "@typesugar/core";
import { deriveAdtTypeRewrite, deriveOpaqueInterfaceRewrite } from "@typesugar/macros";
import { jsDocTagMacroName } from "./macro-helpers.js";

// ---------------------------------------------------------------------------
// Project sources: @opaque interfaces and @adt type aliases
// ---------------------------------------------------------------------------

/** A source file the macros would run on: not a `.d.ts`, not an external library. */
function isProjectSource(sourceFile: ts.SourceFile, program: ts.Program): boolean {
  return !sourceFile.isDeclarationFile && !program.isSourceFileFromExternalLibrary(sourceFile);
}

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
    isProjectSource(sourceFile, program) && sourceFile.text.includes("@opaque"),
  derive(declaration, program) {
    if (!ts.isInterfaceDeclaration(declaration)) return undefined;
    if (!macroWouldRun(declaration, "opaque", program)) return undefined;
    return deriveOpaqueInterfaceRewrite(
      declaration,
      declaration.getSourceFile(),
      program.getTypeChecker()
    );
  },
};

const adtProvider: TypeRewriteProvider = {
  name: "@adt",
  fallback: true,
  mayDeclareIn: (sourceFile, program) =>
    isProjectSource(sourceFile, program) && sourceFile.text.includes("@adt"),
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
  mayDeclareIn: (sourceFile) => sourceFile.isDeclarationFile && sourceFile.text.includes("@opaque"),
  derive(declaration, program) {
    const dtsFile = declaration.getSourceFile();
    const underlying = extractOpaqueTagFromNode(declaration, dtsFile.getFullText());
    if (!underlying) return undefined;
    // Where the consumer imports the companion functions from. A .d.ts no
    // project file reaches through a package specifier (a local `types.d.ts`)
    // has no such module, so it makes no rewrite.
    const sourceModule = packageSpecifierFor(program, dtsFile);
    if (!sourceModule) return undefined;
    const checker = program.getTypeChecker();
    const typeSymbol = checker.getSymbolAtLocation(declaration.name);
    if (!typeSymbol) return undefined;
    return deriveDtsOpaqueRewrite(
      declaration,
      underlying,
      typeSymbol,
      dtsFile,
      sourceModule,
      checker
    );
  },
};

/**
 * The entry for an `@opaque` type in a `.d.ts`: methods are the exported
 * functions whose first parameter is the type, constructors the PascalCase
 * functions returning it, constants the PascalCase constants of type
 * `T<never>` (`None: Option<never>`). "Is the type" is symbol identity.
 */
function deriveDtsOpaqueRewrite(
  declaration: TypeRewriteDeclaration,
  underlying: string,
  typeSymbol: ts.Symbol,
  dtsFile: ts.SourceFile,
  sourceModule: string,
  checker: ts.TypeChecker
): TypeRewriteEntry {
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

  const methods = new Map<string, string>();
  const constructors = new Map<string, ConstructorRewrite>();
  for (const stmt of dtsFile.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name && hasExportModifier(stmt)) {
      const fnName = stmt.name.text;
      const firstIsOpaque = isOpaque(stmt.parameters[0]?.type);
      if (firstIsOpaque) {
        methods.set(fnName, fnName);
      } else if (isPascalCase(fnName) && isOpaque(stmt.type) && stmt.parameters.length > 0) {
        constructors.set(fnName, { kind: "identity" });
      }
    }
    if (ts.isVariableStatement(stmt) && hasExportModifier(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || !isPascalCase(decl.name.text)) continue;
        if (!decl.type || !isOpaque(decl.type) || !isPayloadFree(decl.type)) continue;
        constructors.set(decl.name.text, {
          kind: "constant",
          value: inferConstantValue(underlying) ?? "null",
        });
      }
    }
  }

  return {
    typeName: declaration.name.text,
    underlyingTypeText: underlying,
    sourceModule,
    declarationFile: dtsFile.fileName,
    methods: methods.size > 0 ? methods : undefined,
    constructors: constructors.size > 0 ? constructors : undefined,
    // Consumers rewrite; the library's own compiled code is not ours to touch.
    transparent: false,
  };
}

/** `type` is the opaque type itself, or a union with it as a member. */
function typeIsOpaqueType(type: ts.Type, typeSymbol: ts.Symbol): boolean {
  if (type.aliasSymbol === typeSymbol || type.getSymbol() === typeSymbol) return true;
  return type.isUnion() && type.types.some((t) => typeIsOpaqueType(t, typeSymbol));
}

/**
 * A genuine nullary/zero-cost constructor (`None: Option<never>`) carries no
 * payload: its type arguments are all `never` (or it has none). A constant
 * that names a real payload type (`Do: Option<{}>`) is a regular value and
 * must NOT be erased to `null`.
 */
function isPayloadFree(typeNode: ts.TypeNode): boolean {
  if (!ts.isTypeReferenceNode(typeNode)) return false;
  const args = typeNode.typeArguments;
  return !args || args.every((arg) => arg.kind === ts.SyntaxKind.NeverKeyword);
}

function isPascalCase(name: string): boolean {
  if (name.length === 0) return false;
  if (name[0] !== name[0].toUpperCase() || name[0] === name[0].toLowerCase()) return false;
  // Reject ALL_CAPS_SNAKE_CASE
  return !/^[A-Z][A-Z0-9_]*$/.test(name);
}

/** What a nullary constructor erases to: `null` for `T | null`, `undefined` for `T | undefined`. */
function inferConstantValue(underlying: string): string | undefined {
  if (underlying.includes("| null")) return "null";
  if (underlying.includes("| undefined")) return "undefined";
  return undefined;
}

/** The `@opaque` tag's value from a node's leading JSDoc (a `.d.ts` keeps it as a comment). */
function extractOpaqueTagFromNode(node: ts.Node, fullText: string): string | undefined {
  const commentRanges = ts.getLeadingCommentRanges(fullText, node.getFullStart());
  if (!commentRanges) return undefined;

  for (const range of commentRanges) {
    if (range.kind !== ts.SyntaxKind.MultiLineCommentTrivia) continue;
    const comment = fullText.slice(range.pos, range.end);
    // Only a tag that starts a comment line: "an @opaque type" in prose is not one.
    const match =
      /^[ \t]*(?:\/\*\*)?[ \t]*\*?[ \t]*@opaque\s+(.+?)(?:\s*\*\/|\s*\n\s*\*\s*@|\s*$)/m.exec(
        comment
      );
    if (match) {
      return match[1].trim().replace(/\s*\*\s*$/, "");
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// .d.ts file → the package specifier consumers import it by
// ---------------------------------------------------------------------------

/**
 * Per program: each `.d.ts` reachable from a project file's package import
 * (`import ... from "@typesugar/fp"`), following the package's relative
 * re-exports, mapped to its own public subpath (`@typesugar/fp/data/option`).
 * Keyed by file identity; built once per program from every project file's
 * imports, so it doesn't depend on which file is transformed first.
 *
 * The companions of an `@opaque` type live in the module that declares it,
 * and a library can't expose same-named companions (Option.map vs
 * Either.map) from one entry, so they are imported from that subpath.
 */
const specifiersByProgram = new WeakMap<ts.Program, Map<string, string>>();

function packageSpecifierFor(program: ts.Program, dtsFile: ts.SourceFile): string | undefined {
  let map = specifiersByProgram.get(program);
  if (!map) {
    map = buildPackageSpecifierMap(program);
    specifiersByProgram.set(program, map);
  }
  return map.get(dtsFile.fileName);
}

function buildPackageSpecifierMap(program: ts.Program): Map<string, string> {
  const map = new Map<string, string>();
  const checker = program.getTypeChecker();
  for (const sourceFile of program.getSourceFiles()) {
    if (!isProjectSource(sourceFile, program)) continue;
    for (const stmt of sourceFile.statements) {
      if (!ts.isImportDeclaration(stmt) && !ts.isExportDeclaration(stmt)) continue;
      const spec = stmt.moduleSpecifier;
      if (!spec || !ts.isStringLiteral(spec)) continue;
      const moduleSpecifier = spec.text;
      // Relative imports are the project's own files (the source providers).
      if (moduleSpecifier.startsWith(".") || moduleSpecifier.startsWith("/")) continue;

      let entryFile: ts.SourceFile | undefined;
      try {
        entryFile = checker
          .getSymbolAtLocation(spec)
          ?.declarations?.find((d): d is ts.SourceFile => ts.isSourceFile(d));
      } catch {
        entryFile = undefined;
      }
      if (!entryFile?.isDeclarationFile) continue;

      const packageName = packageNameOf(moduleSpecifier);
      // Subpaths are relative to the BARE package's entry dir, not to the
      // module the user imported: `@typesugar/fp/data/option` resolves to
      // dist/data/option.d.ts, and computing relative to dist/data/ produced
      // the nonexistent `@typesugar/fp/option` (docs review C#1).
      const entryDir = packageEntryDir(moduleSpecifier, packageName, entryFile.fileName);
      for (const dts of reExportedDtsFiles(entryFile, program)) {
        if (map.has(dts.fileName)) continue;
        map.set(
          dts.fileName,
          entryDir === undefined ? moduleSpecifier : subpathFor(packageName, entryDir, dts.fileName)
        );
      }
    }
  }
  return map;
}

/** Bare package name of an import specifier ("@scope/pkg/sub" → "@scope/pkg"). */
function packageNameOf(spec: string): string {
  const parts = spec.split("/");
  return spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/**
 * The directory the bare package name (`@scope/pkg`) resolves into, derived
 * from the file the consumer's specifier resolved to by stripping the
 * specifier's subpath (`@scope/pkg/data/option` → `.../dist/data/option.d.ts`
 * → `.../dist`). Returns undefined when the resolved path doesn't end in the
 * subpath (an `exports` map that renames it): companions are then imported
 * from the consumer's own specifier, which re-exports them.
 */
function packageEntryDir(
  moduleSpecifier: string,
  packageName: string,
  resolvedFile: string
): string | undefined {
  const dir = path.dirname(resolvedFile);
  if (moduleSpecifier === packageName) return dir;
  const sub = moduleSpecifier.slice(packageName.length + 1).replace(/\.(c|m)?js$/, "");
  const noExt = resolvedFile.replace(/\\/g, "/").replace(/\.d\.(c|m)?ts$/, "");
  for (const candidate of [noExt, noExt.replace(/\/index$/, "")]) {
    if (candidate.endsWith(`/${sub}`)) return candidate.slice(0, -(sub.length + 1));
  }
  return undefined;
}

/**
 * The public subpath for a .d.ts file relative to the resolved entry dir, e.g.
 * entry `.../fp/dist/index.d.ts` + file `.../fp/dist/data/option.d.ts` →
 * "@typesugar/fp/data/option". The entry file itself maps to the bare name.
 */
function subpathFor(packageName: string, entryDir: string, fileName: string): string {
  const rel = path
    .relative(entryDir, fileName)
    .replace(/\.d\.[cm]?ts$/, "")
    .replace(/\\/g, "/");
  if (rel === "" || rel === "index" || rel.startsWith("..")) return packageName;
  return `${packageName}/${rel}`;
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
    for (const stmt of file.statements) {
      if (!ts.isExportDeclaration(stmt) || !stmt.moduleSpecifier) continue;
      if (!ts.isStringLiteral(stmt.moduleSpecifier)) continue;
      if (!stmt.moduleSpecifier.text.startsWith(".")) continue;
      const target = resolveRelativeDts(file.fileName, stmt.moduleSpecifier.text, program);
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
