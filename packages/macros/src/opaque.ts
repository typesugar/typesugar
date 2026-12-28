/**
 * The `@opaque` attribute macro (PEP-012 Wave 2)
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
  OPAQUE_IDENTITY_TAG,
  returnsItsParameter,
  typeInTag,
  valueAccessorOf,
  withoutCasts,
} from "@typesugar/core";
import { type TypeRewriteEntry, type ConstructorRewrite } from "@typesugar/core";

/**
 * The type an interface's `@opaque` tag names (`A | null`), without the
 * description after it; undefined without a tag, or with an empty one. A tag
 * that doesn't start with a type is given as written (the macro reports it).
 */
export function opaqueTagType(node: ts.InterfaceDeclaration): string | undefined {
  const tags = ts.getJSDocTags(node);
  for (const tag of tags) {
    if (tag.tagName.text === "opaque" && isJSDocTagAtLineStart(tag)) {
      const comment =
        typeof tag.comment === "string" ? tag.comment : ts.getTextOfJSDocComment(tag.comment);
      return (comment && typeInTag(comment)?.text) || comment?.trim() || undefined;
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
  methodNames: Set<string>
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
      isIdentityConstructor(declaration, checker)
    ) {
      constructors.set(name, { kind: "identity" });
    }
  }

  return constructors;
}

/**
 * Does a call of the function give its argument as it is? Read from its body.
 * With none to read (`declare function`), its author has to say so, on every
 * declaration of it.
 */
function isIdentityConstructor(fn: ts.FunctionDeclaration, checker: ts.TypeChecker): boolean {
  const declarations = functionDeclarationsOf(fn, checker);
  // Of overloads, the one with the body.
  const implementation = declarations.find((d) => d.body);
  return implementation
    ? returnsItsParameter(implementation, checker)
    : declarations.every(hasIdentityMark);
}

function functionDeclarationsOf(
  fn: ts.FunctionDeclaration,
  checker: ts.TypeChecker
): ts.FunctionDeclaration[] {
  const symbol = fn.name && checker.getSymbolAtLocation(fn.name);
  return (symbol?.declarations ?? [fn]).filter(ts.isFunctionDeclaration);
}

