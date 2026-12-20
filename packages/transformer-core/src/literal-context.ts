/**
 * Which type is a literal in an erased constructor's argument wanted as?
 *
 * TypeScript keeps `"failed"` in `Box({ type: "failed" })` a literal where the
 * type it goes to has one there (`const x: Box<State> = …`), and widens it to
 * `string` elsewhere. The source's checker has decided that for a call it sees
 * in its place, and its answer stands. It can't for one inside a macro: in
 * `const x: Promise<Box<State>> = let: { … } yield: Box({ type: "failed" })` or
 * `match(m).case(…).then(Box("low"))` the context stops at the macro. There
 * the checker is asked what the whole macro expression is wanted as, and that
 * type is followed back to the call.
 */

import * as ts from "typescript";
import type { MacroContextImpl } from "@typesugar/core";
import { generatedScopesOf } from "./generated-scope.js";

/** The types a value is wanted as; none has a literal where nothing wants one. */
export type Wanted = readonly ts.Type[];

/**
 * From the type of an outer value to that of one inside it. `content`: what a
 * call's result has of its argument is the function's to say (`Promise<T>` and
 * `T[]` have a `T`), so the type itself and its type arguments.
 */
type Step = "element" | "returned" | "content" | { property: string };

/** What the source's checker took the argument of the constructor call `node` for. */
export function inferredArgument(ctx: MacroContextImpl, node: ts.CallExpression): Wanted {
  return project(ctx.typeChecker, [ctx.typeChecker.getTypeAtLocation(node)], ["content"]);
}

/** What the argument of `node` is wanted as on the other side of the macros around it. */
export function wantedThroughMacros(ctx: MacroContextImpl, node: ts.CallExpression): Wanted {
  const checker = ctx.typeChecker;
  const scopes = generatedScopesOf(ctx);
  const wanted = new Set<ts.Type>();
  const path: Step[] = ["content"];
  const ask = (e: ts.Expression): void => {
    const type = checker.getContextualType(e);
    for (const t of type ? project(checker, [type], path) : []) wanted.add(t);
  };
  /** In the code a macro was given; and past the macro call it was given to. */
  let crossing = false;
  let crossed = false;
  let n: ts.Node = node;
  const outward = (to: ts.Node, ...steps: Step[]): void => {
    path.unshift(...steps);
    n = to;
  };
  while (n.parent) {
    const { parent }: ts.Node = n;
    crossing ||= scopes.isGivenToMacro(n);
    if (crossed && !(ts.isPropertyAccessExpression(parent) || isCallee(n, parent))) {
      ask(n as ts.Expression);
      crossing = crossed = false;
    }
    if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
      crossed ||= crossing && !isCallee(n, parent);
      outward(parent, "content");
    } else if (ts.isPropertyAccessExpression(parent)) {
      outward(parent, "content");
    } else if (
      ts.isParenthesizedExpression(parent) ||
      ts.isNonNullExpression(parent) ||
      ts.isAwaitExpression(parent) ||
      (ts.isConditionalExpression(parent) && parent.condition !== n) ||
      (ts.isBinaryExpression(parent) && passesOperand(parent, n)) ||
      (ts.isAsExpression(parent) && ts.isConstTypeReference(parent.type))
    ) {
      outward(parent);
    } else if (ts.isArrayLiteralExpression(parent)) {
      outward(parent, ts.isSpreadElement(n) ? "content" : "element");
    } else if (ts.isSpreadElement(parent)) {
      outward(parent);
    } else if (ts.isPropertyAssignment(parent)) {
      outward(parent.parent, propertyStep(parent.name));
    } else if (ts.isSpreadAssignment(parent)) {
      outward(parent.parent);
    } else if (ts.isArrowFunction(parent) || ts.isReturnStatement(parent)) {
      const fn = ts.isArrowFunction(parent) ? parent : ts.findAncestor(parent, ts.isFunctionLike);
      if (!fn || fn.type || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) break;
      outward(fn, "returned");
    } else if (ts.isExpressionStatement(parent)) {
      const slot = valueSlotOf(parent);
      if (!slot) break;
      outward(slot, "content");
      ask(slot);
      crossing = crossed = false;
    } else {
      // A declaration, an assignment, a cast: the source's checker goes by it.
      break;
    }
  }
  return [...wanted];
}

