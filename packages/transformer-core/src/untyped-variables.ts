/**
 * Variables without a type, which TypeScript gives the types of what is put in them: `const xs = []` and
 * `let x`. What a call in a loop gives can be in its own argument by way of one, at the next turn:
 *
 *     for (const n of nums) { xs.push(n); xs.push(next(xs[0])); }
 *
 * Without its instance `next` gives `unknown`, and so does `xs[0]` then. So TypeScript has to ignore what
 * such a call gives, for `xs[0]` to have the type that the other values say. Everything here is read from
 * the syntax. Names are compared within one function, and two variables of one name count as one.
 */

import * as ts from "typescript";
import { assignmentTargets, forEachDescendant } from "@typesugar/core";
import type { FillableCall } from "@typesugar/macros";
import { isNameOf } from "./import-resolution.js";

const withUntyped = new WeakMap<ts.SourceFile, ReadonlySet<ts.Identifier | FillableCall>>();

/**
 * Where `file` uses such a variable, and the calls in the statements that do, in their order. Not all calls
 * around it: that took a build with many files out of memory.
 */
export function usesWithCalls(file: ts.SourceFile): ReadonlySet<ts.Identifier | FillableCall> {
  let found = withUntyped.get(file);
  if (!found) {
    const uses = usesOfUntyped(file);
    const names = new Set<ts.Node>(uses.map(({ use }) => use));
    const isUse = (node: ts.Node): node is ts.Identifier => names.has(node);
    const statements = uses.map(
      ({ use, around }) => ts.findAncestor(use, ts.isStatement) ?? around
    );
    found = allWithin(statements, (node) => isUse(node) || isCall(node));
    withUntyped.set(file, found);
  }
  return found;
}

const inLoops = new WeakMap<ts.SourceFile, ReadonlySet<FillableCall>>();

/**
 * The calls in the loops that use such a variable. What one gives can be in the variable at the next turn.
 * Not one that a statement starts with: what that gives goes nowhere, and a `(` before it can go with
 * the line above.
 */
export function callsInLoops(file: ts.SourceFile): ReadonlySet<FillableCall> {
  let calls = inLoops.get(file);
  if (!calls) {
    const loops = usesOfUntyped(file).flatMap(({ use, around }) => {
      const found: ts.Node[] = [];
      for (let node: ts.Node = use; node !== around; node = node.parent) {
        if (ts.isIterationStatement(node, false)) found.push(node);
      }
      return found;
    });
    const startsStatement = (call: FillableCall): boolean =>
      ts.findAncestor(call, ts.isStatement)?.getStart(file) === call.getStart(file);
    calls = new Set([...allWithin(loops, isCall)].filter((call) => !startsStatement(call)));
    inLoops.set(file, calls);
  }
  return calls;
}

/** Where the variables of `file` are named whose types are those of what is put in them, with the function around each. */
function usesOfUntyped(file: ts.SourceFile): readonly { use: ts.Identifier; around: ts.Node }[] {
  const names = new Map<ts.Node, Set<string>>();
  forEachDescendant(file, (node) => {
    if (!ts.isVariableDeclaration(node) || !isUntyped(node)) return;
    const around = ts.findAncestor(node, ts.isFunctionLike) ?? file;
    names.set(around, (names.get(around) ?? new Set()).add(node.name.getText(file)));
  });
  const uses: { use: ts.Identifier; around: ts.Node }[] = [];
  for (const [around, own] of names) {
    forEachWithin(around, (node) => {
      if (ts.isIdentifier(node) && own.has(node.text)) uses.push({ use: node, around });
    });
  }
  return uses;
}

function isCall(node: ts.Node): node is FillableCall {
  return ts.isCallExpression(node) || ts.isNewExpression(node);
}

function allWithin<T extends ts.Node>(
  roots: readonly ts.Node[],
  isSought: (node: ts.Node) => node is T
): ReadonlySet<T> {
  const found = new Set<T>();
  for (const root of new Set(roots)) {
    forEachWithin(root, (node) => {
      if (isSought(node)) found.add(node);
    });
  }
  return found;
}

/**
 * Calls `fn` for what is in `root`, but not in a type, or in a function there: that doesn't change what a
 * variable holds here.
 */
function forEachWithin(root: ts.Node, fn: (node: ts.Node) => void): void {
  forEachDescendant(root, (node) => {
    const isType = ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node);
    if (node !== root && (isType || ts.isFunctionLike(node))) return false;
    fn(node);
  });
}

/** Does TypeScript give the variable the type of what is put in it, as for `const xs = []` and `let x`? */
function isUntyped(node: ts.VariableDeclaration): boolean {
  const { name, type, initializer, parent } = node;
  if (type || !ts.isIdentifier(name) || !ts.isVariableDeclarationList(parent)) return false;
  if (!initializer)
    return !ts.isForInStatement(parent.parent) && !ts.isForOfStatement(parent.parent);
  return isNothing(withoutParentheses(initializer));
}

