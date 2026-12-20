/**
 * The tests around a piece of source code that narrow a name in it otherwise
 * than the source's checker, or a `typeof` query on it, can tell
 * (PEP-060 item 3 W2).
 *
 * By syntax only, so kept per source node. A name here is its text, within one
 * function: another variable of that name in it only makes the caller careful
 * once too often, since nothing is decided about a type from it.
 */

import * as ts from "typescript";

interface Tests {
  /**
   * For each name, what it or a property of it is compared with. `cur` in
   * `cur?.id === u.id` is narrowed by the type of `u.id`, which the source's
   * checker may not know.
   */
  readonly compared: ReadonlyMap<string, readonly ts.Expression[]>;
  /**
   * The paths (`u.address`) that TypeScript narrows for `u.address.city` as a
   * value, and not in `typeof u.address.city`: those tested through a `?.`
   * after them, or through a const that holds the test.
   */
  readonly valueOnly: ReadonlySet<string>;
}

const testsOf = new WeakMap<ts.Node, Tests>();

/** What the source compares `name`, or a property of it, with around it. */
export function comparedWith(name: ts.Identifier): readonly ts.Expression[] {
  return testsAround(name).compared.get(name.text) ?? [];
}

/**
 * Can `typeof path`, written at `location`, be wider than `path` is there?
 * Not for a plain name.
 */
export function isWiderInTypeof(path: ts.Expression, location: ts.Node): boolean {
  const { valueOnly } = testsAround(location);
  if (valueOnly.size === 0) return false;
  for (let e = path; ts.isPropertyAccessExpression(e); e = e.expression) {
    const text = pathOf(e);
    if (text !== undefined && valueOnly.has(text)) return true;
  }
  return false;
}

function testsAround(n: ts.Node): Tests {
  const region = regionOf(n);
  let tests = testsOf.get(region);
  if (!tests) testsOf.set(region, (tests = collect(region)));
  return tests;
}

/** The outermost function around `n`, up to its class's member, or else its statement. */
function regionOf(n: ts.Node): ts.Node {
  let region = n;
  for (let p = n; p && !ts.isSourceFile(p); p = p.parent) {
    region = p;
    if (ts.isClassElement(p)) break;
  }
  return region;
}

function collect(region: ts.Node): Tests {
  const compared = new Map<string, ts.Expression[]>();
  const valueOnly = new Set<string>();
  const compare = (e: ts.Expression, to: ts.Expression): void => {
    const root = rootOf(e);
    if (!root) return;
    const all = compared.get(root);
    if (all) all.push(to);
    else compared.set(root, [to]);
  };
  // `const isHome = u.address.kind === "home"`, then `if (isHome)`.
  const held = (e: ts.Expression): void => {
    const path = pathOf(e);
    if (path !== undefined) {
      const steps = path.split(".");
      for (let i = 2; i <= steps.length; i++) valueOnly.add(steps.slice(0, i).join("."));
    } else if (
      ts.isParenthesizedExpression(e) ||
      ts.isNonNullExpression(e) ||
      ts.isTypeOfExpression(e)
    ) {
      held(e.expression);
    } else if (ts.isPrefixUnaryExpression(e)) {
      held(e.operand);
    } else if (ts.isBinaryExpression(e) && !isValueOnly(e.operatorToken.kind)) {
      held(e.left);
      held(e.right);
    } else if (ts.isCallExpression(e)) {
      // A type predicate's argument, not a method's.
      if (ts.isIdentifier(e.expression)) e.arguments.forEach((a) => pathOf(a) && held(a));
    }
  };
  // Iterative: a generated-looking sum can be thousands of operators deep.
  const pending: ts.Node[] = [region];
  while (pending.length > 0) {
    const n = pending.pop()!;
    if (ts.isTypeNode(n)) continue;
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken.kind;
      if (isEquality(op)) {
        compare(n.left, n.right);
        compare(n.right, n.left);
      } else if (
        op === ts.SyntaxKind.InstanceOfKeyword ||
        op === ts.SyntaxKind.InKeyword ||
        op === ts.SyntaxKind.EqualsToken
      ) {
        compare(n.left, n.right);
        if (op === ts.SyntaxKind.InKeyword) compare(n.right, n.left);
      }
    } else if (ts.isSwitchStatement(n)) {
      for (const c of n.caseBlock.clauses) {
        if (!ts.isCaseClause(c)) continue;
        compare(n.expression, c.expression);
        compare(c.expression, n.expression);
      }
    } else if (ts.isCallExpression(n) && isTest(n)) {
      for (const a of n.arguments) compare(a, n.expression);
    } else if (ts.isVariableDeclaration(n) && n.initializer) {
      // `const cur: User | undefined = u` narrows `cur` as an assignment does.
      if (n.type && ts.isIdentifier(n.name)) compare(n.name, n.initializer);
      if (ts.getCombinedNodeFlags(n) & ts.NodeFlags.Const) held(n.initializer);
    }
    if (
      (ts.isPropertyAccessExpression(n) ||
        ts.isElementAccessExpression(n) ||
        ts.isCallExpression(n)) &&
      n.flags & ts.NodeFlags.OptionalChain
    ) {
      const path = pathOf(n.expression);
      if (path?.includes(".")) valueOnly.add(path);
    }
    ts.forEachChild(n, (c) => {
      pending.push(c);
    });
  }
  return { compared, valueOnly };
}

