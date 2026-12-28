/**
 * The type an operator expression has once the typeclass-operator rewrite
 * has replaced it, shared by the rewrite itself (transformer-core
 * `tryRewriteTypeclassOperator`) and the diagnostic suppression rules that
 * must agree with it (`OperatorOverload`, `RewrittenOperatorResult`).
 *
 * TypeScript types `a * b` on two objects as `number` (and `a + b` as an
 * error), whatever the operands. After the rewrite it is `mul(a, b)`, a value
 * of the instance type when the method returns the typeclass's own type
 * parameter (`resultIsSelf`). Operators of a chain (`a + b * c`) dispatch on
 * that type, and a use of the result (`rationalToString(a * b)`) is typed by
 * it once expanded.
 *
 * Resolution is the rewrite's: candidates from the activated typeclasses'
 * `@op` index, one instance from scope for the left operand's type
 * (`resolveInstance`, by the checker), and a right operand that fits.
 */

import * as ts from "typescript";
import type { AskingContext } from "./instance-resolver.js";
import { isSyntheticNode, sourceTextOf, type TypeclassRefSet } from "@typesugar/core";
import { getOperatorCandidates } from "./typeclass-index.js";
import { getOperatorString } from "./operators.js";
import { resolveOperatorInstance, type ResolvedInstance } from "./instance-resolver.js";
import { derivedTypeclassesOf } from "./instance-scanner.js";
import { sameTypeclassRef, type TypeclassRef } from "./typeclass-identity.js";

/**
 * What the caller decides outside the type question: whether the rewrite is
 * opted out at a node (a `"use no typesugar operators"` scope), and how a
 * checker failure we degrade on is made visible (CLAUDE.md: a caught checker
 * failure must leave a trace).
 */
export interface OperatorChainHooks {
  optedOut(node: ts.Node): boolean;
  warn(node: ts.Node, message: string): void;
}

/**
 * Binary operators whose result TypeScript types as number, bigint, string,
 * boolean or any whatever the operands (arithmetic, bitwise, comparison,
 * `in`, `instanceof`): never a type with an instance.
 */
export const PRIMITIVE_RESULT_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.AsteriskToken,
  ts.SyntaxKind.SlashToken,
  ts.SyntaxKind.PercentToken,
  ts.SyntaxKind.AsteriskAsteriskToken,
  ts.SyntaxKind.LessThanLessThanToken,
  ts.SyntaxKind.GreaterThanGreaterThanToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
  ts.SyntaxKind.AmpersandToken,
  ts.SyntaxKind.BarToken,
  ts.SyntaxKind.CaretToken,
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.InKeyword,
  ts.SyntaxKind.InstanceOfKeyword,
]);

/** An operator that a typeclass can have: `a + b`, `-a`. */
export type OperatorExpression = ts.BinaryExpression | ts.PrefixUnaryExpression;

/** `e` without parentheses, when it is an operator expression TypeScript types as a primitive. */
export function chainOperator(e: ts.Expression): OperatorExpression | undefined {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  const isOne = ts.isBinaryExpression(e)
    ? PRIMITIVE_RESULT_OPERATORS.has(e.operatorToken.kind)
    : ts.isPrefixUnaryExpression(e) && !!getPrefixUnaryOperatorString(e.operator);
  return isOne ? (e as OperatorExpression) : undefined;
}

/** `e` (parentheses aside) is an operator expression whose TypeScript type is primitive or any. */
export function isPrimitiveTypedOperator(e: ts.Expression): boolean {
  return chainOperator(e) !== undefined;
}

export function isNullOrUndefinedExpr(node: ts.Expression): boolean {
  if (node.kind === ts.SyntaxKind.NullKeyword) return true;
  if (ts.isIdentifier(node) && node.text === "undefined") return true;
  if (ts.isVoidExpression(node)) return true;
  return false;
}

/**
 * `t` is a primitive, a literal of one, an enum, or a union of those (or
 * any/unknown/never/null/undefined): by its flags, so the literal type `1`
 * counts, which the printed-name check (`"1"`) missed.
 */
