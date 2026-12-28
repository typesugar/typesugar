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
 *   `@opaque A | null` tag). Which module a file imports its companion functions
 *   from is decided for that file (`module-specifier.ts`).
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
import {
  OPAQUE_IDENTITY_TAG,
  ResolutionScopeTracker,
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
} from "@typesugar/core";
import {
  deriveAdtTypeRewrite,
  deriveOpaqueInterfaceRewrite,
  opaqueTagType,
} from "@typesugar/macros";
import { jsDocTagMacroName } from "./macro-helpers.js";

// ---------------------------------------------------------------------------
// Project sources: @opaque interfaces and @adt type aliases
// ---------------------------------------------------------------------------

/** See {@link scopeFor}. */
const scopesByProgram = new WeakMap<ts.Program, WeakMap<ts.SourceFile, ResolutionScopeTracker>>();

/** What `sourceFile` imports and opts out of, found once for each program. */
export function scopeFor(sourceFile: ts.SourceFile, program: ts.Program): ResolutionScopeTracker {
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
    // It is read from the file, what it imports, and what tags name.
    const what = `@opaque at ${declaration.pos}`;
    const found = keepWithTags(program, what, dtsFile.fileName, () => {
      const typeSymbol = program.getTypeChecker().getSymbolAtLocation(declaration.name);
      return (
        typeSymbol && deriveDtsOpaqueRewrite(declaration, underlying, typeSymbol, dtsFile, program)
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
    declarationFile: dtsFile.fileName,
    methods: methods.size > 0 ? methods : undefined,
    constructors: constructors.size > 0 ? constructors : undefined,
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
