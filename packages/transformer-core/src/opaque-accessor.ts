/**
 * Erasing an `@opaque` type's accessor (`b.value` → `b`).
 *
 * The JavaScript has the receiver; the checked text keeps the read (core's
 * erased-expression.ts), so TypeScript narrows it, follows an optional chain
 * through it and types what it gives. Two things need more than that:
 *
 * - an optional chain: `b?.value.k` is `b?.k`, whose `?.` is on another link
 *   (`finishChainHead`), and `b?.value` isn't `null` for a `null` `b`;
 * - a write: `b.value = 1` assigns `b`, so `b` has to be assignable
 *   (`keptWriteTarget`).
 *
 * A read whose erasure would be another value stays as it is, and is reported
 * (TS9228): `delete b.value`, which would delete `b`, is one.
 *
 * Which accessor a name means is decided by the declaration the receiver's
 * type resolves to (`getMemberRewrites`), never by its name.
 */

import * as ts from "typescript";
import {
  type AccessorRewrite,
  type MacroContextImpl,
  type TypeRewriteEntry,
  eraseTagName,
  eraseTo,
  erasedValueOf,
  exponentBase,
  forEachTypeWithin,
  getMemberRewrites,
  getTypeRewriteForType,
  isErased,
  parenthesizedErasure,
  preserveSourceMap,
  skipErasures,
} from "@typesugar/core";
import type { VisitFn } from "./transformer-utils.js";
import { generatedScopesOf } from "./generated-scope.js";
import { isReadonlyTarget, isUncheckedModuleExport } from "./readonly-target.js";
import { isInDefiningModule, isProgramNode, programTypeRewrites } from "./rewriting.js";

// ---------------------------------------------------------------------------
// Which accesses are erased
// ---------------------------------------------------------------------------

interface AccessorErasure {
  readonly entry: TypeRewriteEntry;
  readonly accessor: AccessorRewrite;
  /** Is the receiver's type, or a part of it, an intersection: a brand, or what a guard narrowed it to? */
  readonly isNarrowed: boolean;
}

/**
 * Per program: the decision for each property access asked about. Keyed by
 * the program as well as the node, because a watch rebuild reuses the nodes
 * of unchanged files.
 */
const decisions = new WeakMap<
  ts.Program,
  { rewrites: unknown; byNode: WeakMap<ts.Node, AccessorErasure | null> }
>();

/** The erasure `node` gets, if it reads an accessor of an `@opaque` type. Changes nothing. */
function accessorErasureOf(ctx: MacroContextImpl, node: ts.Node): AccessorErasure | undefined {
  if (!ts.isPropertyAccessExpression(node)) return undefined;
  const rewrites = programTypeRewrites(ctx);
  // Cheap pre-filter: no checker call unless some entry has this accessor.
  if (!rewrites.some((e) => e.accessors?.has(node.name.text))) return undefined;
  if (!isProgramNode(node.expression)) return undefined;
  if (node.expression.kind === ts.SyntaxKind.SuperKeyword) return undefined;
  let cache = decisions.get(ctx.program);
  if (!cache || cache.rewrites !== rewrites) {
    cache = { rewrites, byNode: new WeakMap() };
    decisions.set(ctx.program, cache);
  }
  let found = cache.byNode.get(node);
  if (found === undefined) {
    found = decide(ctx, node) ?? null;
    cache.byNode.set(node, found);
  }
  if (!found) return undefined;
  // Where a macro binds the name too, the checker's `b` is another variable, and
  // this one needn't have its brand, or its `null`. Left, it is a TS9228 if it is
  // erased. Any other `b.value` is erased all the same, and a TS9228 if it isn't.
  if (found.isNarrowed && generatedScopesOf(ctx).hidesVariable(ctx.typeChecker)) return undefined;
  if (node.flags & ts.NodeFlags.OptionalChain && isOfMacroBoundName(ctx, node.expression)) {
    return undefined;
  }
  return found;
}