export function isPrimitiveByFlags(t: ts.Type): boolean {
  const primitive =
    ts.TypeFlags.NumberLike |
    ts.TypeFlags.StringLike |
    ts.TypeFlags.BooleanLike |
    ts.TypeFlags.BigIntLike |
    ts.TypeFlags.ESSymbolLike |
    ts.TypeFlags.EnumLike |
    ts.TypeFlags.Null |
    ts.TypeFlags.Undefined |
    ts.TypeFlags.Void |
    ts.TypeFlags.Any |
    ts.TypeFlags.Unknown |
    ts.TypeFlags.Never;
  return t.isUnion()
    ? t.types.every((m) => (m.flags & primitive) !== 0)
    : (t.flags & primitive) !== 0;
}

/** `t` is, or is a union with, `null`/`undefined`/`void` (only visible under strictNullChecks). */
export function admitsNullish(t: ts.Type): boolean {
  const nullish = ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void;
  return t.isUnion() ? t.types.some((m) => (m.flags & nullish) !== 0) : (t.flags & nullish) !== 0;
}

/**
 * Per checker, per operator expression: the instance type its rewrite
 * produces, or null when it isn't rewritten to a method returning the
 * instance type. Keyed by checker too: the rewrite and the diagnostic
 * filter may type the same nodes with different checkers. Weak on both.
 */
const chainTypeCache = new WeakMap<ts.TypeChecker, WeakMap<ts.Node, ts.Type | null>>();

function cacheFor(checker: ts.TypeChecker): WeakMap<ts.Node, ts.Type | null> {
  let c = chainTypeCache.get(checker);
  if (!c) chainTypeCache.set(checker, (c = new WeakMap()));
  return c;
}

/**
 * The type the operator expression `expr` has once rewritten, when that is
 * an instance type: `a + b` with an activated `/** @op + *\/ add(a: A, b: A):
 * A` and an instance for `a`'s type becomes `add(a, b)`, a value of that
 * type. TypeScript types `a + b` on objects by its own rules (an error, so
 * any), so the outer operator of `a + b + c` couldn't dispatch and stayed
 * JavaScript's own (`add(a, b) + c`, string concatenation) (PEP-052 deferred
 * item 6). Undefined when it isn't such an expression.
 *
 * Decided as the rewrite decides it, bottom-up: a leaf operand's type (by
 * the checker, see {@link chainLeafType}), then at each operator an activated
 * candidate whose method returns the type parameter (`resultIsSelf`, from the
 * typeclass declaration), exactly one instance for the left operand's type
 * from scope (resolveInstance), and a right operand that fits -- itself
 * possibly a rewritten operator (`a + b * 2`, `a - (b - c)`), so both
 * operands of every operator in the tree are typed this way. Walked
 * iteratively (an explicit post-order stack, so neither a long left-nested
 * chain nor a deep right-nested one recurses) and memoized per node, so
 * `1 + 1 + ... + 1` costs one walk and no checker call on a binary
 * expression (whose type TypeScript doesn't cache).
 */
export function rewrittenChainType(
  ctx: AskingContext,
  expr: ts.Expression,
  activated: TypeclassRefSet,
  hooks: OperatorChainHooks
): ts.Type | undefined {
  const cache = cacheFor(ctx.typeChecker);
  const stack: Array<{ node: OperatorExpression; expanded: boolean }> = [];
  const push = (e: ts.Expression) => {
    const b = chainOperator(e);
    if (b && !cache.has(b)) stack.push({ node: b, expanded: false });
  };
  push(expr);
  while (stack.length > 0) {
    const top = stack[stack.length - 1];
    if (!top.expanded) {
      top.expanded = true;
      if (ts.isBinaryExpression(top.node)) push(top.node.right);
      push(firstOperandOf(top.node));
      continue;
    }
    stack.pop();
    if (cache.has(top.node)) continue;
    const first = chainOperandType(ctx, firstOperandOf(top.node), activated, hooks);
    cache.set(top.node, first ? chainStepType(ctx, top.node, first, activated, hooks) : null);
  }
  return chainOperandType(ctx, expr, activated, hooks) ?? undefined;
}

/**
 * The type a rewritten operand has, when the rewrite gives it one TypeScript
 * doesn't: an operator expression (`b * 2`), or a same-file `const` with no
 * type annotation whose initializer is one (`const product = a * b`, which
 * TypeScript types `number`; a const's type IS its initializer's). Undefined
 * for anything else -- the checker's type is the right one there.
 */
