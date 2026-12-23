/** AST builders shared by the macros of this package. */

import * as ts from "typescript";
import type { MacroContext } from "@typesugar/core";

/** Module the emitted runtime-helper references are imported from. */
const RUNTIME_MODULE = "@typesugar/testing";

function isValidIdentifierName(name: string): boolean {
  if (name.length === 0) return false;
  let i = 0;
  for (const ch of name) {
    const cp = ch.codePointAt(0)!;
    const ok =
      i === 0
        ? ts.isIdentifierStart(cp, ts.ScriptTarget.Latest)
        : ts.isIdentifierPart(cp, ts.ScriptTarget.Latest);
    if (!ok) return false;
    i++;
  }
  // Reserved words are fine here: this is only used for property names.
  return true;
}

/**
 * Reference a runtime helper exported by @typesugar/testing, guaranteeing the
 * import (aliased if the name is taken). Returns a FRESH identifier each call:
 * `ensureImport` hands back a cached node that is also the import
 * specifier's name, and placing that one node instance in the expansion too
 * lets trivia/positions assigned to one occurrence leak into the other.
 */
export function runtimeRef(ctx: MacroContext, name: string): ts.Identifier {
  return ctx.factory.createIdentifier(ctx.ensureImport(name, RUNTIME_MODULE).text);
}

/** A property name node: a bare identifier when valid, else a string literal. */
export function propertyName(factory: ts.NodeFactory, name: string): ts.PropertyName {
  return isValidIdentifierName(name)
    ? factory.createIdentifier(name)
    : factory.createStringLiteral(name);
}

/** `const <name>[: type] = <init>;` */
export function constStatement(
  factory: ts.NodeFactory,
  name: ts.Identifier | string,
  init: ts.Expression,
  type?: ts.TypeNode,
  flags: ts.NodeFlags = ts.NodeFlags.Const
): ts.VariableStatement {
  return factory.createVariableStatement(
    undefined,
    factory.createVariableDeclarationList(
      [factory.createVariableDeclaration(name, undefined, type, init)],
      flags
    )
  );
}

/** `(() => { ...statements })()`, async + awaited when `isAsync`. */
export function iife(
  factory: ts.NodeFactory,
  statements: ts.Statement[],
  isAsync = false
): ts.Expression {
  const call = factory.createCallExpression(
    factory.createParenthesizedExpression(
      factory.createArrowFunction(
        isAsync ? [factory.createModifier(ts.SyntaxKind.AsyncKeyword)] : undefined,
        undefined,
        [],
        undefined,
        factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
        factory.createBlock(statements, true)
      )
    ),
    undefined,
    []
  );
  return isAsync ? factory.createAwaitExpression(call) : call;
}

/** Plain data -> AST literal (strings, numbers, booleans, null, undefined, arrays, objects). */
export function dataToExpression(factory: ts.NodeFactory, value: unknown): ts.Expression {
  if (value === null) return factory.createNull();
  if (value === undefined) return factory.createIdentifier("undefined");
  if (typeof value === "string") return factory.createStringLiteral(value);
  if (typeof value === "boolean") return value ? factory.createTrue() : factory.createFalse();
  if (typeof value === "number") {
    if (Number.isNaN(value)) return factory.createIdentifier("NaN");
    if (!Number.isFinite(value)) {
      const inf = factory.createIdentifier("Infinity");
      return value < 0 ? factory.createPrefixUnaryExpression(ts.SyntaxKind.MinusToken, inf) : inf;
    }
    if (value < 0 || Object.is(value, -0)) {
      return factory.createPrefixUnaryExpression(
        ts.SyntaxKind.MinusToken,
        factory.createNumericLiteral(-value)
      );
    }
    return factory.createNumericLiteral(value);
  }
  if (Array.isArray(value)) {
    return factory.createArrayLiteralExpression(value.map((v) => dataToExpression(factory, v)));
  }
  if (typeof value === "object") {
    return factory.createObjectLiteralExpression(
      Object.entries(value as Record<string, unknown>).map(([k, v]) =>
        factory.createPropertyAssignment(propertyName(factory, k), dataToExpression(factory, v))
      ),
      false
    );
  }
  throw new Error(`@typesugar/testing: cannot emit ${typeof value} as a literal`);
}
