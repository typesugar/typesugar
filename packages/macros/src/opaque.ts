/**
 * @opaque Attribute Macro (PEP-012 Wave 2)
 *
 * Registers an interface as an opaque type whose methods are erased to
 * standalone function calls at compile time.
 *
 * Usage:
 *   /** @opaque A | null *\/
 *   export interface Option<A> {
 *     map<B>(f: (a: A) => B): Option<B>;
 *     flatMap<B>(f: (a: A) => Option<B>): Option<B>;
 *   }
 *
 * The JSDoc `@opaque` tag declares the underlying runtime type. The macro:
 * 1. Parses the underlying type from the tag argument
 * 2. Scans the interface for method signatures
 * 3. Finds companion standalone functions in the same source file
 * 4. Derives a {@link TypeRewriteEntry} with methods, constructors, accessors
 *    (see {@link deriveOpaqueInterfaceRewrite})
 *
 * @see PEP-012 — Type Macros
 * @see PEP-011 — SFINAE Diagnostic Resolution (the mechanism it describes is
 *      renamed to "diagnostic suppression rules" by PEP-054; PEP-011 keeps
 *      its historical title)
 */

import ts from "typescript";
import type { MacroContext, AttributeMacro } from "@typesugar/core";
import {
  defineAttributeMacro,
  getModuleExportSymbols,
  getTypeRewriteForDeclaration,
  globalRegistry,
  hasTypeRewriteProviders,
  isJSDocTagAtLineStart,
  isSyntheticNode,
  readsRepresentation,
  signatureProvesIdentity,
} from "@typesugar/core";
import {
  type TypeRewriteEntry,
  type ConstructorRewrite,
  type AccessorRewrite,
} from "@typesugar/core";

/**
 * Extract the `@opaque` JSDoc tag comment from an interface declaration.
 *
 * @returns The underlying type text (e.g., "A | null"), or undefined if no tag found
 */
function extractOpaqueTag(node: ts.InterfaceDeclaration): string | undefined {
  const tags = ts.getJSDocTags(node);
  for (const tag of tags) {
    if (tag.tagName.text === "opaque" && isJSDocTagAtLineStart(tag)) {
      const comment =
        typeof tag.comment === "string" ? tag.comment : ts.getTextOfJSDocComment(tag.comment);
      return comment?.trim() || undefined;
    }
  }
  return undefined;
}

/**
 * Collect method names from an interface declaration.
 *
 * Only includes method signatures (not property signatures, index signatures, etc).
 */
function collectInterfaceMethods(iface: ts.InterfaceDeclaration): string[] {
  const methods: string[] = [];
  for (const member of iface.members) {
    if (ts.isMethodSignature(member) && member.name && ts.isIdentifier(member.name)) {
      methods.push(member.name.text);
    }
  }
  return methods;
}

/** A value the declaring module exports, under the name consumers import it by. */
interface ExportedValue {
  /** The exported name (`h` in `export { g as h }`). */
  readonly name: string;
  readonly declaration: ts.FunctionDeclaration | ts.VariableDeclaration;
}

/**
 * The functions and variables `sourceFile` exports, read through the checker
 * (an `export` modifier, an `export { f, g as h }` list, a re-export), by
 * exported name. A function's first declaration stands for its overloads.
 */
function exportedValues(sourceFile: ts.SourceFile, checker: ts.TypeChecker): ExportedValue[] {
  const out: ExportedValue[] = [];
  for (const [name, symbol] of getModuleExportSymbols(checker, sourceFile)) {
    const declaration = symbol.declarations?.find(
      (d): d is ts.FunctionDeclaration | ts.VariableDeclaration =>
        ts.isFunctionDeclaration(d) || ts.isVariableDeclaration(d)
    );
    if (declaration) out.push({ name, declaration });
  }
  return out;
}

/**
 * Determine if a standalone function is a constructor for the opaque type.
 *
 * Heuristic: a function whose return type references the interface name
 * and is NOT a method name on the interface is treated as a constructor.
 * Constructors are PascalCase by convention.
 */