export function rewrittenOperandType(
  ctx: AskingContext,
  expr: ts.Expression,
  activated: TypeclassRefSet,
  hooks: OperatorChainHooks
): ts.Type | undefined {
  if (activated.size === 0) return undefined;
  if (chainOperator(expr)) return rewrittenChainType(ctx, expr, activated, hooks);
  const init = rewrittenConstInitializer(ctx, expr);
  return init ? rewrittenChainType(ctx, init, activated, hooks) : undefined;
}

/**
 * `expr` (parentheses aside) names a `const` declared in this file without a
 * type annotation, whose initializer is an operator expression: that
 * initializer (following const-to-const aliases a few steps). By symbol.
 */
function rewrittenConstInitializer(
  ctx: AskingContext,
  expr: ts.Expression
): ts.Expression | undefined {
  let e = expr;
  for (let depth = 0; depth < 8; depth++) {
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (chainOperator(e)) return e;
    if (!ts.isIdentifier(e) || isSyntheticNode(e)) return undefined;
    // `{ total }` reads the variable: the name's own symbol is the property's.
    const sym = ts.isShorthandPropertyAssignment(e.parent)
      ? ctx.typeChecker.getShorthandAssignmentValueSymbol(e.parent)
      : ctx.typeChecker.getSymbolAtLocation(e);
    const decl = sym?.valueDeclaration;
    if (
      !decl ||
      !ts.isVariableDeclaration(decl) ||
      decl.type ||
      !decl.initializer ||
      decl.getSourceFile() !== ctx.sourceFile ||
      !ts.isVariableDeclarationList(decl.parent) ||
      !(decl.parent.flags & ts.NodeFlags.Const)
    ) {
      return undefined;
    }
    e = decl.initializer;
  }
  return undefined;
}

/** The operand that an operator dispatches on. */
function firstOperandOf(node: OperatorExpression): ts.Expression {
  return ts.isBinaryExpression(node) ? node.left : node.operand;
}

/** An operand's type in a chain: computed (and cached) for an operator, else {@link chainLeafType}. */
function chainOperandType(
  ctx: AskingContext,
  e: ts.Expression,
  activated: TypeclassRefSet,
  hooks: OperatorChainHooks
): ts.Type | null {
  const b = chainOperator(e);
  if (b) return cacheFor(ctx.typeChecker).get(b) ?? null;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return chainLeafType(ctx, e, activated, hooks);
}

/**
 * A leaf operand's type, when it is an object type that could have an
 * instance: the checker's, or, for a const bound to a rewritten operator
 * (`const p = a * b`), that operator's rewritten type.
 */
function chainLeafType(
  ctx: AskingContext,
  leaf: ts.Expression,
  activated: TypeclassRefSet,
  hooks: OperatorChainHooks
): ts.Type | null {
  // A synthetic node is outside the checker's contract (CLAUDE.md).
  if (isSyntheticNode(leaf) || isNullOrUndefinedExpr(leaf)) return null;
  try {
    const init = rewrittenConstInitializer(ctx, leaf);
    if (init) return rewrittenChainType(ctx, init, activated, hooks) ?? null;
    const t = ctx.typeChecker.getTypeAtLocation(leaf);
    return isPrimitiveByFlags(t) || admitsNullish(t) ? null : t;
  } catch (error) {
    hooks.warn(
      leaf,
      `typesugar could not resolve the type of '${sourceTextOf(leaf)}' at the start of an ` +
        `operator chain (${error}); the chain's operators stay native.`
    );
    return null;
  }
}

/** `node`'s type once rewritten, given its first operand's type; null if it isn't rewritten to one. */
function chainStepType(
  ctx: AskingContext,
  node: OperatorExpression,
  first: ts.Type,
  activated: TypeclassRefSet,
  hooks: OperatorChainHooks
): ts.Type | null {
  const step = ts.isBinaryExpression(node)
    ? operatorRewriteStep(ctx, node, first, activated, hooks)
    : unaryRewriteStep(ctx, node, first, activated, hooks);
  return step?.resultIsSelf ? step.dispatchType : null;
}

