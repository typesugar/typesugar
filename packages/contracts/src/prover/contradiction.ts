/**
 * Can these facts all be true at once? (PEP-069 Wave 6, BUILD-TIME ONLY.)
 *
 * A call breaks a `requires` when the condition contradicts what is known at
 * the call. And where what is known contradicts itself, no code runs, so
 * nothing there is reported. Both are this question.
 *
 * It is answered from the literals that names are known to be equal to, by the
 * order rules of `linear.ts`, and by taking each side of an `||` in turn. The
 * built-in rules only: an algebraic rule or a prover plugin that a project adds
 * may be wrong, and an error that rests on one could not say so.
 */

import { conjuncts, exprKey, parsePredicate, type BinaryOp, type Expr } from "./expr.js";
import { tryLinearProof } from "./linear.js";
import type { TypeFact } from "./type-facts.js";

/** A part of a fact: something it says that has no `&&` at its top. */
interface Part {
  readonly expr: Expr;
  readonly key: string;
  readonly fact: TypeFact;
}

/** Is there no way for all of `facts` to be true? False when that can't be told. */
export function contradict(facts: readonly TypeFact[]): boolean {
  const parts = facts.flatMap(partsOf);
  const known = knownFrom(parts);
  if (!known) return true;
  // As the parts say it: `!(a || b)` is two facts, which the order rules read.
  const asFacts = parts.map(factOf);
  const others = (part: Part): TypeFact[] => asFacts.filter((_, i) => parts[i] !== part);
  // The order rules read no `!==`, so a long list of them is left out of each question.
  const ordered = parts.flatMap(({ expr }, i) => (isUnequal(expr) ? [] : [asFacts[i]]));
  const literals = new Set(parts.flatMap(({ expr }) => (isUnequal(expr) ? [] : sizesIn(expr))));
  if (proves(NEVER, ordered)) return true;
  const isRefuted = (part: Part): boolean => {
    // Without what this very part said of itself.
    const value = valueOf(part.expr, { ...known, except: exprKey(asTruth(part.expr)[0]) });
    if (value && !value.value) return true;
    if (!isBeyondOrder(part.expr)) return false;
    const goal = exprKey(simplified(part.expr, false));
    if (!isUnequal(part.expr)) return proves(goal, others(part));
    return mayBeEqual(part.expr, literals) && proves(goal, ordered);
  };
  if (parts.some(isRefuted)) return true;

  // One `||` at a time: with either side in its place, the next is the first.
  const choices = parts.filter(({ expr }) => expr.kind === "binary" && expr.op === "||");
  const [choice] = choices;
  if (choice?.expr.kind !== "binary" || choices.length > MOST_CHOICES) return false;
  return [choice.expr.left, choice.expr.right].every((side) =>
    contradict([...others(choice), { ...choice.fact, predicate: exprKey(side) }])
  );
}

/** What `fact` says, in parts. The same facts are asked about at each statement. */
const partsRead = new WeakMap<TypeFact, readonly Part[]>();
function partsOf(fact: TypeFact): readonly Part[] {
  let parts = partsRead.get(fact);
  if (!parts) {
    const expr = parsePredicate(fact.predicate);
    parts = expr
      ? conjuncts(simplified(expr, true)).map((e) => ({ expr: e, key: exprKey(e), fact }))
      : [];
    partsRead.set(fact, parts);
  }
  return parts;
}

type Unequal = Expr & { readonly kind: "binary" };
const isUnequal = (expr: Expr): expr is Unequal => expr.kind === "binary" && expr.op === "!==";

/** The size of each number in `expr`. */
function sizesIn(expr: Expr): number[] {
  if (expr.kind === "num") return [Math.abs(expr.value)];
  if (expr.kind === "unary") return sizesIn(expr.arg);
  return expr.kind === "binary" ? [...sizesIn(expr.left), ...sizesIn(expr.right)] : [];
}

/**
 * Could the order rules prove `left === right`, given the sizes of the numbers
 * in the facts? They compare those and make no others, so `n === 7` takes a 7.
 */
function mayBeEqual({ left, right }: Unequal, sizes: ReadonlySet<number>): boolean {
  return [
    [left, right],
    [right, left],
  ].every(([side, other]) => {
    const literal = literalValue(side);
    if (!literal || other.kind === "binary") return true;
    return typeof literal.value === "number" && sizes.has(Math.abs(literal.value));
  });
}

/** Each `||` doubles the work. */
const MOST_CHOICES = 6;

/**
 * The smallest part of `facts` for which `holds` is still true, leaving them
 * out one at a time: of two that say the same, the second.
 */
export function neededFor(
  facts: readonly TypeFact[],
  holds: (facts: readonly TypeFact[]) => boolean
): readonly TypeFact[] {
  let needed = facts;
  for (const fact of [...facts].reverse()) {
    const rest = needed.filter((f) => f !== fact);
    if (holds(rest)) needed = rest;
  }
  return needed;
}

const NEVER = "1 < 0";

