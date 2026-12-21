/**
 * The tests around a piece of source code that narrow a name in it otherwise
 * than the source's checker, or a `typeof` query on it, can tell
 * (PEP-060 item 3 W2).
 *
 * By syntax, and a name by the symbol the checker resolves it to, so kept per
 * checker and source node. A path that a `?.` test reads (`u.address`) is its
 * text, within one function: another variable of that name in it only makes
 * the caller careful once too often, since nothing is decided about a type
 * from it.
 */

import * as ts from "typescript";
import { isSyntheticNode } from "@typesugar/core";

interface Tests {
  /**
   * For each variable (or property of `this`), what it or a property of it is
   * compared with. `cur` in `cur?.id === u.id` is narrowed by the type of
   * `u.id`, which the source's checker may not know.
   */
  readonly compared: ReadonlyMap<ts.Symbol, readonly Comparison[]>;
  /** For each variable (or property of `this`), the pattern matches that read it. */
  readonly matched: ReadonlyMap<ts.Symbol, readonly ts.SwitchStatement[]>;
  /**
   * The paths (`u.address`) that TypeScript narrows for `u.address.city` as a
   * value, and not in `typeof u.address.city`: those tested through a `?.`
   * after them, or through a const that holds the test. With the calls that
   * do so only when they are type predicates; none when there is another test.
   */
  readonly valueOnly: ReadonlyMap<string, readonly ts.CallExpression[]>;
}

interface Comparison {
  /** What the name is compared with or assigned. */
  readonly to: ts.Expression;
  /** The test or assignment, which narrows only in its own function. */
  readonly at: ts.Node;
}

const testsOf = new WeakMap<ts.TypeChecker, WeakMap<ts.Node, Tests>>();

/** What the source compares `e` (`cur`, `this.cur`), or a property of it, with around it. */
export function comparedWith(
  checker: ts.TypeChecker,
  e: ts.Identifier | ts.PropertyAccessExpression
): readonly ts.Expression[] {
  const root = symbolOfRoot(checker, e);
  const all = (root && testsAround(checker, e).compared.get(root)) || [];
  return all.filter((c) => encloses(functionOf(c.at), e)).map((c) => c.to);
}

/**
 * The `match: switch (x) { case { kind: "user" }: … }` blocks in the function
 * around `e` whose `x` reads `e` (`cur`, `this.cur`) or a property of it. To
 * the source's checker such a case is a comparison with an object, and once
 * expanded a test of `kind`.
 */
export function matchesOn(
  checker: ts.TypeChecker,
  e: ts.Identifier | ts.PropertyAccessExpression
): readonly ts.SwitchStatement[] {
  const root = symbolOfRoot(checker, e);
  const all = (root && testsAround(checker, e).matched.get(root)) || [];
  return all.filter((n) => encloses(functionOf(n), e));
}

/** The function `n` is in; the source file at top level. */
function functionOf(n: ts.Node): ts.Node {
  let p = n.parent;
  while (p && !ts.isFunctionLike(p) && !ts.isSourceFile(p)) p = p.parent;
  return p ?? n;
}

function encloses(outer: ts.Node, n: ts.Node): boolean {
  for (let p: ts.Node | undefined = n; p; p = p.parent) if (p === outer) return true;
  return false;
}

/**
 * Can `typeof path`, written at `location`, be wider than `path` is there?
 * Not for a plain name.
 */
export function isWiderInTypeof(
  checker: ts.TypeChecker,
  path: ts.Expression,
  location: ts.Node,
  isPredicate: (call: ts.CallExpression) => boolean
): boolean {
  const { valueOnly } = testsAround(checker, location);
  if (valueOnly.size === 0) return false;
  for (let e = path; ts.isPropertyAccessExpression(e); e = e.expression) {
    const calls = valueOnly.get(pathOf(e) ?? "");
    if (calls && (calls.length === 0 || calls.some(isPredicate))) return true;
  }
  return false;
}