/**
 * The type the rewrite gives the right operand of `node`: its rewritten type
 * (an operator, or a const bound to one), else the checker's, without
 * null/undefined. Undefined for a synthetic node (outside the checker's
 * contract, CLAUDE.md).
 */
function rightOperandType(
  ctx: AskingContext,
  node: ts.BinaryExpression,
  activated: TypeclassRefSet,
  hooks: OperatorChainHooks
): ts.Type | undefined {
  if (isSyntheticNode(node.right)) return undefined;
  const t =
    rewrittenOperandType(ctx, node.right, activated, hooks) ??
    ctx.typeChecker.getTypeAtLocation(node.right);
  return admitsNullish(t) ? ctx.typeChecker.getNonNullableType(t) : t;
}

/**
 * The declared (un-narrowed) type of an operand that names a variable,
 * parameter or property, without null/undefined, or undefined. Read from the
 * symbol, not the expression, so assignment narrowing doesn't apply. A
 * synthetic node is outside the checker's contract (CLAUDE.md): undefined.
 */
export function declaredOperandType(
  ctx: AskingContext,
  operand: ts.Expression,
  hooks: Pick<OperatorChainHooks, "warn">
): ts.Type | undefined {
  const declared = declaredTypeOf(ctx, operand, hooks);
  return declared && ctx.typeChecker.getNonNullableType(declared);
}

/** {@link declaredOperandType}, with null and undefined where it has them. */
function declaredTypeOf(
  ctx: AskingContext,
  operand: ts.Expression,
  hooks: Pick<OperatorChainHooks, "warn">
): ts.Type | undefined {
  let e = operand;
  while (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e)) e = e.expression;
  const named = ts.isIdentifier(e) ? e : ts.isPropertyAccessExpression(e) ? e.name : undefined;
  if (!named || isSyntheticNode(named)) return undefined;
  const checker = ctx.typeChecker;
  try {
    let sym = checker.getSymbolAtLocation(named);
    if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
    if (!sym || !(sym.flags & (ts.SymbolFlags.Variable | ts.SymbolFlags.Property))) {
      return undefined;
    }
    return checker.getTypeOfSymbol(sym);
  } catch (error) {
    hooks.warn(
      operand,
      `typesugar could not read the declared type of '${sourceTextOf(e)}' (${error}); ` +
        `its narrowed type is used.`
    );
    return undefined;
  }
}

/**
 * The operand's type at the operator may be NARROWED: `const s: Shape =
 * { kind: "c", r: 1 }` makes `s` the "c" variant there, and the instance is
 * `Shape`'s. When the narrowed type has none, the operands' declared types
 * (the variable's or property's, by symbol: {@link declaredOperandType}) are
 * tried, left then right. A declared type is only tried when BOTH operands
 * are assignable to it (checker assignability): `a === b` with `a: Foo` and
 * `b: Bar` must not borrow `b`'s type and call Bar's instance with a Foo.
 * Only an object type: a primitive one (`n: number` in `1 / n`) would
 * dispatch a literal operand to the primitive's instances. Shared by the
 * rewrite and the diagnostic filter, so both try the same types.
 */
export function declaredDispatchTypes(
  ctx: AskingContext,
  node: ts.BinaryExpression,
  leftType: ts.Type,
  rightType: ts.Type,
  hooks: OperatorChainHooks
): ts.Type[] {
  const types: ts.Type[] = [];
  for (const operand of [node.left, node.right]) {
    const declared = declaredOperandType(ctx, operand, hooks);
    if (
      !declared ||
      declared === leftType ||
      isPrimitiveByFlags(declared) ||
      types.includes(declared)
    ) {
      continue;
    }
    if (allFit(ctx, [leftType, rightType], declared, node, hooks)) types.push(declared);
  }
  return types;
}

/** Can a value of each of the `types` be one of the type `declared`? */
function allFit(
  ctx: AskingContext,
  types: readonly ts.Type[],
  declared: ts.Type,
  at: ts.Node,
  hooks: Pick<OperatorChainHooks, "warn">
): boolean {
  const { typeChecker: checker } = ctx;
  try {
    return types.every((type) => checker.isTypeAssignableTo(type, declared));
  } catch (error) {
    hooks.warn(
      at,
      `typesugar could not check whether '${sourceTextOf(at)}' fits ` +
        `'${checker.typeToString(declared)}' (${error}); its instance was not tried.`
    );
    return false;
  }
}

