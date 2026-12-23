/**
 * Where a call's `any` comes from. Until a `let:` block is expanded, nothing
 * declares its bindings, so the checker gives them the type `any`. Their real
 * type is known, and what the block expands to is checked with it. Of any other
 * `any`, nothing will ever say what it is.
 */

import * as ts from "typescript";
import { isSyntheticNode } from "@typesugar/core";
import { isTypeReference, mentions } from "./type-arguments.js";

/** `"binding"`: only from `let:` bindings that have a type. `"none"`: from nothing in the expression. */
type AnySource = "none" | "binding" | "unknown";

/** Is every `any` in `values` the binding of a `let:` block, whose type is known? */
export function readsBindingsOnly(
  checker: ts.TypeChecker,
  values: readonly ts.Expression[]
): boolean {
  return sourceOfAny(values, { checker, names: new Map() }) === "binding";
}

interface Search {
  readonly checker: ts.TypeChecker;
  /** What is known of each declaration, or value bound to a name. `"unknown"` while it is looked at. */
  readonly names: Map<ts.Node, AnySource>;
}

function sourceOfAny(parts: readonly ts.Expression[], search: Search): AnySource {
  const sources = new Set(parts.map((part) => sourceInExpression(part, search)));
  return sources.has("unknown") ? "unknown" : sources.has("binding") ? "binding" : "none";
}

/** {@link sourceOfAny} for an expression whose type has `any` in it, which `parts` must explain. */
function from(parts: readonly ts.Expression[], search: Search): AnySource {
  const source = sourceOfAny(parts, search);
  return source === "none" ? "unknown" : source;
}

function sourceInExpression(e: ts.Expression, search: Search): AnySource {
  const { checker } = search;
  if (isSyntheticNode(e)) return "none";
  if (ts.isObjectLiteralExpression(e)) {
    const parts = e.properties.map((p) =>
      ts.isShorthandPropertyAssignment(p)
        ? sourceOfName(p.name, checker.getShorthandAssignmentValueSymbol(p), search)
        : ts.isPropertyAssignment(p)
          ? sourceInExpression(p.initializer, search)
          : ts.isSpreadAssignment(p)
            ? sourceInExpression(p.expression, search)
            : "none"
    );
    return parts.find((p) => p === "unknown") ?? parts.find((p) => p === "binding") ?? "none";
  }
  if (ts.isArrayLiteralExpression(e)) return sourceOfAny(e.elements, search);
  if (ts.isSpreadElement(e) || ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e)) {
    return sourceInExpression(e.expression, search);
  }
  if (ts.isArrowFunction(e)) {
    return ts.isBlock(e.body) ? "none" : sourceInExpression(e.body, search);
  }
  if (!mentions(checker, checker.getTypeAtLocation(e), ts.TypeFlags.Any)) return "none";
  if (ts.isIdentifier(e)) return sourceOfName(e, checker.getSymbolAtLocation(e), search);
  if (ts.isAwaitExpression(e)) return sourceInExpression(e.expression, search);
  // A member of an `any` is one too; one of anything else is declared as `any`.
  if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) {
    return from([e.expression], search);
  }
  if (ts.isCallExpression(e)) return sourceInCall(e, search);
  if (ts.isConditionalExpression(e)) return from([e.whenTrue, e.whenFalse], search);
  if (ts.isBinaryExpression(e)) return from([e.left, e.right], search);
  return "unknown";
}

/** `any` from what is passed to the call or it is a method of, unless the function is declared to return it. */
function sourceInCall(call: ts.CallExpression, search: Search, except?: ts.Node): AnySource {
  const { checker } = search;
  const callee = call.expression;
  const returned = checker.getResolvedSignature(call)?.getDeclaration()?.type;
  if (!except && returned && !isSyntheticNode(returned)) {
    if (checker.getTypeFromTypeNode(returned).flags & ts.TypeFlags.Any) return "unknown";
  }
  const on = ts.isPropertyAccessExpression(callee) ? callee.expression : callee;
  return from([on, ...call.arguments.filter((arg) => arg !== except)], search);
}

