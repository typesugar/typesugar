/**
 * Optional chains as the source has them (`a?.b.c()`), and what the checker's
 * types say at a link of one.
 *
 * A link has the chain's `?.` in front of it or continues the chain after one
 * further back. Either way it never sees a value that was missing, so the type
 * it reads from has no `undefined` for that. Everything that asks what a method
 * after a `?.` is (the rewrites, the walk that recovers the type of a chained
 * call, the editor's rules and the unused-import check) goes by {@link linkedType},
 * so that they agree.
 */

import * as ts from "typescript";
import { isSyntheticNode } from "./ast-utils.js";
import { withoutShortCircuit } from "./checker-internals.js";

/** A step of a chain: a member read, or a call. */
export type ChainLink =
  | ts.PropertyAccessExpression
  | ts.ElementAccessExpression
  | ts.CallExpression;

export function isLink(n: ts.Node): n is ChainLink {
  return (
    ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n) || ts.isCallExpression(n)
  );
}

/** Is `n` a step of an optional chain, with a `?.` of its own or after one? */
export function isOptionalLink(n: ts.Node): n is ChainLink {
  return (n.flags & ts.NodeFlags.OptionalChain) !== 0 && isLink(n);
}

/** `e` without the `!`s after it, which don't end a chain (parentheses do). */
export function skipNonNull(e: ts.Expression): ts.Expression {
  while (ts.isNonNullExpression(e)) e = e.expression;
  return e;
}

/** The link that continues `n`'s optional chain without a `?.` of its own (`.k` in `o?.b.k`). */
export function nextLink(n: ts.Node): ChainLink | undefined {
  let child = n;
  while (
    child.parent &&
    ts.isNonNullExpression(child.parent) &&
    child.parent.expression === child
  ) {
    child = child.parent;
  }
  const parent = child.parent;
  return parent && isOptionalLink(parent) && parent.expression === child && !parent.questionDotToken
    ? parent
    : undefined;
}

/**
 * The link with the `?.` that decides whether `e` is reached: the nearest at `e`
 * or further back in its chain. `o?.b` for `o?.b.k()`. Undefined when `e` ends no
 * optional chain.
 */
export function questionOf(e: ts.Expression): ChainLink | undefined {
  for (let link = skipNonNull(e); isOptionalLink(link); link = skipNonNull(link.expression)) {
    if (link.questionDotToken) return link;
  }
  return undefined;
}

/**
 * The type of the value that `link` reads from or calls, where `type` is what the
 * checker gives for the expression before it. After its own `?.` that is never
 * `null` or `undefined`; further on in a chain it has a `null` or `undefined` that
 * is declared, and not the `undefined` for a chain that was cut short.
 */
export function linkedType(checker: ts.TypeChecker, link: ChainLink, type: ts.Type): ts.Type {
  if (link.questionDotToken) return checker.getNonNullableType(type);
  return link.flags & ts.NodeFlags.OptionalChain ? withoutShortCircuit(checker, type) : type;
}

/** `UserOps` in `UserOps.label`, and `label` itself. Undefined for a member of a value. */
export function rootIdentifier(callee: ts.Expression): ts.Identifier | undefined {
  while (ts.isPropertyAccessExpression(callee)) callee = callee.expression;
  return ts.isIdentifier(callee) ? callee : undefined;
}

/** Does TypeScript narrow `e` by a test of it: `a`, `this.b`, `a?.b`, `a[0]`, `a[key]`, `a!`? */
export function isReference(e: ts.Expression): boolean {
  if (isSyntheticNode(e)) return false;
  if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e)) {
    return isReference(e.expression);
  }
  if (ts.isIdentifier(e) || e.kind === ts.SyntaxKind.ThisKeyword || ts.isMetaProperty(e))
    return true;
  const isRead =
    ts.isPropertyAccessExpression(e) ||
    (ts.isElementAccessExpression(e) &&
      (ts.isStringLiteralLike(e.argumentExpression) ||
        ts.isNumericLiteral(e.argumentExpression) ||
        rootIdentifier(e.argumentExpression) !== undefined));
  if (!isRead) return false;
  return e.expression.kind === ts.SyntaxKind.SuperKeyword || isReference(e.expression);
}