function isConstructorLike(name: string): boolean {
  if (name.length === 0) return false;
  // Must start with uppercase letter (not a number or symbol)
  if (name[0] !== name[0].toUpperCase() || name[0] === name[0].toLowerCase()) return false;
  // Reject ALL_CAPS_SNAKE_CASE names (constants, not constructors)
  if (/^[A-Z][A-Z0-9_]*$/.test(name)) return false;
  return true;
}

/**
 * Does `type` name the opaque declaration `typeSymbol` -- itself, or as a
 * member of a union (`Option<A> | undefined`)? Compared by symbol identity
 * (CLAUDE.md "Deciding what a type is"), not by the printed type text, so a
 * same-named type from another module never counts.
 */
function typeIsOpaqueType(type: ts.Type, typeSymbol: ts.Symbol): boolean {
  if (type.aliasSymbol === typeSymbol || type.getSymbol() === typeSymbol) return true;
  return type.isUnion() && type.types.some((t) => typeIsOpaqueType(t, typeSymbol));
}

/**
 * Determine if an exported variable is a constant constructor (like `None`):
 * its type is the opaque type.
 */
function isConstantForType(
  checker: ts.TypeChecker,
  decl: ts.VariableDeclaration,
  typeSymbol: ts.Symbol
): boolean {
  return typeIsOpaqueType(checker.getTypeAtLocation(decl), typeSymbol);
}

/**
 * The exported constants of the opaque type whose value is a literal
 * (`None = null as any`): a reference to one can be replaced by it. Anything
 * else (`Marathon = Km(42.195)`) is a value of its own, computed once, and its
 * references stay.
 */
function findConstantConstructors(
  exported: readonly ExportedValue[],
  checker: ts.TypeChecker,
  typeSymbol: ts.Symbol,
  methodNames: Set<string>
): Map<string, ConstructorRewrite> {
  const constructors = new Map<string, ConstructorRewrite>();

  for (const { name, declaration: decl } of exported) {
    if (!ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name)) continue;
    const isConst =
      ts.isVariableDeclarationList(decl.parent) && (decl.parent.flags & ts.NodeFlags.Const) !== 0;

    if (methodNames.has(name)) continue;
    if (!isConstructorLike(name)) continue;
    if (!isConst || !decl.initializer) continue;
    if (!isConstantForType(checker, decl, typeSymbol)) continue;

    const value = literalValue(decl.initializer, checker);
    if (value !== undefined) constructors.set(name, { kind: "constant", value });
  }

  return constructors;
}

/** The value of a literal, its type assertions aside, as `ConstructorRewrite.value` has it. */
function literalValue(e: ts.Expression, checker: ts.TypeChecker): string | undefined {
  e = withoutCasts(e);
  switch (e.kind) {
    case ts.SyntaxKind.NullKeyword:
      return "null";
    case ts.SyntaxKind.TrueKeyword:
      return "true";
    case ts.SyntaxKind.FalseKeyword:
      return "false";
  }
  if (ts.isIdentifier(e)) {
    const symbol = checker.getSymbolAtLocation(e);
    return symbol && checker.isUndefinedSymbol(symbol) ? "undefined" : undefined;
  }
  if (ts.isStringLiteralLike(e)) return JSON.stringify(e.text);
  const signed = ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.MinusToken;
  const number = signed ? withoutCasts((e as ts.PrefixUnaryExpression).operand) : e;
  if (!ts.isNumericLiteral(number)) return undefined;
  const value = Number(number.text);
  return Number.isFinite(value) ? `${signed ? "-" : ""}${value}` : undefined;
}

/**
 * Find exported function declarations that return the opaque type and are
 * PascalCase, and do nothing but return their argument: the identity
 * constructors (e.g., `Some`).
 */