function isCallee(n: ts.Node, parent: ts.Node): boolean {
  return (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === n;
}

/** `a ?? b`, `a || b`, the right of `a && b` and `a, b`: the result can be the operand `n`. */
function passesOperand(parent: ts.BinaryExpression, n: ts.Node): boolean {
  const op = parent.operatorToken.kind;
  return (
    op === ts.SyntaxKind.QuestionQuestionToken ||
    op === ts.SyntaxKind.BarBarToken ||
    ((op === ts.SyntaxKind.CommaToken || op === ts.SyntaxKind.AmpersandAmpersandToken) &&
      parent.right === n)
  );
}

function propertyStep(name: ts.PropertyName): Step {
  return ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)
    ? { property: name.text }
    : "content";
}

/** What the preprocessor puts where a comprehension was (arrow-comprehension-preprocess.ts). */
const VALUE_SLOT = /^__letyield_\d+$/;

/**
 * Where the value of a comprehension goes. `const x: T = let: { … } yield: e`
 * reaches the transformer as `let: { … } yield: e; const x: T = __letyield_0`,
 * and an arrow's body or a `return` as `…; return __letyield_0`: the name there.
 */
function valueSlotOf(statement: ts.ExpressionStatement): ts.Identifier | undefined {
  // `yield: e` or `yield: { e }`
  const label = ts.isBlock(statement.parent) ? statement.parent.parent : statement.parent;
  if (!ts.isLabeledStatement(label)) return undefined;
  const { parent } = label;
  if (!ts.isBlock(parent) && !ts.isSourceFile(parent) && !ts.isModuleBlock(parent)) {
    return undefined;
  }
  const reader = parent.statements
    .slice(parent.statements.indexOf(label) + 1)
    .find((s) => !ts.isEmptyStatement(s));
  if (!reader) return undefined;
  const read = ts.isReturnStatement(reader)
    ? [reader.expression]
    : ts.isVariableStatement(reader)
      ? reader.declarationList.declarations.map((d) => d.initializer)
      : [];
  return read.find((e): e is ts.Identifier => !!e && ts.isIdentifier(e) && VALUE_SLOT.test(e.text));
}

/** The parts of `types` at `path`; as near to them as the types lead. */
function project(checker: ts.TypeChecker, types: Wanted, path: readonly Step[]): Wanted {
  let at = types;
  for (const step of path) {
    const next = partsOf(checker, at, step);
    if (next.length > 0) at = next;
  }
  return at;
}