function hasIdentityMark(fn: ts.FunctionDeclaration): boolean {
  return ts
    .getJSDocTags(fn)
    .some((tag) => tag.tagName.text === OPAQUE_IDENTITY_TAG && isJSDocTagAtLineStart(tag));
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
  description: "Declare an opaque type with method-to-function rewriting",
  validTargets: ["interface"],
  form: "tag",
  isUseWithoutImport: (target) =>
    ts.isInterfaceDeclaration(target) && opaqueTagType(target) !== undefined,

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
    const underlying = opaqueTagType(target);
    if (underlying && !isSyntheticNode(target)) reportRepresentation(ctx, target, underlying);
    if (!underlying) {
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

/**
 * A tag without a type, and a `value` whose declared type isn't what a read of
 * it gives, or for which that can't be told. Reported where it is declared, in
 * every host.
 */
function reportRepresentation(
  ctx: MacroContext,
  target: ts.InterfaceDeclaration,
  underlying: string
): void {
  const name = target.name.text;
  if (!typeInTag(underlying)) {
    ctx.reportError(
      target.name,
      `The @opaque tag of '${name}' doesn't start with a type: '${underlying.split("\n")[0]}'. ` +
        `Write the type first, then any description: /** @opaque number - the distance in metres */`
    );
    return;
  }
  const value = valueAccessorOf(target, underlying, ctx.program);
  if (!value?.problem) return;
  // Without the library's types (the browser playground), `Date` has no meaning.
  if (value.problem === "unknown" && !hasLibraryTypes(ctx.program)) return;
  const at = target.members.find((m) => m.name && m.name.getText() === "value") ?? target.name;
  const [type, ...more] = typeInTag(underlying)!.text.split("\n");
  const isMember = value.reads === "member";
  // Only a type with an entry has its reads rewritten.
  const reads = getTypeRewriteForDeclaration(ctx.program, target)
    ? ` Reads of it give the representation${isMember ? "'s own 'value'" : ""}.`
    : "";
  if (value.problem === "unknown") {
    ctx.reportError(
      at,
      `Can't tell whether 'value' of @opaque type '${name}' reads the representation, '${type}', or a member of it: ` +
        `TypeScript finds no type for the tag.${reads} Check the names in the tag, and put ' - ' before a description.`
    );
    return;
  }
  if (value.problem === "partial") {
    const rename = `ive the property another name and export a function that reads it`;
    const whole =
      more.length > 0 ? "Declare it with the type in the tag" : `Write 'value: ${type}'`;
    ctx.reportError(
      at,
      `'value' of @opaque type '${name}' is declared as the 'value' of the type in the tag, '${type}', ` +
        `but not every value of that type has one, so a read of it gives undefined or throws unless a test comes first. ` +
        // Written so already: the type is a member's as well, and is read as one.
        (value.isWhole ? `G${rename}.` : `${whole} and test 'x.value', or g${rename}.`)
    );
    return;
  }
  const write = more.length > 0 ? "Declare it with the type in the tag" : `Write 'value: ${type}'`;
  ctx.reportError(
    at,
    `'value' of @opaque type '${name}' isn't declared with the type in the tag, '${type}'` +
      `${isMember ? ", or of that type's own 'value'" : ""}.${reads} ${write}${isMember ? ", or declare it as that member is" : ""}.`
  );
}

/** Has the program TypeScript's library files, or types of its own in place of them (`noLib`)? */
function hasLibraryTypes(program: ts.Program): boolean {
  return (
    program.getCompilerOptions().noLib === true ||
    program.getSourceFiles().some((f) => program.isSourceFileDefaultLibrary(f) && f.text !== "")
  );
}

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
  program: ts.Program
): TypeRewriteEntry | undefined {
  const checker = program.getTypeChecker();
  const typeName = target.name.text;

  // 1. Parse @opaque tag from JSDoc
  const underlyingTypeText = opaqueTagType(target);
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
  const fnConstructors = findFunctionConstructors(exported, checker, typeSymbol, methodNameSet);
  const constConstructors = findConstantConstructors(exported, checker, typeSymbol, methodNameSet);
  const constructors = new Map<string, ConstructorRewrite>([
    ...fnConstructors,
    ...constConstructors,
  ]);

  // 6. A property named `value`, its own or inherited, that reads the
  //    representation: `m.value` erases to `m`. Others get no rewrite.
  const value = valueAccessorOf(target, underlyingTypeText, program);

  return {
    typeName,
    underlyingTypeText,
    // The declaring file: the transformer computes each consumer's specifier
    // for it by module resolution (never guessed from the path).
    sourceModule: sourceFile.fileName,
    declarationFile: sourceFile.fileName,
    methods: methods.size > 0 ? methods : undefined,
    constructors: constructors.size > 0 ? constructors : undefined,
    accessors:
      value?.reads === "representation" ? new Map([["value", { kind: "identity" }]]) : undefined,
    transparent: true,
  };
}

// ============================================================================
// @opaque-identity — attribute macro
// ============================================================================

/**
 * `@opaque-identity` on a constructor of an `@opaque` type: a call gives the
 * argument as it is, so a consumer of the published `.d.ts`, which has no body
 * to read, may erase it.
 *
 * ```typescript
 * /** @opaque-identity *\/
 * export function Some<A>(a: A): Option<A> { return a as unknown as Option<A>; }
 * ```
 *
 * It changes nothing here: in source the body decides. The macro checks the
 * mark against that body, in every host. A library that is built without
 * typesugar isn't checked: there the mark is its author's promise, as the
 * `@opaque` tag itself is.
 */
export const opaqueIdentityAttribute: AttributeMacro = defineAttributeMacro({
  name: OPAQUE_IDENTITY_TAG,
  module: "typesugar",
  description: "Say that a constructor of an @opaque type returns its argument as it is",
  validTargets: ["function"],
  form: "tag",

  expand(
    ctx: MacroContext,
    _decorator: ts.Decorator,
    target: ts.Declaration,
    _args: readonly ts.Expression[]
  ): ts.Node | ts.Node[] {
    const problem = isSyntheticNode(target) ? undefined : identityMarkProblem(ctx, target);
    if (problem) ctx.reportError(target, `@${OPAQUE_IDENTITY_TAG} ${problem}`);
    return target;
  },
});

/** Why the mark on `target` isn't true, or has no effect. */
function identityMarkProblem(ctx: MacroContext, target: ts.Declaration): string | undefined {
  if (!ts.isFunctionDeclaration(target)) {
    return "only applies to a function declaration: a call of anything else (an arrow function in a const, a let) is never erased.";
  }
  const checker = ctx.typeChecker;
  const declarations = functionDeclarationsOf(target, checker);
  const implementation = declarations.find((d) => d.body);
  if (implementation && !returnsItsParameter(implementation, checker)) {
    return "isn't true of this function: its body has to be one return of its only parameter, with no default. Consumers would skip what it does.";
  }
  // The implementation of an overloaded function isn't in the .d.ts.
  const published =
    declarations.length > 1 ? declarations.filter((d) => d !== implementation) : declarations;
  if (!published.every(hasIdentityMark)) {
    return "has to be on every overload: without it on one, consumers call the function.";
  }
  const signature = checker.getSignatureFromDeclaration(published[0]!);
  if (!signature || !isOpaqueInstance(checker.getReturnTypeOfSignature(signature))) {
    return "has no effect here: the function doesn't return an @opaque type.";
  }
  const isExported = exportedValues(target.getSourceFile(), checker).some(
    ({ name, declaration }) =>
      ts.isFunctionDeclaration(declaration) &&
      declarations.includes(declaration) &&
      isConstructorLike(name)
  );
  return isExported
    ? undefined
    : "has no effect here: only a constructor that its module exports, under a PascalCase name, is erased (not one in a namespace).";
}

/** Is `type` an `@opaque` type, or a union with one? By its declaration's tag. */
function isOpaqueInstance(type: ts.Type): boolean {
  if (type.isUnion() && type.types.some(isOpaqueInstance)) return true;
  return [type.aliasSymbol, type.getSymbol()].some((symbol) =>
    symbol?.declarations?.some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d)) &&
        ts
          .getJSDocTags(d)
          .some((tag) => tag.tagName.text === "opaque" && isJSDocTagAtLineStart(tag))
    )
  );
}

// ============================================================================
// Registration
// ============================================================================

globalRegistry.register(opaqueAttribute);
globalRegistry.register(opaqueIdentityAttribute);