function decide(
  ctx: MacroContextImpl,
  node: ts.PropertyAccessExpression
): AccessorErasure | undefined {
  const checker = ctx.typeChecker;
  const name = node.name.text;
  try {
    let type = checker.getTypeAtLocation(node.expression);
    // Inside an optional chain the receiver's type includes the `undefined`
    // of a short circuit, which never reaches this link; with its own `?.`,
    // neither does a real `null` or `undefined`.
    if (node.questionDotToken) type = checker.getNonNullableType(type);
    else if (node.flags & ts.NodeFlags.OptionalChain) type = withoutShortCircuit(checker, type);
    if (!ctx.isTypeReliable(type)) return undefined;
    const found = erasureOfType(ctx, type, name);
    if (!found) return undefined;
    // A custom accessor doesn't read its receiver, so a chain can't go on
    // from it: `a?.zero.k`.
    if (found.accessor.kind === "custom") return found.accessor.value ? found : undefined;
    // `b?.value.k` becomes `b?.k`, which would turn a `null` value's error
    // into `undefined`.
    if (node.questionDotToken && continues(node) && !ts.isNonNullExpression(node.parent)) {
      const value = checker.getTypeAtLocation(node);
      const nullish = ts.TypeFlags.Null | ts.TypeFlags.Undefined;
      if (constituents(value).some((t) => t.flags & nullish && !isShortCircuit(checker, t))) {
        return undefined;
      }
    }
    // `Box(o.n).value = 1` writes to a value nothing else has, not to `o.n`.
    if (isWriteTarget(node)) {
      if (!isReference(node.expression)) return undefined;
      // `ns.b = 1` throws, and TypeScript doesn't report it: this one is (TS9228).
      if (isUncheckedModuleExport(checker, assignedBy(ctx, node.expression))) return undefined;
    }
    if (isDeleted(node)) return undefined;
    if (isJsxTagName(node) && !canBeJsxTagName(node.expression)) return undefined;
    return found;
  } catch (error) {
    ctx.reportWarning(
      node,
      `typesugar skipped @opaque accessor erasure of '.${name}': the receiver type could not be resolved (${error}).`
    );
    return undefined;
  }
}

/** The erasure of `.name` on a value of `type`. */
function erasureOfType(
  ctx: MacroContextImpl,
  type: ts.Type,
  name: string
): AccessorErasure | undefined {
  const entries = getMemberRewrites(
    ctx.program,
    type,
    name,
    // Transparent scope: not inside the type's own module.
    (entry) =>
      entry.accessors?.has(name) === true && !(entry.transparent && isInDefiningModule(ctx, entry))
  );
  let isNarrowed = false;
  forEachTypeWithin(ctx.typeChecker, type, (t) => {
    isNarrowed ||= t.isIntersection();
    return isNarrowed || getTypeRewriteForType(ctx.program, t) !== undefined;
  });
  const erasures = entries.map((entry) => ({
    entry,
    accessor: entry.accessors!.get(name)!,
    isNarrowed,
  }));
  // Several identity accessors all read the value itself.
  return erasures.length === 1 || erasures.every((e) => e.accessor.kind === "identity")
    ? erasures[0]
    : undefined;
}

/** `x`, `a.b`, `a[b]`, casts aside: something the source can assign to. */
function isReference(e: ts.Expression): boolean {
  e = withoutCasts(e);
  return ts.isIdentifier(e) || ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e);
}

function isJsxTagName(node: ts.Node): boolean {
  const parent = node.parent;
  return (
    (ts.isJsxOpeningElement(parent) ||
      ts.isJsxSelfClosingElement(parent) ||
      ts.isJsxClosingElement(parent)) &&
    parent.tagName === node
  );
}

/** `<o.b/>` and `<B/>` name a component; `<b/>` is the element `b`. */
function canBeJsxTagName(e: ts.Expression): boolean {
  return ts.isPropertyAccessExpression(e) || (ts.isIdentifier(e) && /^[^a-z]/.test(e.text));
}

// ---------------------------------------------------------------------------
// Optional chains, as the source has them
// ---------------------------------------------------------------------------

type Link = ts.PropertyAccessExpression | ts.ElementAccessExpression | ts.CallExpression;

function isLink(n: ts.Node): n is Link {
  return (
    ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n) || ts.isCallExpression(n)
  );
}