function testsAround(checker: ts.TypeChecker, n: ts.Node): Tests {
  const region = regionOf(n);
  let ofChecker = testsOf.get(checker);
  if (!ofChecker) testsOf.set(checker, (ofChecker = new WeakMap()));
  let tests = ofChecker.get(region);
  if (!tests) ofChecker.set(region, (tests = collect(checker, region)));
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

function collect(checker: ts.TypeChecker, region: ts.Node): Tests {
  const compared = new Map<ts.Symbol, Comparison[]>();
  const matched = new Map<ts.Symbol, ts.SwitchStatement[]>();
  const valueOnly = new Map<string, ts.CallExpression[]>();
  const compare = (e: ts.Expression, to: ts.Expression, at: ts.Node): void => {
    const root = symbolOfRoot(checker, e);
    if (!root) return;
    const all = compared.get(root);
    if (all) all.push({ to, at });
    else compared.set(root, [{ to, at }]);
  };
  const assign = (target: ts.Expression, to: ts.Expression, at: ts.Node): void => {
    if (narrowsByAssignment(checker, target)) compare(target, to, at);
  };
  // `const same = a === b`: a test only if `same` is tested.
  const heldTests: Array<{ name: ts.Identifier; test: ts.BinaryExpression }> = [];
  const compareIn = (n: ts.BinaryExpression, both: boolean): void => {
    if (!isTest(n)) {
      const holder = holderOf(n);
      if (holder) heldTests.push({ name: holder, test: n });
      return;
    }
    compare(n.left, n.right, n);
    if (both) compare(n.right, n.left, n);
  };
  const addPath = (path: string, call?: ts.CallExpression): void => {
    const calls = valueOnly.get(path);
    if (!call) valueOnly.set(path, []);
    else if (!calls) valueOnly.set(path, [call]);
    else if (calls.length > 0) calls.push(call);
  };
  // `const isHome = u.address.kind === "home"`, then `if (isHome)`.
  const held = (e: ts.Expression, call?: ts.CallExpression): void => {
    const path = pathOf(e);
    if (path !== undefined) {
      const steps = path.split(".");
      for (let i = 2; i <= steps.length; i++) addPath(steps.slice(0, i).join("."), call);
    } else if (
      ts.isParenthesizedExpression(e) ||
      ts.isNonNullExpression(e) ||
      ts.isTypeOfExpression(e)
    ) {
      held(e.expression, call);
    } else if (ts.isPrefixUnaryExpression(e)) {
      held(e.operand, call);
    } else if (ts.isBinaryExpression(e) && !isValueOnly(e.operatorToken.kind)) {
      held(e.left, call);
      held(e.right, call);
    } else if (ts.isCallExpression(e)) {
      for (const a of e.arguments) if (pathOf(a) !== undefined) held(a, e);
    }
  };
  const consts: Array<{ name: ts.Identifier; initializer: ts.Expression }> = [];
  const tested = new Set<ts.Symbol>();
  const destructured: ts.Symbol[][] = [];
  // Iterative: a sum can be thousands of operators deep.
  const pending: ts.Node[] = [region];
  while (pending.length > 0) {
    const n = pending.pop()!;
    if (ts.isTypeNode(n)) continue;
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken.kind;
      if (isEquality(op) || op === ts.SyntaxKind.InKeyword) {
        compareIn(n, true);
      } else if (op === ts.SyntaxKind.InstanceOfKeyword) {
        compareIn(n, false);
      } else if (
        op === ts.SyntaxKind.EqualsToken ||
        op === ts.SyntaxKind.QuestionQuestionEqualsToken ||
        op === ts.SyntaxKind.BarBarEqualsToken ||
        op === ts.SyntaxKind.AmpersandAmpersandEqualsToken
      ) {
        for (const target of targetsOf(n.left)) assign(target, n.right, n);
      }
    } else if (ts.isForOfStatement(n) && !ts.isVariableDeclarationList(n.initializer)) {
      for (const target of targetsOf(n.initializer)) assign(target, n.expression, n);
    } else if (ts.isSwitchStatement(n) && isPatternMatch(n)) {
      const root = symbolOfRoot(checker, n.expression);
      if (root) matched.set(root, [...(matched.get(root) ?? []), n]);
    } else if (ts.isSwitchStatement(n)) {
      for (const c of n.caseBlock.clauses) {
        if (!ts.isCaseClause(c)) continue;
        compare(n.expression, c.expression, n);
        compare(c.expression, n.expression, n);
      }
    } else if (ts.isCallExpression(n) && isTest(n)) {
      // What `includes(roles, s)` says of `s` can depend on `roles`.
      for (const a of n.arguments) {
        compare(a, n.expression, n);
        for (const other of n.arguments) if (other !== a) compare(a, other, n);
      }
    } else if (ts.isVariableDeclaration(n) && n.initializer && ts.isIdentifier(n.name)) {
      // `const cur: User | undefined = u` narrows `cur` as an assignment does.
      if (n.type) assign(n.name, n.initializer, n);
      else if (ts.getCombinedNodeFlags(n) & ts.NodeFlags.Const) {
        consts.push({ name: n.name, initializer: n.initializer });
      }
    } else if (ts.isObjectBindingPattern(n)) {
      destructured.push(
        n.elements.flatMap((b) => (ts.isIdentifier(b.name) && symbolOfRoot(checker, b.name)) || [])
      );
    } else if (ts.isIdentifier(n) && isTest(n)) {
      const symbol = symbolOfRoot(checker, n);
      if (symbol) tested.add(symbol);
    }
    if (
      (ts.isPropertyAccessExpression(n) ||
        ts.isElementAccessExpression(n) ||
        ts.isCallExpression(n)) &&
      n.flags & ts.NodeFlags.OptionalChain
    ) {
      const path = pathOf(n.expression);
      const test = path?.includes(".") ? testReading(n) : undefined;
      if (path && test) addPath(path, test === "condition" ? undefined : test);
    }
    ts.forEachChild(n, (c) => {
      pending.push(c);
    });
  }
  for (const c of consts) {
    const symbol = symbolOfRoot(checker, c.name);
    if (symbol && tested.has(symbol)) held(c.initializer);
  }
  for (const { name, test } of heldTests) {
    const symbol = symbolOfRoot(checker, name);
    if (!symbol || !tested.has(symbol)) continue;
    compare(test.left, test.right, test);
    if (test.operatorToken.kind !== ts.SyntaxKind.InstanceOfKeyword) {
      compare(test.right, test.left, test);
    }
  }
  // `({ kind, v })`: a test of `kind` narrows `v`.
  for (const names of destructured) {
    const all = names.flatMap((name) => compared.get(name) ?? []);
    if (all.length > 0) for (const name of names) compared.set(name, all);
    const matches = names.flatMap((name) => matched.get(name) ?? []);
    if (matches.length > 0) for (const name of names) matched.set(name, matches);
  }
  return { compared, matched, valueOnly };
}