function findFunctionConstructors(
  exported: readonly ExportedValue[],
  checker: ts.TypeChecker,
  typeSymbol: ts.Symbol,
  methodNames: Set<string>,
  opaque: ts.InterfaceDeclaration,
  underlyingTypeText: string
): Map<string, ConstructorRewrite> {
  const constructors = new Map<string, ConstructorRewrite>();

  for (const { name, declaration } of exported) {
    if (!ts.isFunctionDeclaration(declaration)) continue;
    if (methodNames.has(name)) continue;
    if (!isConstructorLike(name)) continue;

    const sig = checker.getSignatureFromDeclaration(declaration);
    if (!sig) continue;

    if (
      typeIsOpaqueType(checker.getReturnTypeOfSignature(sig), typeSymbol) &&
      returnsItsParameter(declaration, checker, opaque, underlyingTypeText)
    ) {
      constructors.set(name, { kind: "identity" });
    }
  }

  return constructors;
}

/**
 * Does the function do nothing but return its parameter, casts aside? A call
 * can be replaced by its argument only then: one that validates (`if (n < 0)
 * throw …`), converts (`parseFloat(s) as unknown as Meters`) or has a default
 * has work to do. With no body to read, its signature has to prove it.
 */
function returnsItsParameter(
  fn: ts.FunctionDeclaration,
  checker: ts.TypeChecker,
  opaque: ts.InterfaceDeclaration,
  underlyingTypeText: string
): boolean {
  const symbol = fn.name && checker.getSymbolAtLocation(fn.name);
  const declarations = (symbol?.declarations ?? [fn]).filter(ts.isFunctionDeclaration);
  // Of overloads, the one with the body.
  const implementation = declarations.find((d) => d.body);
  if (!implementation?.body) {
    return signatureProvesIdentity(declarations, opaque, underlyingTypeText, checker);
  }
  const [parameter, ...others] = implementation.parameters;
  const [statement, ...more] = implementation.body.statements;
  if (!parameter || others.length > 0 || !statement || more.length > 0) return false;
  if (!ts.isIdentifier(parameter.name) || parameter.dotDotDotToken || parameter.initializer) {
    return false;
  }
  if (implementation.asteriskToken || !ts.isReturnStatement(statement) || !statement.expression) {
    return false;
  }
  const value = withoutCasts(statement.expression);
  return (
    ts.isIdentifier(value) &&
    checker.getSymbolAtLocation(value) === checker.getSymbolAtLocation(parameter.name)
  );
}

/** `e` without the parentheses and type assertions around it. */
function withoutCasts(e: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(e) ||
    ts.isAssertionExpression(e) ||
    ts.isSatisfiesExpression(e) ||
    ts.isNonNullExpression(e)
  ) {
    e = e.expression;
  }
  return e;
}

/**
 * The accessors an `@opaque` interface declares: a property named `value`,
 * declared with the type of the representation, is the identity accessor
 * (`m.value` erases to `m`). One of another type (`value: number` on `{ value:
 * number; unit: string }`) is a member of the representation, or an error.
 * Other properties get no rewrite. Shared by the source provider and the
 * published-`.d.ts` provider, which reads the same interface.
 */
export function collectInterfaceAccessors(
  iface: ts.InterfaceDeclaration,
  underlyingTypeText: string,
  checker: ts.TypeChecker
): Map<string, AccessorRewrite> {
  const accessors = new Map<string, AccessorRewrite>();
  for (const member of iface.members) {
    if (
      ts.isPropertySignature(member) &&
      ts.isIdentifier(member.name) &&
      member.name.text === "value" &&
      readsRepresentation(member, iface, underlyingTypeText, checker)
    ) {
      accessors.set("value", { kind: "identity" });
    }
  }
  return accessors;
}

// ============================================================================
// @opaque — attribute macro
// ============================================================================

/**
 * The `@opaque` attribute macro for declaring opaque types.
 *
 * Applied via JSDoc on an interface declaration:
 * ```typescript
 * /** @opaque A | null *\/
 * export interface Option<A> { ... }
 * ```
 *
 * The macro itself only validates the declaration: the rewrite it makes is
 * derived from the declaration by {@link deriveOpaqueInterfaceRewrite}, which
 * the per-program type-rewrite index (`@typesugar/core`) calls when any file
 * meets a value of this type, whichever file is transformed first.
 */