/** The link that continues `n`'s optional chain without a `?.` of its own (`.k` in `o?.b.k`). */
function nextLink(n: ts.Node): Link | undefined {
  let child = n;
  while (
    child.parent &&
    ts.isNonNullExpression(child.parent) &&
    child.parent.expression === child
  ) {
    child = child.parent;
  }
  const parent = child.parent;
  return parent &&
    isLink(parent) &&
    parent.expression === child &&
    parent.flags & ts.NodeFlags.OptionalChain &&
    !parent.questionDotToken
    ? parent
    : undefined;
}

function continues(n: ts.Node): boolean {
  return nextLink(n) !== undefined;
}

/**
 * The chain links whose parts are being visited where they stand. An
 * extension call's rewrite takes the receiver out of its chain
 * (`o?.b.value.m()` → `m(o?.b.value)`), and there the receiver ends it. Keyed
 * by program too: a watch rebuild reuses the nodes of an unchanged file, and
 * the extension may have come or gone with another one.
 */
const visitedInPlace = new WeakMap<ts.Program, WeakSet<ts.Node>>();

/** Called before `node`'s children are visited as its children. */
export function enterLink(ctx: MacroContextImpl, node: ts.Node): void {
  if (!isLink(node) || !(node.flags & ts.NodeFlags.OptionalChain)) return;
  let links = visitedInPlace.get(ctx.program);
  if (!links) visitedInPlace.set(ctx.program, (links = new WeakSet()));
  links.add(node);
}

function continuesInPlace(ctx: MacroContextImpl, n: ts.Node): boolean {
  const next = nextLink(n);
  return next !== undefined && visitedInPlace.get(ctx.program)?.has(next) === true;
}

/**
 * Does `t` stand for a chain's short circuit? The checker uses its own
 * `undefined` type for it until the chain ends, distinct from the one a
 * declared `undefined` has. `debugIntrinsicName` is internal; without it, any
 * other `undefined` than the checker's counts.
 */
function isShortCircuit(checker: ts.TypeChecker, t: ts.Type): boolean {
  if (!(t.flags & ts.TypeFlags.Undefined)) return false;
  const name = (t as unknown as { debugIntrinsicName?: string }).debugIntrinsicName;
  return name !== undefined ? name === "optional" : t !== checker.getUndefinedType();
}

function constituents(type: ts.Type): readonly ts.Type[] {
  return type.isUnion() ? type.types : [type];
}

/** `type` without a short circuit's `undefined`; a real `null`/`undefined` stays. */
function withoutShortCircuit(checker: ts.TypeChecker, type: ts.Type): ts.Type {
  const parts = constituents(type);
  if (!parts.some((t) => isShortCircuit(checker, t))) return type;
  const real = parts.some(
    (t) =>
      t.flags & ts.TypeFlags.Null ||
      (t.flags & ts.TypeFlags.Undefined && !isShortCircuit(checker, t))
  );
  return real ? type : checker.getNonNullableType(type);
}

// ---------------------------------------------------------------------------
// The erasure
// ---------------------------------------------------------------------------

/**
 * Erase an `@opaque` type's accessor read (`money.value`) to the receiver
 * itself (an identity accessor) or to the accessor's own expression.
 */