/**
 * `match: switch (x) { case { … }: }`. A case that is a literal or a constant
 * is a comparison like any other. By the label, which is syntax: where another
 * `match:` label than the macro's is on a `switch`, its types are only written
 * more carefully than they need to be.
 */
function isPatternMatch(n: ts.SwitchStatement): boolean {
  if (!ts.isLabeledStatement(n.parent) || n.parent.label.text !== "match") return false;
  const isConstant = (e: ts.Expression): boolean =>
    ts.isParenthesizedExpression(e)
      ? isConstant(e.expression)
      : ts.isLiteralExpression(e) ||
        ts.isPrefixUnaryExpression(e) ||
        pathOf(e) !== undefined ||
        e.kind === ts.SyntaxKind.NullKeyword ||
        e.kind === ts.SyntaxKind.TrueKeyword ||
        e.kind === ts.SyntaxKind.FalseKeyword;
  return n.caseBlock.clauses.some((c) => ts.isCaseClause(c) && !isConstant(c.expression));
}

/** `has` in `const has = u.nick !== null && ok`. */
function holderOf(test: ts.Expression): ts.Identifier | undefined {
  let n: ts.Node = test;
  while (
    ts.isParenthesizedExpression(n.parent) ||
    (ts.isPrefixUnaryExpression(n.parent) &&
      n.parent.operator === ts.SyntaxKind.ExclamationToken) ||
    (ts.isBinaryExpression(n.parent) &&
      (n.parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
        n.parent.operatorToken.kind === ts.SyntaxKind.BarBarToken))
  ) {
    n = n.parent;
  }
  const d = n.parent;
  return ts.isVariableDeclaration(d) &&
    d.initializer === n &&
    ts.isIdentifier(d.name) &&
    ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const
    ? d.name
    : undefined;
}

/** The names and properties that `({ a: x, b: [o.y] } = …)` assigns. */
/**
 * Can assigning `target` give it another type than it is declared with? As
 * TypeScript's assignment narrowing: only for a union, or an `unknown`, `any`
 * or type parameter. A `balance: Rational` that `balance = balance + m`
 * assigns is still a `Rational`. By the declared type of the target's symbol;
 * true where there is none.
 */
function narrowsByAssignment(checker: ts.TypeChecker, target: ts.Expression): boolean {
  const symbol =
    ts.isIdentifier(target) && ts.isShorthandPropertyAssignment(target.parent)
      ? checker.getShorthandAssignmentValueSymbol(target.parent)
      : checker.getSymbolAtLocation(target);
  if (!symbol) return true;
  const type = checker.getTypeOfSymbol(symbol);
  const open = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Instantiable;
  return type.isUnion() || (type.flags & open) !== 0;
}