function startsAsArray({ initializer }: ts.VariableDeclaration): boolean {
  return !!initializer && isEmptyArray(withoutParentheses(initializer));
}

function isEmptyArray(value: ts.Expression): boolean {
  return ts.isArrayLiteralExpression(value) && value.elements.length === 0;
}

/** Is it `null`, `undefined` or `[]`, which say nothing of what else a variable gets? */
function isNothing(value: ts.Expression): boolean {
  return (
    value.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(value) && value.text === "undefined") ||
    isEmptyArray(value)
  );
}

function withoutParentheses(value: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(value) ? withoutParentheses(value.expression) : value;
}

/** What to write a value as, for TypeScript to ignore it. */
type Ignored = "never" | "never[]" | "Record<string, never>";

/**
 * The values that TypeScript has to ignore for `calls` to say nothing of such a variable. Those are more
 * than the calls, because it makes `any` of a `never` that is used. So it is all of `next(x).value` in
 * `x = next(x).value`, and `ys[0].v` in `ys.push(next(xs[0])); xs.push(ys[0].v)`, as `ys` gets nothing else.
 */
export function ignoredValues(
  file: ts.SourceFile,
  calls: ReadonlySet<ts.Expression>
): ReadonlyMap<ts.Expression, Ignored> {
  const ignored = new Map<ts.Expression, Ignored>();
  const functions = [...calls].map((call) => ts.findAncestor(call, ts.isFunctionLike) ?? file);
  for (const around of new Set(functions)) {
    const variables = variablesOf(around);
    const empty = namesWithout(variables, calls);
    for (const value of [...variables.values()].flatMap(({ values }) => values)) {
      for (const one of alternatives(value)) {
        const ignore = (part: ts.Expression): unknown =>
          ignored.set(part, ignoredAs(part === one ? value : part));
        if (hasOneOf(one, calls)) ignore(one);
        else {
          // Not all of it: `{ at: xs.indexOf(n), n }` can be what says the type of `n`.
          for (const name of namedIn(one, empty)) {
            const read = readFrom(name, one);
            const isWholeArray = read === name && variables.get(name.text)!.isArray;
            if (isWholeArray) ignored.set(name, "never[]");
            else ignore(read);
          }
        }
      }
    }
  }
  // Such as the one in `x += next(x)`, which gives `x` something else.
  for (const call of calls) {
    if (!ts.findAncestor(call, (node) => ignored.has(node as ts.Expression))) {
      ignored.set(call, ignoredAs(call));
    }
  }
  return ignored;
}

/** All that `whole` reads from `node`: `f(node.a).b()` in `[f(node.a).b()]`, and `node` where that is all. */
function readFrom(node: ts.Expression, whole: ts.Expression): ts.Expression {
  let read = node;
  for (let at: ts.Node = node; at !== whole; at = at.parent) {
    const { parent } = at;
    const isRead =
      ts.isPropertyAccessExpression(parent) ||
      ts.isElementAccessExpression(parent) ||
      ts.isCallExpression(parent);
    if (isRead && parent.expression === at) read = parent;
  }
  return read;
}

function hasOneOf(value: ts.Expression, calls: ReadonlySet<ts.Expression>): boolean {
  let isIn = false;
  forEachWithin(value, (node) => {
    isIn ||= calls.has(node as ts.Expression);
  });
  return isIn;
}

/** Where `value` reads the variables `names`. Not `xs.length`, which says nothing of what is in `xs`. */
function namedIn(value: ts.Expression, names: ReadonlySet<string>): readonly ts.Identifier[] {
  const found: ts.Identifier[] = [];
  forEachWithin(value, (node) => {
    if (!ts.isIdentifier(node) || !names.has(node.text) || isNameOf(node, node.parent)) return;
    const { parent } = node;
    if (ts.isPropertyAccessExpression(parent) && parent.name.text === "length") return;
    const isAssigned = ts.findAncestor(node, (n) =>
      n === value.parent ? "quit" : assignmentTargets(n).includes(node)
    );
    if (!isAssigned) found.push(node);
  });
  return found;
}

function ignoredAs(value: ts.Expression): Ignored {
  const { parent } = value;
  if (ts.isSpreadElement(parent) || ts.isForOfStatement(parent)) return "never[]";
  if (!ts.isBinaryExpression(parent) || parent.right !== value) return "never";
  // `({ value: x } = next(x))`
  if (ts.isObjectLiteralExpression(parent.left)) return "Record<string, never>";
  return ts.isArrayLiteralExpression(parent.left) ? "never[]" : "never";
}