export function tryEraseOpaqueAccessor(
  ctx: MacroContextImpl,
  verbose: boolean,
  visit: VisitFn,
  node: ts.PropertyAccessExpression
): ts.Expression | undefined {
  const erasure = accessorErasureOf(ctx, node);
  if (!erasure) return undefined;
  const { entry, accessor } = erasure;
  const f = ctx.factory;
  const read = (receiver: ts.Expression): ts.Expression =>
    f.updatePropertyAccessExpression(node, receiver, node.name);

  if (verbose) {
    const to = accessor.kind === "custom" ? accessor.value : "receiver";
    console.log(`[typesugar] Accessor erasure: ${entry.typeName}.${node.name.text} -> ${to}`);
  }
  enterLink(ctx, node);
  // What a macro made of such code has its type outside it too:
  // `const z = match(l).case({ b }).then(b)`.
  const isUnsure = erasure.isNarrowed || generatedScopesOf(ctx).hidesVariable(ctx.typeChecker);
  const asRead = { isRead: true, isUnsure };
  const receiver = ts.visitNode(node.expression, visit) as ts.Expression;
  if (isJsxTagName(node)) {
    const name = skipErasures(receiver) as ts.Identifier | ts.PropertyAccessExpression;
    return eraseTagName(name as ts.JsxTagNamePropertyAccess, read(receiver));
  }
  let erased: ts.Expression;
  if (accessor.kind === "custom") {
    const custom = f.createIdentifier(accessor.value!);
    erased = eraseTo(f, custom, () => read(receiver), asRead);
  } else if (isWriteTarget(node)) {
    const written = (r: ts.Expression) => read(keptWriteTarget(ctx, node.expression, r));
    erased = eraseTo(f, receiver, written, asRead);
  } else if (!continuesInPlace(ctx, node) && shortCircuitsOnNull(ctx, node)) {
    // `b?.value` is `undefined` for a `null` b.
    erased = eraseTo(
      f,
      f.createBinaryExpression(
        receiver,
        ts.SyntaxKind.QuestionQuestionToken,
        f.createIdentifier("undefined")
      ),
      (value) => read((value as ts.BinaryExpression).left),
      asRead
    );
  } else if (isCallee(node) && isAccess(skipErasures(receiver))) {
    // `w.b.value()` calls the function with no `this`, as `b.value()` does:
    // `w.b()` would give it `w`.
    erased = eraseTo(
      f,
      f.createComma(f.createNumericLiteral(0), receiver),
      (value) => read((value as ts.BinaryExpression).right),
      asRead
    );
  } else {
    erased = eraseTo(f, receiver, read, asRead);
  }
  return preserveSourceMap(erased, node);
}

function isDetachedValue(e: ts.Expression): boolean {
  return ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.CommaToken;
}

function isAccess(e: ts.Node): boolean {
  return ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e);
}

/** Is the function called, or used as a tag, straight from the read `node`? */
function isCallee(node: ts.Expression): boolean {
  let child: ts.Node = node;
  while (isCast(child.parent)) child = child.parent;
  const { parent } = child;
  return (
    (ts.isCallExpression(parent) && parent.expression === child) ||
    (ts.isTaggedTemplateExpression(parent) && parent.tag === child)
  );
}

/**
 * Does generated code bind the name `price` in `price.value`, `price.a[0].value`,
 * where the source's checker takes it for another variable?
 */
function isOfMacroBoundName(ctx: MacroContextImpl, receiver: ts.Expression): boolean {
  let e = receiver;
  while (
    ts.isPropertyAccessExpression(e) ||
    ts.isElementAccessExpression(e) ||
    ts.isNonNullExpression(e) ||
    ts.isParenthesizedExpression(e)
  ) {
    e = e.expression;
  }
  if (!ts.isIdentifier(e) || !isProgramNode(e)) return false;
  return generatedScopesOf(ctx).binds(e, ctx.typeChecker.getSymbolAtLocation(e));
}

/** `b?.value` where `b` can be `null` and the value can't: `b` alone would give `null`. */
function shortCircuitsOnNull(ctx: MacroContextImpl, node: ts.PropertyAccessExpression): boolean {
  let n: ts.Expression = node;
  while (ts.isPropertyAccessExpression(n) && accessorErasureOf(ctx, n)) {
    if (n.questionDotToken) {
      const isNull = (e: ts.Expression): boolean =>
        constituents(ctx.typeChecker.getTypeAtLocation(e)).some((t) => t.flags & ts.TypeFlags.Null);
      return isNull(n.expression) && !isNull(node);
    }
    n = skipNonNull(n.expression);
  }
  return false;
}

function skipNonNull(e: ts.Expression): ts.Expression {
  while (ts.isNonNullExpression(e)) e = e.expression;
  return e;
}

function isCast(
  e: ts.Node
): e is
  | ts.ParenthesizedExpression
  | ts.NonNullExpression
  | ts.AsExpression
  | ts.SatisfiesExpression
  | ts.TypeAssertion {
  return (
    ts.isParenthesizedExpression(e) ||
    ts.isNonNullExpression(e) ||
    ts.isAsExpression(e) ||
    ts.isSatisfiesExpression(e) ||
    ts.isTypeAssertionExpression(e)
  );
}