const proves = (goal: string, facts: TypeFact[]): boolean => tryLinearProof(goal, facts).proven;

const factOf = ({ fact, key }: Part): TypeFact => ({ ...fact, predicate: key });

/** Do the order rules leave `expr` out as a fact, though they can prove its negation? */
function isBeyondOrder(expr: Expr): boolean {
  if (expr.kind === "unary") return expr.op === "!" && isBeyondOrder(expr.arg);
  return (
    expr.kind === "binary" &&
    (expr.op === "!==" ||
      [expr.left, expr.right].some((side) => side.kind === "binary" && side.op in ARITHMETIC))
  );
}

const NEGATED: Partial<Record<BinaryOp, BinaryOp>> = { "===": "!==", "!==": "===" };

/** `expr` being `truth`, with each `!` moved inwards as far as it goes. */
function simplified(expr: Expr, truth: boolean): Expr {
  if (expr.kind === "unary" && expr.op === "!") return simplified(expr.arg, !truth);
  if (expr.kind === "binary" && (expr.op === "&&" || expr.op === "||")) {
    const op = truth ? expr.op : expr.op === "&&" ? "||" : "&&";
    return {
      kind: "binary",
      op,
      left: simplified(expr.left, truth),
      right: simplified(expr.right, truth),
    };
  }
  if (truth) return expr;
  const op = expr.kind === "binary" ? NEGATED[expr.op] : undefined;
  return expr.kind === "binary" && op ? { ...expr, op } : { kind: "unary", op: "!", arg: expr };
}

// ---------------------------------------------------------------------------
// What is known
// ---------------------------------------------------------------------------

type Primitive = number | string | boolean | null | undefined;

interface Known {
  /** `n === 5`: by the key of what is equal to it. */
  readonly values: ReadonlyMap<string, Primitive>;
  /** Which expressions are true, and which false. */
  readonly truths: ReadonlyMap<string, boolean>;
  /** One of `truths` that is not to be used. */
  readonly except?: string;
}

/** Undefined when two parts say opposite things. */
function knownFrom(parts: readonly Part[]): Known | undefined {
  const values = new Map<string, Primitive>();
  const truths = new Map<string, boolean>();
  const set = <T>(map: Map<string, T>, key: string, value: T): boolean => {
    // Not `Object.is`: `n === 0` and `n === -0` say the same.
    if (map.has(key)) return map.get(key) === value;
    map.set(key, value);
    return true;
  };
  for (const { expr } of parts) {
    const [said, truth] = asTruth(expr);
    if (!set(truths, exprKey(said), truth)) return undefined;
    if (!truth || said.kind !== "binary" || said.op !== "===") continue;
    for (const [side, other] of [
      [said.left, said.right],
      [said.right, said.left],
    ]) {
      const literal = literalValue(other);
      if (!literal || literalValue(side)) continue;
      if (!set(values, exprKey(side), literal.value)) return undefined;
    }
  }
  return { values, truths };
}

/** `!e` as `e` being false, and `a !== b` as `a === b` being false. */
function asTruth(expr: Expr): readonly [Expr, boolean] {
  if (expr.kind === "unary" && expr.op === "!") return [expr.arg, false];
  if (expr.kind === "binary" && expr.op === "!==") return [{ ...expr, op: "===" }, false];
  return [expr, true];
}

// ---------------------------------------------------------------------------
// Evaluating
// ---------------------------------------------------------------------------

/** A value that is known, which may be `undefined`. */
interface Value {
  readonly value: Primitive;
}

function literalValue(expr: Expr): Value | undefined {
  if (expr.kind === "num" || expr.kind === "str" || expr.kind === "bool") return expr;
  if (expr.kind === "nullish") return { value: expr.value === "null" ? null : undefined };
  if (expr.kind !== "unary" || expr.op !== "-" || expr.arg.kind !== "num") return undefined;
  return { value: -expr.arg.value };
}

/**
 * What `expr` is, if what is known settles it. Its parts come first: `n - 2 === 0`
 * says that `n - 2` is 0, which `n === 3` must be able to refute.
 */
function valueOf(expr: Expr, known: Known): Value | undefined {
  const value = literalValue(expr) ?? valueOfParts(expr, known);
  if (value) return value;
  const key = exprKey(expr);
  if (known.values.has(key)) return { value: known.values.get(key) };
  const isTold = known.truths.has(key) && key !== known.except && isBoolean(expr);
  return isTold ? { value: known.truths.get(key) } : undefined;
}