/** `+`, `<`, `=`: no test of what a type is. */
function isValueOnly(op: ts.SyntaxKind): boolean {
  return (
    (op >= ts.SyntaxKind.PlusToken && op <= ts.SyntaxKind.CaretToken) ||
    (op >= ts.SyntaxKind.LessThanToken && op <= ts.SyntaxKind.GreaterThanEqualsToken) ||
    (op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment)
  );
}

function isEquality(op: ts.SyntaxKind): boolean {
  return op >= ts.SyntaxKind.EqualsEqualsToken && op <= ts.SyntaxKind.ExclamationEqualsEqualsToken;
}

/** `is(x)` where its answer decides, or as a statement (an assertion function). */
function isTest(call: ts.CallExpression): boolean {
  let n: ts.Node = call;
  while (ts.isParenthesizedExpression(n.parent) || ts.isPrefixUnaryExpression(n.parent)) {
    n = n.parent;
  }
  const p = n.parent;
  return (
    ts.isExpressionStatement(p) ||
    ts.isIfStatement(p) ||
    ts.isIterationStatement(p, false) ||
    (ts.isConditionalExpression(p) && p.condition === n) ||
    (ts.isBinaryExpression(p) &&
      (p.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
        p.operatorToken.kind === ts.SyntaxKind.BarBarToken))
  );
}

/** `u.address.city`, with or without `?.` and `!`; undefined for anything but names. */
function pathOf(e: ts.Expression): string | undefined {
  const steps: string[] = [];
  for (;;) {
    if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e)) e = e.expression;
    else if (ts.isPropertyAccessExpression(e)) {
      steps.unshift(e.name.text);
      e = e.expression;
    } else break;
  }
  if (!ts.isIdentifier(e)) return undefined;
  steps.unshift(e.text);
  return steps.join(".");
}

/** `cur` in `cur?.id`, `cur.xs[0]!`, `typeof cur`; undefined where a call is read. */
function rootOf(e: ts.Expression): string | undefined {
  while (
    ts.isPropertyAccessExpression(e) ||
    ts.isElementAccessExpression(e) ||
    ts.isNonNullExpression(e) ||
    ts.isParenthesizedExpression(e) ||
    ts.isTypeOfExpression(e) ||
    ts.isAsExpression(e) ||
    ts.isSatisfiesExpression(e)
  ) {
    e = e.expression;
  }
  return ts.isIdentifier(e) ? e.text : undefined;
}