function withoutCasts(e: ts.Expression): ts.Expression {
  while (isCast(e)) e = e.expression;
  return e;
}

// ---------------------------------------------------------------------------
// After a node's children were visited
// ---------------------------------------------------------------------------

/**
 * `visited` is `node` with its children visited and nothing else done to it.
 * Completes what an erasure inside it needs at this level.
 */
export function finishErasure(ctx: MacroContextImpl, node: ts.Node, visited: ts.Node): ts.Node {
  if (ts.isBinaryExpression(visited)) return finishExponent(ctx.factory, visited);
  if (ts.isParenthesizedExpression(node) && ts.isParenthesizedExpression(visited)) {
    return parenthesizedErasure(ctx.factory, node, visited.expression) ?? visited;
  }
  if (ts.isExpressionStatement(visited) && opensDeclaration(visited.expression)) {
    const inner = ctx.factory.createParenthesizedExpression(visited.expression);
    return ctx.factory.updateExpressionStatement(visited, inner);
  }
  if (ts.isExportAssignment(visited) && opensDeclaration(visited.expression)) {
    const inner = ctx.factory.createParenthesizedExpression(visited.expression);
    return ctx.factory.updateExportAssignment(visited, visited.modifiers, inner);
  }
  return isLink(node) && isLink(visited) ? finishChainHead(ctx, node, visited) : visited;
}

/**
 * With the constructor gone, does `e` start with `function`, `class` or `{`?
 * At the start of a statement those open a declaration or a block.
 */
function opensDeclaration(e: ts.Expression): boolean {
  let erased = false;
  for (;;) {
    if (ts.isPartiallyEmittedExpression(e)) {
      erased = true;
      e = e.expression;
    } else if (
      ts.isPropertyAccessExpression(e) ||
      ts.isElementAccessExpression(e) ||
      ts.isCallExpression(e) ||
      ts.isAsExpression(e) ||
      ts.isSatisfiesExpression(e) ||
      ts.isNonNullExpression(e)
    ) {
      e = e.expression;
    } else if (ts.isBinaryExpression(e)) e = e.left;
    else if (ts.isConditionalExpression(e)) e = e.condition;
    else if (ts.isPostfixUnaryExpression(e)) e = e.operand;
    else if (ts.isTaggedTemplateExpression(e)) e = e.tag;
    else break;
  }
  return (
    erased &&
    (ts.isFunctionExpression(e) || ts.isClassExpression(e) || ts.isObjectLiteralExpression(e))
  );
}

/** A `**` whose left operand an erasure made unary: see core's `exponentBase`. */
export function finishExponent(
  factory: ts.NodeFactory,
  node: ts.BinaryExpression
): ts.BinaryExpression {
  if (node.operatorToken.kind !== ts.SyntaxKind.AsteriskAsteriskToken) return node;
  const left = exponentBase(factory, node.left);
  return left === node.left
    ? node
    : factory.updateBinaryExpression(node, left, node.operatorToken, node.right);
}

/**
 * `b?.value.k` → `b?.k`: an erased accessor with a `?.` hands it to the next
 * link, `node`.
 */