function sourceOfName(
  name: ts.Identifier,
  symbol: ts.Symbol | undefined,
  search: Search
): AnySource {
  const from = symbol ? symbol.valueDeclaration : boundTo(name);
  if (!from || isSyntheticNode(from)) return "unknown";
  const known = search.names.get(from);
  if (known) return known;
  search.names.set(from, "unknown");
  const source = symbol
    ? sourceOfDeclaration(from as ts.Declaration, search)
    : sourceOfBinding(from as ts.Expression, search);
  search.names.set(from, source);
  return source;
}

/** For a name that a `let:` block binds to one of `bound`. */
function sourceOfBinding(bound: ts.Expression, search: Search): AnySource {
  if (sourceInExpression(bound, search) === "unknown") return "unknown";
  // `b.v` is an `any` when `b` is bound to one of a `{ v: any }[]`.
  const type = search.checker.getTypeAtLocation(bound);
  return !(type.flags & ts.TypeFlags.Any) && holdsAny(search.checker, type) ? "unknown" : "binding";
}

function sourceOfDeclaration(value: ts.Declaration, search: Search): AnySource {
  const decl = ts.isBindingElement(value) ? ts.walkUpBindingElementsAndPatterns(value) : value;
  if (ts.isVariableDeclaration(decl) && !decl.type) {
    const list = decl.parent.parent;
    const from = decl.initializer ?? (ts.isForOfStatement(list) ? list.expression : undefined);
    return from ? sourceInExpression(from, search) : "unknown";
  }
  // `x` in `xs.map((x) => f(x))`: its type comes from the call the function is passed to.
  const fn = decl.parent;
  return ts.isParameter(decl) && !decl.type && ts.isCallExpression(fn.parent)
    ? sourceInCall(fn.parent, search, fn)
    : "unknown";
}

/** Is there an `any` in a type argument or a property of `type`, or in one of theirs? */
function holdsAny(checker: ts.TypeChecker, type: ts.Type, seen = new Set<ts.Type>()): boolean {
  if (type.flags & ts.TypeFlags.Any) return true;
  if (seen.has(type) || seen.size > 100) return false;
  seen.add(type);
  const holds = (t: ts.Type) => holdsAny(checker, t, seen);
  if (type.isUnionOrIntersection()) return type.types.some(holds);
  if (!(type.flags & ts.TypeFlags.Object)) return false;
  if (isTypeReference(type) && checker.getTypeArguments(type).some(holds)) return true;
  if (checker.isArrayType(type) || checker.isTupleType(type)) return false;
  return type.getProperties().some((p) => holds(checker.getTypeOfSymbol(p)));
}

/**
 * What a `let:` block binds the undeclared `name` to: `xs` in `name << xs`, or
 * `x` in `name = x`. By its spelling, as the block's expansion binds it.
 */
function boundTo(name: ts.Identifier): ts.Expression | undefined {
  const { LessThanLessThanToken, EqualsToken } = ts.SyntaxKind;
  let bound: ts.Expression | undefined;
  const search = (node: ts.Node): void => {
    if (node.pos >= name.pos || ts.isFunctionLike(node)) return;
    if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === LessThanLessThanToken ||
        node.operatorToken.kind === EqualsToken) &&
      ts.isIdentifier(node.left) &&
      node.left.text === name.text &&
      node.end <= name.pos
    ) {
      bound = node.right;
    }
    ts.forEachChild(node, search);
  };
  for (let scope: ts.Node = name; scope.parent && !bound; scope = scope.parent) {
    if (ts.isBlock(scope.parent) || ts.isSourceFile(scope.parent)) {
      scope.parent.statements.filter(ts.isLabeledStatement).forEach(search);
    }
  }
  return bound;
}