/**
 * The declared types to try for a method of `receiver`, whose type here is `type`, when that has
 * no instance: as {@link declaredDispatchTypes} for an operand. There is no second operand that a
 * primitive could be wrong for, so a `string | number` counts too. One that can be null or
 * undefined is tried without those first, and then as it is declared.
 */
export function declaredReceiverTypes(
  ctx: AskingContext,
  receiver: ts.Expression,
  type: ts.Type,
  hooks: Pick<OperatorChainHooks, "warn">
): ts.Type[] {
  const whole = declaredTypeOf(ctx, receiver, hooks);
  if (!whole || whole.flags & ts.TypeFlags.Any) return [];
  const types = new Set([ctx.typeChecker.getNonNullableType(whole), whole]);
  types.delete(type);
  return [...types].filter((declared) => allFit(ctx, [type], declared, receiver, hooks));
}

/**
 * Whether the operator `node`, with left operand type `left` (non-nullable,
 * not primitive), is rewritten: exactly one activated candidate with an
 * instance for `left` (or, when it is narrowed, for an operand's declared
 * type: {@link declaredDispatchTypes}) in scope, and, when the method's right
 * parameter is the type parameter, a right operand that fits (an operator
 * operand typed as rewritten). Its method's `resultIsSelf` and the type the
 * instance is for, or undefined when it stays native. The rewrite's own
 * decision, without its diagnostics.
 */
function operatorRewriteStep(
  ctx: AskingContext,
  node: ts.BinaryExpression,
  left: ts.Type,
  activated: TypeclassRefSet,
  hooks: OperatorChainHooks
): OperatorRewriteStep | undefined {
  if (isSyntheticNode(node) || hooks.optedOut(node)) return undefined;
  const op = getOperatorString(node.operatorToken.kind);
  if (!op) return undefined;
  const candidates = getOperatorCandidates(ctx.program, activated, op);
  let found: { method: string; rightOperandIsSelf: boolean; resultIsSelf: boolean } | undefined;
  let resolved: ResolvedInstance | undefined;
  let forType: ts.Type | undefined;
  let dispatchType = left;
  try {
    let right: ts.Type | null | undefined = null;
    const rightType = (): ts.Type | undefined => {
      if (right === null) right = rightOperandType(ctx, node, activated, hooks);
      return right;
    };
    let fallback: ts.Type[] | undefined;
    const fallbackTypes = (): ts.Type[] => {
      if (!fallback) {
        const r = rightType();
        fallback = r ? declaredDispatchTypes(ctx, node, left, r, hooks) : [];
      }
      return fallback;
    };
    for (const candidate of candidates) {
      let r = resolveOperatorInstance(ctx, candidate.typeclass, left, node);
      let via = left;
      if (!r) {
        for (const t of fallbackTypes()) {
          r = resolveOperatorInstance(ctx, candidate.typeclass, t, node);
          if (r) {
            via = t;
            break;
          }
        }
      }
      if (!r) continue;
      // Ambiguous, or two typeclasses apply: the rewrite reports it and stays native.
      if (r.kind === "ambiguous" || found) return undefined;
      found = candidate;
      resolved = r;
      forType = r.forType;
      dispatchType = via;
    }
    if (!found) return undefined;
    if (found.rightOperandIsSelf) {
      // An operator operand: already typed inside rewrittenChainType's
      // post-order walk (a cache hit, no recursion), computed here otherwise.
      const r = isPrimitiveTypedOperator(node.right)
        ? (rewrittenChainType(ctx, node.right, activated, hooks) ?? undefined)
        : rightType();
      if (!r || !ctx.typeChecker.isTypeAssignableTo(r, forType ?? dispatchType)) return undefined;
    }
  } catch (error) {
    hooks.warn(
      node,
      `typesugar could not check the operator chain at '${sourceTextOf(node)}' (${error}); ` +
        `the operators it is an operand of stay native.`
    );
    return undefined;
  }
  return {
    resultIsSelf: found.resultIsSelf,
    dispatchType,
    method: found.method,
    resolved: resolved!,
  };
}