function finishChainHead(ctx: MacroContextImpl, node: Link, visited: Link): ts.Expression {
  if (!(node.flags & ts.NodeFlags.OptionalChain) || node.questionDotToken) return visited;
  let e: ts.Expression = skipNonNull(node.expression);
  // `x?.w.b.value()`: the chain ends in `(0, x?.w.b)`, so the call needs one too.
  const isDetached =
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(e) &&
    accessorErasureOf(ctx, e)?.accessor.kind === "identity" &&
    isDetachedValue(skipErasures(skipNonNull(visited.expression)));
  while (!isDetached) {
    if (!ts.isPropertyAccessExpression(e)) return visited;
    if (accessorErasureOf(ctx, e)?.accessor.kind !== "identity") return visited;
    if (e.questionDotToken) break;
    e = skipNonNull(e.expression);
  }
  const f = ctx.factory;
  const withQuestionDot = (link: Link, token: ts.QuestionDotToken | undefined): Link =>
    ts.isPropertyAccessExpression(link)
      ? f.updatePropertyAccessChain(
          link as ts.PropertyAccessChain,
          link.expression,
          token,
          link.name
        )
      : ts.isElementAccessExpression(link)
        ? f.updateElementAccessChain(
            link as ts.ElementAccessChain,
            link.expression,
            token,
            link.argumentExpression
          )
        : f.updateCallChain(
            link as ts.CallChain,
            link.expression,
            token,
            link.typeArguments,
            link.arguments
          );
  const moved = withQuestionDot(visited, f.createToken(ts.SyntaxKind.QuestionDotToken));
  return preserveSourceMap(
    eraseTo(f, moved, (link) => withQuestionDot(link as Link, undefined)),
    node
  );
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

/**
 * The receiver of a write (`c.value = 1`) in the checked text. The JavaScript
 * assigns the receiver itself. Where TypeScript allows that, the write stays as
 * written, and what is known of `c.value` with it. Where it doesn't (a `const`,
 * an import, a `readonly` property), the text is `(c = c).value = 1`, for
 * TypeScript to report the error at `c`: so the form is only in a text that has
 * a real error there.
 */
function keptWriteTarget(
  ctx: MacroContextImpl,
  source: ts.Expression,
  receiver: ts.Expression
): ts.Expression {
  if (!isReadonlyTarget(ctx.typeChecker, assignedBy(ctx, source))) return receiver;
  const f = ctx.factory;
  const bare = withoutCasts(source);
  let target = withoutCasts(receiver);
  if (ts.isPropertyAccessExpression(bare) && isErased(target)) {
    // `b.value.value = 1` assigns `b` too.
    const inner = keptWriteTarget(ctx, bare.expression, erasedValueOf(target));
    const read = (r: ts.Expression) => f.updatePropertyAccessExpression(bare, r, bare.name);
    target = eraseTo(f, inner, read, { isRead: true });
  }
  const assignment = f.createAssignment(target, target);
  return f.createParenthesizedExpression(
    bare === source ? assignment : f.createComma(assignment, receiver)
  );
}

/** What a write to `.value` of the source expression `receiver` assigns: `b` for `b.value`, too. */
function assignedBy(ctx: MacroContextImpl, receiver: ts.Expression): ts.Expression {
  let e = withoutCasts(receiver);
  while (ts.isPropertyAccessExpression(e) && accessorErasureOf(ctx, e)) {
    e = withoutCasts(e.expression);
  }
  return e;
}

/** `delete x`, casts around `x` aside. */
function isDeleted(node: ts.Expression): boolean {
  let child: ts.Node = node;
  while (isCast(child.parent)) child = child.parent;
  return ts.isDeleteExpression(child.parent);
}

/** Is the source expression `node` assigned to (`x = 1`, `x++`, `[x] = a`, `for (x of a)`)? */
function isWriteTarget(node: ts.Expression): boolean {
  let child: ts.Node = node;
  for (let parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (ts.isBinaryExpression(parent)) {
      const op = parent.operatorToken.kind;
      if (op < ts.SyntaxKind.FirstAssignment || op > ts.SyntaxKind.LastAssignment) return false;
      return parent.left === child;
    }
    if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) {
      return (
        parent.operator === ts.SyntaxKind.PlusPlusToken ||
        parent.operator === ts.SyntaxKind.MinusMinusToken
      );
    }
    if (ts.isForInStatement(parent) || ts.isForOfStatement(parent)) {
      return parent.initializer === child;
    }
    if (ts.isPropertyAssignment(parent)) {
      if (parent.initializer !== child) return false;
      continue;
    }
    // A pattern's parts, when what encloses them is a target itself.
    if (
      isCast(parent) ||
      ts.isArrayLiteralExpression(parent) ||
      ts.isObjectLiteralExpression(parent) ||
      ts.isSpreadElement(parent) ||
      ts.isSpreadAssignment(parent)
    ) {
      continue;
    }
    return false;
  }
  return false;
}