function targetsOf(e: ts.Expression): readonly ts.Expression[] {
  if (ts.isParenthesizedExpression(e)) return targetsOf(e.expression);
  if (ts.isArrayLiteralExpression(e)) return e.elements.flatMap(targetsOf);
  if (ts.isSpreadElement(e)) return targetsOf(e.expression);
  // `[x = 1]`
  if (ts.isBinaryExpression(e)) return targetsOf(e.left);
  if (!ts.isObjectLiteralExpression(e)) return [e];
  return e.properties.flatMap((p) =>
    ts.isPropertyAssignment(p)
      ? targetsOf(p.initializer)
      : ts.isShorthandPropertyAssignment(p)
        ? p.name
        : ts.isSpreadAssignment(p)
          ? targetsOf(p.expression)
          : []
  );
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

/**
 * Does `e`'s truth decide something here: `is(x)` in a condition, in `&&` or
 * `||`, in a `match`'s `.if(…)`, or as a statement (an assertion function)?
 */
function isTest(e: ts.Expression): boolean {
  let n: ts.Node = e;
  while (ts.isParenthesizedExpression(n.parent)) n = n.parent;
  const p = n.parent;
  return (
    (ts.isPrefixUnaryExpression(p) && p.operator === ts.SyntaxKind.ExclamationToken) ||
    ts.isExpressionStatement(p) ||
    ts.isIfStatement(p) ||
    ts.isIterationStatement(p, false) ||
    ts.isCaseClause(p) ||
    (ts.isCallExpression(p) &&
      ts.isPropertyAccessExpression(p.expression) &&
      p.expression.name.text === "if") ||
    (ts.isConditionalExpression(p) && p.condition === n) ||
    // `invariant(x === y)`, an assertion function; `(log(), x === y)`.
    (ts.isCallExpression(p) &&
      p.arguments.some((a) => a === n) &&
      ts.isExpressionStatement(p.parent)) ||
    (ts.isBinaryExpression(p) &&
      p.operatorToken.kind === ts.SyntaxKind.CommaToken &&
      p.right === n &&
      isTest(p)) ||
    (ts.isBinaryExpression(p) &&
      (p.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
        p.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
        isEquality(p.operatorToken.kind)))
  );
}

/**
 * What tests the optional chain that `n` is in: a condition
 * (`u.address?.kind === "home"`, `!u.address?.zip`), or a call that does if it
 * is a type predicate (`isHome(u.address?.kind)`). Nothing for a plain read,
 * such as `u.address?.city ?? ""`.
 */
function testReading(n: ts.Expression): "condition" | ts.CallExpression | undefined {
  let e = n;
  for (;;) {
    const p = e.parent;
    const isPart =
      ((ts.isPropertyAccessExpression(p) ||
        ts.isElementAccessExpression(p) ||
        ts.isCallExpression(p)) &&
        p.expression === e) ||
      ts.isParenthesizedExpression(p) ||
      ts.isNonNullExpression(p) ||
      ts.isTypeOfExpression(p) ||
      (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken);
    if (!isPart) break;
    e = p as ts.Expression;
  }
  const p = e.parent;
  if (ts.isSwitchStatement(p)) return "condition";
  if (ts.isCallExpression(p)) return isTest(p) ? p : undefined;
  const op = ts.isBinaryExpression(p) ? p.operatorToken.kind : undefined;
  const compares =
    op !== undefined &&
    (isEquality(op) || op === ts.SyntaxKind.InstanceOfKeyword || op === ts.SyntaxKind.InKeyword);
  const test = compares ? (p as ts.Expression) : e;
  // `yield: u.address?.city`
  if (ts.isExpressionStatement(test.parent)) return undefined;
  return isTest(test) ? "condition" : undefined;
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
  if (!ts.isIdentifier(e) && e.kind !== ts.SyntaxKind.ThisKeyword) return undefined;
  steps.unshift(ts.isIdentifier(e) ? e.text : "this");
  return steps.join(".");
}

/**
 * The variable `cur` in `cur?.id`, `cur.xs[0]!` and `typeof cur`, or the
 * property `this.cur` in `this.cur.id`, by the checker's symbol; undefined
 * where a call is read, or the name resolves to nothing.
 */
function symbolOfRoot(checker: ts.TypeChecker, e: ts.Expression): ts.Symbol | undefined {
  while (
    ts.isPropertyAccessExpression(e) ||
    ts.isElementAccessExpression(e) ||
    ts.isNonNullExpression(e) ||
    ts.isParenthesizedExpression(e) ||
    ts.isTypeOfExpression(e) ||
    ts.isAsExpression(e) ||
    ts.isSatisfiesExpression(e)
  ) {
    if (ts.isPropertyAccessExpression(e) && e.expression.kind === ts.SyntaxKind.ThisKeyword) {
      return isSyntheticNode(e) ? undefined : checker.getSymbolAtLocation(e.name);
    }
    e = e.expression;
  }
  if (!ts.isIdentifier(e) || isSyntheticNode(e)) return undefined;
  // `({ user } = b.value)`: the variable `user`, not the property.
  return ts.isShorthandPropertyAssignment(e.parent) && e.parent.name === e
    ? checker.getShorthandAssignmentValueSymbol(e.parent)
    : checker.getSymbolAtLocation(e);
}