function valueOfParts(expr: Expr, known: Known): Value | undefined {
  switch (expr.kind) {
    case "id":
      if (expr.name === "NaN") return { value: NaN };
      return expr.name === "Infinity" ? { value: Infinity } : undefined;
    case "member": {
      const of = expr.name === "length" ? valueOf(expr.object, known)?.value : undefined;
      return typeof of === "string" ? { value: of.length } : undefined;
    }
    case "unary": {
      const arg = valueOf(expr.arg, known);
      if (!arg) return undefined;
      if (expr.op === "!") return { value: !arg.value };
      if (expr.op === "typeof") return { value: arg.value === null ? "object" : typeof arg.value };
      if (typeof arg.value !== "number") return undefined;
      return expr.op === "-" ? { value: -arg.value } : expr.op === "+" ? arg : undefined;
    }
    case "binary":
      return binaryValue(expr.op, valueOf(expr.left, known), valueOf(expr.right, known));
    case "call": {
      const args = expr.args.map((a) => valueOf(a, known));
      return args.every((a) => a !== undefined)
        ? callValue(
            expr.callee,
            args.map((a) => a.value),
            known
          )
        : undefined;
    }
  }
  return undefined;
}

/**
 * Is `expr` either true or false? A fact `s.length` says that it is truthy, not
 * that it is `true`. A comparison is one or the other.
 */
function isBoolean(expr: Expr): boolean {
  return expr.kind === "binary" && ["<", "<=", ">", ">=", "===", "==", "!="].includes(expr.op);
}

/** A zero may be -0, which `===` doesn't tell and dividing by it does. */
const ARITHMETIC: Partial<Record<BinaryOp, (a: number, b: number) => number | undefined>> = {
  "+": (a, b) => a + b,
  "-": (a, b) => a - b,
  "*": (a, b) => a * b,
  "/": (a, b) => (b === 0 ? undefined : a / b),
  "%": (a, b) => a % b,
  "**": (a, b) => (a === 0 ? undefined : a ** b),
};

const ORDER: Partial<Record<BinaryOp, (a: number | string, b: number | string) => boolean>> = {
  "<": (a, b) => a < b,
  "<=": (a, b) => a <= b,
  ">": (a, b) => a > b,
  ">=": (a, b) => a >= b,
};

function binaryValue(
  op: BinaryOp,
  left: Value | undefined,
  right: Value | undefined
): Value | undefined {
  if (op === "&&" || op === "||") {
    // One side can settle it: `false && x`, and `x && false` as a condition.
    const settles = op === "||";
    if (left?.value === settles || right?.value === settles) return { value: settles };
    return left?.value === !settles && right?.value === !settles ? { value: !settles } : undefined;
  }
  if (!left || !right) return undefined;
  const [a, b] = [left.value, right.value];
  if (op === "===" || op === "!==") return { value: (a === b) === (op === "===") };
  if (op === "==" || op === "!=") {
    const areNullish = [a, b].map((v) => v === null || v === undefined);
    if (typeof a !== typeof b && !areNullish.includes(true)) return undefined;
    return { value: (a === b || !areNullish.includes(false)) === (op === "==") };
  }
  if (typeof a === "number" && typeof b === "number") {
    const value = ORDER[op]?.(a, b) ?? ARITHMETIC[op]?.(a, b);
    return value === undefined ? undefined : { value };
  }
  if (typeof a === "string" && typeof b === "string") {
    const value = op === "+" ? a + b : ORDER[op]?.(a, b);
    return value === undefined ? undefined : { value };
  }
  return undefined;
}

/** Built-ins of numbers that give the same result in every engine. */
const NUMBER_CALLS: Readonly<Record<string, (...args: number[]) => Primitive>> = {
  "Number.isFinite": Number.isFinite,
  "Number.isInteger": Number.isInteger,
  "Number.isNaN": Number.isNaN,
  "Number.isSafeInteger": Number.isSafeInteger,
  isFinite,
  isNaN,
  "Math.abs": Math.abs,
  "Math.ceil": Math.ceil,
  "Math.floor": Math.floor,
  "Math.max": Math.max,
  "Math.min": Math.min,
  "Math.round": Math.round,
  "Math.sign": Math.sign,
  "Math.trunc": Math.trunc,
};

/** Methods of a string that do, given strings (and, past the first, numbers). */
const STRING_CALLS: Readonly<Record<string, (s: string, ...args: string[]) => Primitive>> = {
  endsWith: (s, end) => s.endsWith(end),
  includes: (s, part) => s.includes(part),
  startsWith: (s, start) => s.startsWith(start),
  trim: (s) => s.trim(),
  trimEnd: (s) => s.trimEnd(),
  trimStart: (s) => s.trimStart(),
};

function callValue(callee: Expr, args: readonly Primitive[], known: Known): Value | undefined {
  const onNumbers = Object.hasOwn(NUMBER_CALLS, exprKey(callee))
    ? NUMBER_CALLS[exprKey(callee)]
    : undefined;
  if (onNumbers) {
    return args.length > 0 && args.every((a) => typeof a === "number")
      ? { value: onNumbers(...args) }
      : undefined;
  }
  if (callee.kind !== "member" || !Object.hasOwn(STRING_CALLS, callee.name)) return undefined;
  const of = valueOf(callee.object, known)?.value;
  const method = STRING_CALLS[callee.name];
  // As many as are declared: `startsWith(s, 3)` is left alone.
  return typeof of === "string" &&
    args.length === method.length - 1 &&
    args.every((a) => typeof a === "string")
    ? { value: method(of, ...args) }
    : undefined;
}