/** What {@link operatorRewriteStep} decided: the method and instance the operator is rewritten to. */
interface OperatorRewriteStep {
  resultIsSelf: boolean;
  /** The type the instance was found for (the first operand's, or a declared type). */
  dispatchType: ts.Type;
  method: string;
  resolved: ResolvedInstance;
}

/**
 * Is the operator expression `node` rewritten by the typeclass-operator
 * rewrite? For the diagnostic filter, which must suppress TypeScript's
 * operand errors (TS2362/TS2363/TS2365) exactly where the operator goes away.
 * Mirrors the decision of `tryRewriteTypeclassUnaryOperator`, or `tryRewriteTypeclassOperator`'s: both operands typed as
 * rewritten (a chain, a const bound to a rewritten operator), the operand
 * types' nullability removed, a non-primitive left type, one instance from
 * scope (trying the operands' declared types for a narrowed operand, as the
 * rewrite does: {@link declaredDispatchTypes}), and a right operand that
 * fits. Returns the result type when the method returns the instance type,
 * else `true`; `undefined` when the operator stays native.
 */
export function operatorRewriteResult(
  ctx: AskingContext,
  node: OperatorExpression,
  activated: TypeclassRefSet,
  hooks: OperatorChainHooks
): ts.Type | true | undefined {
  const step = operatorStep(ctx, node, activated, hooks);
  if (!step) return undefined;
  return step.resultIsSelf ? step.dispatchType : true;
}

/**
 * The dictionary binding an operator in generic code is rewritten to call
 * (`a + b` with `a: A` and `c: Calc<A>` in scope → `c.add(a, b)`): the
 * binding's name and the method, or undefined when the operator isn't
 * rewritten to a dictionary in scope. For the auto-specializer, which copies
 * a generic function's SOURCE body (where the operator is still written) and
 * must inline the instance for it as it does for a written `c.add(a, b)`.
 * `nullable`: an operand's type admits null/undefined, where the rewrite
 * guards the call (a comparison keeps its native result for a nullish
 * operand), which the specializer doesn't reproduce. Decided exactly as the
 * rewrite decides it (binary: {@link operatorRewriteStep}; prefix unary: a
 * type parameter's dictionary for an activated one-parameter `@op`).
 */
export function dictionaryOperatorDispatch(
  ctx: AskingContext,
  node: OperatorExpression,
  activated: TypeclassRefSet,
  hooks: OperatorChainHooks
): { binding: string; method: string; nullable: boolean } | undefined {
  if (activated.size === 0 || isSyntheticNode(node) || hooks.optedOut(node)) return undefined;
  if (ts.isBinaryExpression(node)) {
    const step = binaryOperatorStep(ctx, node, activated, hooks);
    if (!step?.resolved.binding) return undefined;
    let nullable = false;
    try {
      const checker = ctx.typeChecker;
      nullable =
        (!isPrimitiveTypedOperator(node.left) &&
          admitsNullish(checker.getTypeAtLocation(node.left))) ||
        (!isPrimitiveTypedOperator(node.right) &&
          admitsNullish(checker.getTypeAtLocation(node.right)));
    } catch (error) {
      hooks.warn(node, `typesugar could not resolve the operand types of an operator (${error}).`);
      nullable = true;
    }
    return { binding: step.resolved.exportName, method: step.method, nullable };
  }
  const step = unaryOperatorStep(ctx, node, activated, hooks);
  return step?.resolved.binding
    ? { binding: step.resolved.exportName, method: step.method, nullable: false }
    : undefined;
}

/**
 * Whether an operator is rewritten to an instance's method, whatever file it
 * is in: `dictionary` when that instance is a parameter or other binding in
 * scope (see {@link dictionaryOperatorDispatch}), `instance` when it is a
 * concrete one.
 */
export function operatorRewriteKind(
  ctx: AskingContext,
  node: OperatorExpression,
  activated: TypeclassRefSet,
  hooks: OperatorChainHooks
): "dictionary" | "instance" | undefined {
  if (activated.size === 0 || isSyntheticNode(node) || hooks.optedOut(node)) return undefined;
  const step = operatorStep(ctx, node, activated, hooks);
  return step && (step.resolved.binding ? "dictionary" : "instance");
}