function partsOf(checker: ts.TypeChecker, types: Wanted, step: Step): Wanted {
  const parts = new Set<ts.Type>();
  for (const t of types.flatMap((u) => (u.isUnion() ? u.types : [u]))) {
    if (step === "content") {
      parts.add(t);
      const reference = (t as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference;
      const inner = reference ? checker.getTypeArguments(t as ts.TypeReference) : [];
      for (const a of [...inner, ...(t.aliasTypeArguments ?? [])]) parts.add(a);
    } else if (step === "returned") {
      for (const s of t.getCallSignatures()) parts.add(s.getReturnType());
    } else if (step === "element") {
      const element = checker.getIndexTypeOfType(t, ts.IndexKind.Number);
      if (element) parts.add(element);
    } else {
      const property = checker.getPropertyOfType(t, step.property);
      const type = property
        ? checker.getTypeOfSymbol(property)
        : checker.getIndexTypeOfType(t, ts.IndexKind.String);
      if (type) parts.add(type);
    }
  }
  return [...parts];
}

/** What the property `name` of an object literal wanted as `wanted` is wanted as. */
export function wantedProperty(ctx: MacroContextImpl, wanted: Wanted, name: string): Wanted {
  return partsOf(ctx.typeChecker, wanted, { property: name });
}

/** What the element at `index` of an array literal wanted as `wanted` is wanted as. */
export function wantedElement(ctx: MacroContextImpl, wanted: Wanted, index: number): Wanted {
  const tuples = wantedTuples(ctx, wanted);
  return tuples.length > 0
    ? partsOf(ctx.typeChecker, tuples, { property: String(index) })
    : partsOf(ctx.typeChecker, wanted, "element");
}

/** The tuples an array literal is wanted as. */
export function wantedTuples(ctx: MacroContextImpl, wanted: Wanted): Wanted {
  return wanted
    .flatMap((t) => (t.isUnion() ? t.types : [t]))
    .filter((t) => ctx.typeChecker.isTupleType(t));
}

const { TypeFlags } = ts;
const KINDS = [
  {
    like: TypeFlags.StringLike,
    literal: TypeFlags.StringLiteral | TypeFlags.TemplateLiteral | TypeFlags.StringMapping,
  },
  { like: TypeFlags.NumberLike, literal: TypeFlags.NumberLiteral },
  { like: TypeFlags.BigIntLike, literal: TypeFlags.BigIntLiteral },
  { like: TypeFlags.BooleanLike, literal: TypeFlags.BooleanLiteral },
] as const;

/** Is a literal of the type kind `like` (`StringLike`) wanted as a literal? */
export function wantsLiteral(ctx: MacroContextImpl, wanted: Wanted, like: ts.TypeFlags): boolean {
  return KINDS.some(
    (kind) => (kind.like & like) !== 0 && wanted.some((t) => hasLiteral(ctx, t, kind))
  );
}

function hasLiteral(
  ctx: MacroContextImpl,
  t: ts.Type,
  { like, literal }: { like: ts.TypeFlags; literal: ts.TypeFlags }
): boolean {
  // `boolean` is `true | false`, and an enum the union of its members.
  if (t.flags & (TypeFlags.Boolean | TypeFlags.Enum)) return false;
  if (t.isUnion()) {
    if (t.flags & TypeFlags.EnumLiteral) return false;
    const booleans = t.types.filter((p) => p.flags & TypeFlags.BooleanLiteral);
    return t.types.some(
      (p) => !(booleans.length > 1 && booleans.includes(p)) && hasLiteral(ctx, p, { like, literal })
    );
  }
  if (t.isIntersection()) return t.types.some((p) => hasLiteral(ctx, p, { like, literal }));
  if (t.flags & TypeFlags.TypeParameter) {
    // `<T extends string>` infers the literal.
    const constraint = ctx.typeChecker.getBaseConstraintOfType(t);
    return !!constraint && (constraint.flags & like) !== 0;
  }
  return (t.flags & literal) !== 0;
}

/** Types belong to one program, so an answer holds for as long as the type does. */
const shaped = new WeakMap<ts.Type, boolean>();

/**
 * Is there a literal or a tuple in one of `wanted`, at any depth? When not,
 * an object or array literal has the type the source's checker gives it.
 */
export function shapesLiterals(ctx: MacroContextImpl, wanted: Wanted): boolean {
  const checker = ctx.typeChecker;
  const visited = new Set<ts.Type>();
  const search = (t: ts.Type, depth: number): boolean => {
    if (KINDS.some((kind) => hasLiteral(ctx, t, kind)) || checker.isTupleType(t)) return true;
    // Deep or wide enough to be a library's own types.
    if (depth > 6 || visited.size > 500 || visited.has(t)) return false;
    visited.add(t);
    const inner = (parts: Wanted): boolean => parts.some((p) => search(p, depth + 1));
    if (t.isUnionOrIntersection()) return inner(t.types);
    if (!(t.flags & TypeFlags.Object)) return false;
    if (inner(partsOf(checker, [t], "content").filter((p) => p !== t))) return true;
    // Of `Date` or `Array`, only the type arguments are the user's.
    const declared = t.symbol?.declarations ?? [];
    if (declared.some((d) => ctx.program.isSourceFileDefaultLibrary(d.getSourceFile()))) {
      return false;
    }
    return (
      inner(checker.getPropertiesOfType(t).map((p) => checker.getTypeOfSymbol(p))) ||
      inner(checker.getIndexInfosOfType(t).map((i) => i.type))
    );
  };
  return wanted.some((t) => {
    let answer = shaped.get(t);
    if (answer === undefined) {
      visited.clear();
      shaped.set(t, (answer = search(t, 0)));
    }
    return answer;
  });
}