interface Variable {
  /** `const xs = []`, and not `let x`. */
  isArray: boolean;
  /** What it is, is part of, or has in it. */
  readonly values: ts.Expression[];
  /** Can it have something else, or a type of its own? */
  hasOther: boolean;
}

/** The variables of the function `around`, by name. */
function variablesOf(around: ts.Node): ReadonlyMap<string, Variable> {
  const variables = new Map<string, Variable>();
  const variable = ({ text }: ts.Identifier): Variable => {
    let found = variables.get(text);
    if (!found) variables.set(text, (found = { isArray: false, values: [], hasOther: false }));
    return found;
  };
  const put = (name: ts.Identifier, value: ts.Expression | undefined): void => {
    if (value) variable(name).values.push(value);
    else variable(name).hasOther = true;
  };
  forEachWithin(around, (node) => {
    if (ts.isVariableDeclaration(node)) {
      if (isUntyped(node)) {
        variable(node.name as ts.Identifier).isArray ||= startsAsArray(node);
      } else {
        const value = node.type ? undefined : (loopedOver(node.parent) ?? node.initializer);
        for (const name of namesIn(node.name)) put(name, value);
      }
    } else if (ts.isParameter(node) || (ts.isBindingElement(node) && node.initializer)) {
      for (const name of namesIn(node.name)) put(name, undefined);
    } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const { expression: array, name } = node.expression;
      // The two methods by which TypeScript gives such an array a type.
      if (!ts.isIdentifier(array) || (name.text !== "push" && name.text !== "unshift")) return;
      for (const arg of node.arguments) put(array, ts.isSpreadElement(arg) ? arg.expression : arg);
    }
    for (const target of assignmentTargets(node)) {
      const name = ts.isElementAccessExpression(target) ? target.expression : target;
      if (ts.isIdentifier(name)) put(name, assignedValue(node));
    }
  });
  return variables;
}

/** `xs` in `for (const x of xs)`, for the `const x`. */
function loopedOver({ parent }: ts.Node): ts.Expression | undefined {
  return ts.isForOfStatement(parent) ? parent.expression : undefined;
}

/** What an assignment gives its targets, where that is all it gives: not for `x += 1`. */
function assignedValue(node: ts.Node): ts.Expression | undefined {
  if (ts.isForOfStatement(node)) return node.expression;
  if (!ts.isBinaryExpression(node)) return undefined;
  const {
    EqualsToken,
    QuestionQuestionEqualsToken,
    BarBarEqualsToken,
    AmpersandAmpersandEqualsToken,
  } = ts.SyntaxKind;
  const kinds = [
    EqualsToken,
    QuestionQuestionEqualsToken,
    BarBarEqualsToken,
    AmpersandAmpersandEqualsToken,
  ];
  return kinds.some((kind) => kind === node.operatorToken.kind) ? node.right : undefined;
}

function namesIn(name: ts.BindingName): readonly ts.Identifier[] {
  if (ts.isIdentifier(name)) return [name];
  return name.elements.flatMap((e) => (ts.isOmittedExpression(e) ? [] : namesIn(e.name)));
}

/**
 * The names of the `variables` that can have no type without what `calls` give: each value has one of
 * those in it, as `id(next(x))` has. Some do have a type then, as `String(next(x))` has. The round that
 * ignores it can miss that, and the check at the end finds it.
 */
function namesWithout(
  variables: ReadonlyMap<string, Variable>,
  calls: ReadonlySet<ts.Expression>
): ReadonlySet<string> {
  const empty = new Set([...variables].flatMap(([name, { hasOther }]) => (hasOther ? [] : [name])));
  let size: number;
  do {
    size = empty.size;
    for (const name of empty) {
      const values = variables.get(name)!.values.flatMap(alternatives);
      const rests = (v: ts.Expression): boolean =>
        hasOneOf(v, calls) || namedIn(v, empty).length > 0;
      if (!values.every(rests)) empty.delete(name);
    }
  } while (empty.size < size);
  return empty;
}

/** What `value` can be, but for nothing: `a` and `b` for `c ? a : b`, and `a` for `a ?? null`. */
function alternatives(value: ts.Expression): readonly ts.Expression[] {
  if (ts.isParenthesizedExpression(value)) return alternatives(value.expression);
  if (ts.isConditionalExpression(value)) {
    return [value.whenTrue, value.whenFalse].flatMap(alternatives);
  }
  if (ts.isBinaryExpression(value)) {
    const { BarBarToken, QuestionQuestionToken } = ts.SyntaxKind;
    const { kind } = value.operatorToken;
    if (kind === BarBarToken || kind === QuestionQuestionToken) {
      return [value.left, value.right].flatMap(alternatives);
    }
  }
  return isNothing(value) ? [] : [value];
}