/** An operator that an activated typeclass has. */
export interface TypeclassOperator {
  /** The types of its operands, as rewritten. */
  readonly operands: readonly ts.Type[];
  /** Is it rewritten to a call of the instance's method? The rewrite reports it otherwise. */
  readonly isCall: boolean;
}

/**
 * The operator `node`, if an activated typeclass has it: one that has an instance for the (left)
 * operand, or that its type derives. The rewrite calls the instance's method there, or reports why it
 * can't. It says nothing of an operator that no typeclass has.
 */
export function operandsOfTypeclass(
  ctx: AskingContext,
  node: OperatorExpression,
  activated: TypeclassRefSet,
  hooks: OperatorChainHooks
): TypeclassOperator | undefined {
  if (activated.size === 0 || isSyntheticNode(node) || hooks.optedOut(node)) return undefined;
  const isBinary = ts.isBinaryExpression(node);
  const op = isBinary
    ? getOperatorString(node.operatorToken.kind)
    : getPrefixUnaryOperatorString(node.operator);
  const arity = isBinary ? "binary" : "unary";
  const candidates = op ? getOperatorCandidates(ctx.program, activated, op, arity) : [];
  if (candidates.length === 0) return undefined;
  const checker = ctx.typeChecker;
  const failed = (error: unknown): void =>
    hooks.warn(node, `typesugar could not resolve the operand types of an operator (${error}).`);
  try {
    const first = isBinary
      ? leftOperandType(ctx, node, activated, hooks)
      : unaryOperandType(ctx, node, activated, hooks);
    if (!first || isPrimitiveByFlags(first)) return undefined;
    const second = isBinary ? rightOperandType(ctx, node, activated, hooks) : undefined;
    const types = [
      first,
      ...(isBinary && second ? declaredDispatchTypes(ctx, node, first, second, hooks) : []),
    ];
    const hasInstance = candidates.some(({ typeclass }) =>
      types.some((type) => resolveOperatorInstance(ctx, typeclass, type, node))
    );
    const isDerived = (type: ts.Type) => isDerivedFor(ctx, type, candidates, failed);
    if (!hasInstance && !types.some(isDerived)) return undefined;
    const step = operatorStep(ctx, node, activated, hooks);
    return { operands: second ? [first, second] : [first], isCall: step !== undefined };
  } catch (error) {
    failed(error);
    return undefined;
  }
}

/** Does `type`, by its declaration, derive a typeclass of `candidates`? By identity (PEP-060 item 13). */
export function isDerivedFor(
  { typeChecker, program }: Pick<AskingContext, "typeChecker" | "program">,
  type: ts.Type,
  candidates: readonly { readonly typeclass: TypeclassRef }[],
  onFailure: (error: unknown) => void
): boolean {
  const declarations = [type.aliasSymbol, type.getSymbol()].flatMap((s) => s?.declarations ?? []);
  return declarations.some((declaration) =>
    derivedTypeclassesOf(typeChecker, declaration, program, (_name, e) => onFailure(e)).some((d) =>
      candidates.some((c) => sameTypeclassRef(c.typeclass, d.typeclass))
    )
  );
}

/** What `node` is rewritten to, if it is: as the rewrite decides, without its diagnostics. */
function operatorStep(
  ctx: AskingContext,
  node: OperatorExpression,
  activated: TypeclassRefSet,
  hooks: OperatorChainHooks
): OperatorRewriteStep | undefined {
  return ts.isBinaryExpression(node)
    ? binaryOperatorStep(ctx, node, activated, hooks)
    : unaryOperatorStep(ctx, node, activated, hooks);
}

/** {@link binaryOperatorStep} for `-v`: as `tryRewriteTypeclassUnaryOperator` decides. */
function unaryOperatorStep(
  ctx: AskingContext,
  node: ts.PrefixUnaryExpression,
  activated: TypeclassRefSet,
  hooks: OperatorChainHooks
): OperatorRewriteStep | undefined {
  if (activated.size === 0) return undefined;
  try {
    const operand = unaryOperandType(ctx, node, activated, hooks);
    return operand && unaryRewriteStep(ctx, node, operand, activated, hooks);
  } catch (error) {
    hooks.warn(node, `typesugar could not resolve the operand type of an operator (${error}).`);
    return undefined;
  }
}

