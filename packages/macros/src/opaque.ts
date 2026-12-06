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
  globalRegistry,
  hasExportModifier,
  isJSDocTagAtLineStart,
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

/**
 * Find exported standalone functions in the same source file.
 *
 * Returns a Set of function names that are exported from the file.
 */
function findExportedFunctions(sourceFile: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const stmt of sourceFile.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name && hasExportModifier(stmt)) {
      names.add(stmt.name.text);
    }
    if (ts.isVariableStatement(stmt) && hasExportModifier(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          names.add(decl.name.text);
        }
      }
    }
  }
  return names;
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
 * Find exported constants (variable declarations) whose type references the
 * opaque type name. These are treated as constant constructors (e.g., `None`).
 */
function findConstantConstructors(
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
  typeSymbol: ts.Symbol,
  methodNames: Set<string>
): Map<string, ConstructorRewrite> {
  const constructors = new Map<string, ConstructorRewrite>();

  for (const stmt of sourceFile.statements) {
    if (!ts.isVariableStatement(stmt) || !hasExportModifier(stmt)) continue;

    const isConst = (stmt.declarationList.flags & ts.NodeFlags.Const) !== 0;

    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name)) continue;
      const name = decl.name.text;

      if (methodNames.has(name)) continue;
      if (!isConstructorLike(name)) continue;
      if (!isConstantForType(checker, decl, typeSymbol)) continue;

      if (isConst && decl.initializer) {
        const initText = decl.initializer.getText();
        if (initText === "null" || initText.includes("as unknown as")) {
          constructors.set(name, {
            kind: "constant",
            value: extractConstantValue(decl.initializer),
          });
        } else {
          constructors.set(name, { kind: "constant", value: initText });
        }
      }
    }
  }

  return constructors;
}

/**
 * Extract the constant value from an initializer, stripping type assertions.
 */
function extractConstantValue(expr: ts.Expression): string {
  if (ts.isAsExpression(expr)) {
    return extractConstantValue(expr.expression);
  }
  if (ts.isParenthesizedExpression(expr)) {
    return extractConstantValue(expr.expression);
  }
  if (expr.kind === ts.SyntaxKind.NullKeyword) {
    return "null";
  }
  if (ts.isIdentifier(expr) && expr.text === "undefined") {
    return "undefined";
  }
  return expr.getText();
}

/**
 * Find exported function declarations that return the opaque type and are
 * PascalCase — treated as identity constructors (e.g., `Some`).
 */
function findFunctionConstructors(
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
  typeSymbol: ts.Symbol,
  methodNames: Set<string>
): Map<string, ConstructorRewrite> {
  const constructors = new Map<string, ConstructorRewrite>();

  for (const stmt of sourceFile.statements) {
    if (!ts.isFunctionDeclaration(stmt) || !stmt.name || !hasExportModifier(stmt)) continue;

    const name = stmt.name.text;
    if (methodNames.has(name)) continue;
    if (!isConstructorLike(name)) continue;

    const sig = checker.getSignatureFromDeclaration(stmt);
    if (!sig) continue;

    if (typeIsOpaqueType(checker.getReturnTypeOfSignature(sig), typeSymbol)) {
      constructors.set(name, { kind: "identity" });
    }
  }

  return constructors;
}

/**
 * Collect property signatures from an interface that should become accessors.
 *
 * A property named "value" on an opaque type is treated as an identity accessor
 * (the value IS the underlying representation). Other properties are noted but
 * not given automatic rewrite rules (they'd need explicit annotation).
 */
function collectInterfaceAccessors(iface: ts.InterfaceDeclaration): Map<string, AccessorRewrite> {
  const accessors = new Map<string, AccessorRewrite>();
  for (const member of iface.members) {
    if (ts.isPropertySignature(member) && member.name && ts.isIdentifier(member.name)) {
      const name = member.name.text;
      // "value" is the conventional identity accessor for opaque types
      if (name === "value") {
        accessors.set(name, { kind: "identity" });
      }
    }
  }
  return accessors;
}

/**
 * Resolve the source module specifier for the current file.
 *
 * Attempts to use the file's path relative to the package to construct
 * a reasonable module identifier. Falls back to the file path.
 */
export function resolveSourceModule(sourceFile: ts.SourceFile): string {
  const filePath = sourceFile.fileName.replace(/\\/g, "/");

  // Try to extract a @typesugar package path from the file path
  // e.g., ".../packages/fp/src/data/option.ts" → "@typesugar/fp/data/option"
  const packagesMatch = /\/packages\/([^/]+)\/src\/(.+?)(?:\.[^/.]+)?$/.exec(filePath);
  if (packagesMatch) {
    const [, pkg, relPath] = packagesMatch;
    return `@typesugar/${pkg}/${relPath}`;
  }

  // Fallback: return the raw file path (works for transparent scope checks)
  return filePath;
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

  // 3. Find companion functions in the same file
  const exportedFunctions = findExportedFunctions(sourceFile);

  // 4. Match interface methods to standalone functions
  const methods = new Map<string, string>();
  for (const methodName of methodNames) {
    if (exportedFunctions.has(methodName)) {
      methods.set(methodName, methodName);
    }
  }

  // 5. Find constructors (PascalCase functions/constants that return the type)
  const fnConstructors = findFunctionConstructors(sourceFile, checker, typeSymbol, methodNameSet);
  const constConstructors = findConstantConstructors(
    sourceFile,
    checker,
    typeSymbol,
    methodNameSet
  );
  const constructors = new Map<string, ConstructorRewrite>([
    ...fnConstructors,
    ...constConstructors,
  ]);

  // 6. Collect accessor rewrites from property signatures
  const accessors = collectInterfaceAccessors(target);

  return {
    typeName,
    underlyingTypeText,
    sourceModule: resolveSourceModule(sourceFile),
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
