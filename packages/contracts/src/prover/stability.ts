/**
 * What can change a value a fact talks about (BUILD-TIME ONLY).
 *
 * A proven condition loses its runtime check, so a fact may be used only where
 * it still holds. Every question here errs towards "it can change": a wrong
 * "yes" costs a runtime check, a wrong "no" removes one that can fail.
 */

import * as ts from "typescript";
import { isSyntheticNode } from "@typesugar/core";

const PRIMITIVE =
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.StringLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.BooleanLike;

/** Is every value of `type` a primitive, so that nothing can change it in place? */
export function isImmutablePrimitive(type: ts.Type): boolean {
  if (type.flags & PRIMITIVE) return true;
  // Refined<number, B> = number & { [brand] }: primitive if a member is.
  if (type.isIntersection()) return type.types.some((t) => (t.flags & PRIMITIVE) !== 0);
  return false;
}

/**
 * May a variable of `type` hold `undefined`? Asked of the checker, so it is
 * true of every type in a program without `strictNullChecks`.
 */
export function canBeNullish(checker: ts.TypeChecker, type: ts.Type): boolean {
  return checker.isTypeAssignableTo(checker.getUndefinedType(), type);
}

/** Does the body declare the parameter's name again (`var x`)? */
export function isRedeclared(checker: ts.TypeChecker, param: ts.ParameterDeclaration): boolean {
  if (isSyntheticNode(param)) return true;
  const declarations = checker.getSymbolAtLocation(param.name)?.declarations;
  return declarations === undefined || declarations.length !== 1;
}

/**
 * The variables `roots` may assign, by name (nested functions included; a name
 * they declare for themselves counts too, which can only lose a fact).
 * Undefined when anything may be assigned: a direct `eval`, or a use of
 * `arguments`, whose elements are the parameters themselves in sloppy mode.
 */
export function namesAssignedIn(roots: Iterable<ts.Node>): ReadonlySet<string> | undefined {
  const names = new Set<string>();
  let anything = false;
  const target = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) names.add(node.text);
    // `o.p = v` and the `p:` of a destructuring target assign no variable.
    else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return;
    else if (ts.isPropertyAssignment(node)) target(node.initializer);
    else ts.forEachChild(node, target);
  };
  const visit = (node: ts.Node): void => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      target(node.left);
    } else if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken)
    ) {
      target(node.operand);
    } else if (ts.isForInStatement(node) || ts.isForOfStatement(node)) {
      if (!ts.isVariableDeclarationList(node.initializer)) target(node.initializer);
    } else if (ts.isIdentifier(node) && (node.text === "eval" || node.text === "arguments")) {
      anything = true;
    }
    ts.forEachChild(node, visit);
  };
  for (const root of roots) visit(root);
  return anything ? undefined : names;
}

/** Is property `name` of `type` a plain field, not a getter? */
export function isField(type: ts.Type, name: string): boolean {
  const declarations = type.getProperty(name)?.declarations;
  return declarations !== undefined && !declarations.some(ts.isGetAccessorDeclaration);
}