export const opaqueAttribute: AttributeMacro = defineAttributeMacro({
  name: "opaque",
  module: "typesugar",
  cacheable: false,
  description: "Declare an opaque type with method-to-function rewriting",
  validTargets: ["interface"],

  expand(
    ctx: MacroContext,
    _decorator: ts.Decorator,
    target: ts.Declaration,
    _args: readonly ts.Expression[]
  ): ts.Node | ts.Node[] {
    if (!ts.isInterfaceDeclaration(target)) {
      ctx.reportError(target, "@opaque can only be applied to interface declarations");
      return target;
    }
    if (!extractOpaqueTag(target)) {
      ctx.reportError(target, missingUnderlyingMessage(target.name.text));
    } else if (
      hasTypeRewriteProviders() &&
      !isSyntheticNode(target) &&
      !getTypeRewriteForDeclaration(ctx.program, target)
    ) {
      // The macro ran but the per-program index has no entry for this
      // declaration (it was not found by the index's walk, or deriving it
      // failed): its method sugar would silently not apply anywhere.
      ctx.reportWarning(
        target,
        `@opaque interface '${target.name.text}' was not indexed, so its method sugar ` +
          `(x.method(...) -> method(x, ...)) will not be applied; method calls on it stay ` +
          `as written and fail at runtime. Please report this to typesugar.`
      );
    }

    // The interface declaration is returned unchanged — @opaque is metadata-only
    return target;
  },
});

function missingUnderlyingMessage(typeName: string): string {
  return (
    `@opaque interface '${typeName}' is missing the underlying type in its JSDoc. ` +
    `Use: /** @opaque <underlying-type> */`
  );
}

/**
 * The {@link TypeRewriteEntry} an `@opaque` interface declares: its methods
 * mapped to the companion standalone functions exported from `sourceFile`
 * (the declaring file), its constructors and accessors. Derived from the
 * declaration alone, so the answer is the same whichever file asks first.
 *
 * @returns `undefined` when the tag has no underlying type (the macro reports
 *   that when the declaring file is transformed).
 */
export function deriveOpaqueInterfaceRewrite(
  target: ts.InterfaceDeclaration,
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker
): TypeRewriteEntry | undefined {
  const typeName = target.name.text;

  // 1. Parse @opaque tag from JSDoc
  const underlyingTypeText = extractOpaqueTag(target);
  if (!underlyingTypeText) return undefined;

  // The interface's own symbol: companions are recognised by identity.
  const typeSymbol = checker.getSymbolAtLocation(target.name);
  if (!typeSymbol) return undefined;

  // 2. Collect method signatures from the interface
  const methodNames = collectInterfaceMethods(target);
  const methodNameSet = new Set(methodNames);

  // 3. Find companion functions the same file exports (by exported name,
  //    through the checker: `export function`, export lists, renames)
  const exported = exportedValues(sourceFile, checker);
  const exportedNames = new Set(exported.map((e) => e.name));

  // 4. Match interface methods to standalone functions
  const methods = new Map<string, string>();
  for (const methodName of methodNames) {
    if (exportedNames.has(methodName)) {
      methods.set(methodName, methodName);
    }
  }

  // 5. Find constructors (PascalCase functions/constants that return the type)
  const fnConstructors = findFunctionConstructors(
    exported,
    checker,
    typeSymbol,
    methodNameSet,
    target,
    underlyingTypeText
  );
  const constConstructors = findConstantConstructors(exported, checker, typeSymbol, methodNameSet);
  const constructors = new Map<string, ConstructorRewrite>([
    ...fnConstructors,
    ...constConstructors,
  ]);

  // 6. Collect accessor rewrites from property signatures
  const accessors = collectInterfaceAccessors(target, underlyingTypeText, checker);

  return {
    typeName,
    underlyingTypeText,
    // The declaring file: the transformer computes each consumer's specifier
    // for it by module resolution (never guessed from the path).
    sourceModule: sourceFile.fileName,
    declarationFile: sourceFile.fileName,
    methods: methods.size > 0 ? methods : undefined,
    constructors: constructors.size > 0 ? constructors : undefined,
    accessors: accessors.size > 0 ? accessors : undefined,
    transparent: true,
  };
}

// ============================================================================
// Registration
// ============================================================================

globalRegistry.register(opaqueAttribute);