/** The type that `-v` dispatches on, if it can: the operand's, as rewritten. */
export function unaryOperandType(
  ctx: AskingContext,
  { operand }: ts.PrefixUnaryExpression,
  activated: TypeclassRefSet,
  hooks: OperatorChainHooks
): ts.Type | undefined {
  if (isSyntheticNode(operand) || isNullOrUndefinedExpr(operand)) return undefined;
  const type =
    rewrittenOperandType(ctx, operand, activated, hooks) ??
    (isPrimitiveTypedOperator(operand) ? undefined : ctx.typeChecker.getTypeAtLocation(operand));
  return type && !isPrimitiveByFlags(type) ? type : undefined;
}

/** {@link operatorRewriteStep} for `-v`, with an operand of the type `operand`. */
function unaryRewriteStep(
  ctx: AskingContext,
  node: ts.PrefixUnaryExpression,
  operand: ts.Type,
  activated: TypeclassRefSet,
  hooks: OperatorChainHooks
): OperatorRewriteStep | undefined {
  if (isSyntheticNode(node) || hooks.optedOut(node)) return undefined;
  const op = getPrefixUnaryOperatorString(node.operator);
  if (!op) return undefined;
  try {
    let found: OperatorRewriteStep | undefined;
    for (const candidate of getOperatorCandidates(ctx.program, activated, op, "unary")) {
      const resolved = resolveOperatorInstance(ctx, candidate.typeclass, operand, node);
      if (!resolved) continue;
      // Ambiguous, or two typeclasses apply: the rewrite reports it and stays native.
      if (resolved.kind === "ambiguous" || found) return undefined;
      const { method, resultIsSelf } = candidate;
      found = { method, resultIsSelf, dispatchType: operand, resolved };
    }
    return found;
  } catch (error) {
    hooks.warn(node, `typesugar could not resolve the operand type of an operator (${error}).`);
    return undefined;
  }
}

/** Prefix-unary operator tokens `@op` can map (the rewrite's own list). */
export function getPrefixUnaryOperatorString(kind: ts.SyntaxKind): string | undefined {
  switch (kind) {
    case ts.SyntaxKind.MinusToken:
      return "-";
    case ts.SyntaxKind.PlusToken:
      return "+";
    case ts.SyntaxKind.ExclamationToken:
      return "!";
    case ts.SyntaxKind.TildeToken:
      return "~";
    default:
      return undefined;
  }
}

/** {@link operatorRewriteResult}'s decision, with the method and instance. */
function binaryOperatorStep(
  ctx: AskingContext,
  node: ts.BinaryExpression,
  activated: TypeclassRefSet,
  hooks: OperatorChainHooks
): OperatorRewriteStep | undefined {
  const left = leftOperandType(ctx, node, activated, hooks);
  return left && operatorRewriteStep(ctx, node, left, activated, hooks);
}

/** The type that the binary operator `node` dispatches on, if it can: the left operand's, as rewritten. */
function leftOperandType(
  ctx: AskingContext,
  node: ts.BinaryExpression,
  activated: TypeclassRefSet,
  hooks: OperatorChainHooks
): ts.Type | undefined {
  if (activated.size === 0 || isSyntheticNode(node)) return undefined;
  if (isNullOrUndefinedExpr(node.left) || isNullOrUndefinedExpr(node.right)) return undefined;
  const checker = ctx.typeChecker;
  let left: ts.Type | undefined;
  try {
    left =
      rewrittenOperandType(ctx, node.left, activated, hooks) ??
      (isPrimitiveTypedOperator(node.left) ? undefined : checker.getTypeAtLocation(node.left));
    if (!left || (left.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) !== 0) {
      return undefined;
    }
    if (admitsNullish(left)) left = checker.getNonNullableType(left);
  } catch (error) {
    hooks.warn(node, `typesugar could not resolve the operand types of an operator (${error}).`);
    return undefined;
  }
  return isPrimitiveByFlags(left) ? undefined : left;
}
