/**
 * Erasing an `@opaque` type's accessor (`b.value` → `b`), and the assertions
 * around it (PEP-060 item 3 W2).
 *
 * The expanded program is checked against the declared types, so an erased
 * read is asserted to the type the source gives it: `(b as unknown as T)`.
 * TypeScript treats an assertion as a new expression, which matters in four
 * places, each handled here from what the checker of the program as written
 * says about the same node:
 *
 * - narrowing: `if (b.value.x) b.value.x.y` (`finishErasedAccess`);
 * - optional chains: an assertion inside one ends it (`finishChainHead`);
 * - narrowing of a chain's base: `if (o?.b.value) o.b` (`finishReference`);
 * - writes: `(c as unknown as T) = 1` hides that `c` is a `const`
 *   (`isAssignable`).
 *
 * Which accessor a name means is decided by the declaration the receiver's
 * type resolves to (`getTypeRewriteForType`), never by its name.
 */

import * as ts from "typescript";
import {
  type AccessorRewrite,
  type MacroContextImpl,
  type TypeRewriteEntry,
  assertErased,
  assertNarrowed,
  assertedType,
  cloneTypeNode,
  checkedAgainst,
  cloneNodeDeep,
  declaredTypeNodeAt,
  erasedValueOf,
  exponentBase,
  getTypeRewriteForType,
  isErasureAssertion,
  parenthesizedErasure,
  portableTypeNode,
  PORTABLE_NODE_BUILDER_FLAGS,
  isTypeNodeNameableAt,
  preserveSourceMap,
  readsThroughErasure,
  isStandardType,
  typeNodeOfExpression,
} from "@typesugar/core";
import type { VisitFn } from "./transformer-utils.js";
import { isTypedAsWritten } from "./expanded-type-node.js";
import { generatedScopesOf } from "./generated-scope.js";
import {
  erasureSite,
  isInDefiningModule,
  isProgramNode,
  isTypedFromExpansion,
  isValueReferencePosition,
  programTypeRewrites,
  warnUnasserted,
} from "./rewriting.js";

// ---------------------------------------------------------------------------
// Which accesses are erased
// ---------------------------------------------------------------------------

interface AccessorErasure {
  readonly entry: TypeRewriteEntry;
  readonly accessor: AccessorRewrite;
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
  // Whether `b?.value` is `undefined` or the value's own `null` depends on what
  // `b` is, and the checker's `b` is another variable. Left, it is a TS9227.
  if (node.flags & ts.NodeFlags.OptionalChain && isOfMacroBoundName(ctx, node.expression)) {
    return undefined;
  }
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
  return found ?? undefined;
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
    const found = erasureOfType(ctx, type, name, 0);
    if (!found) return undefined;
    // A custom accessor doesn't read its receiver, so a chain can't go on
    // from it: `a?.zero.k`.
    if (found.accessor.kind === "custom") return found.accessor.value ? found : undefined;
    // `b?.value.k` becomes `b?.k`, which would turn a `null` value's error
    // into `undefined`.
    if (node.questionDotToken && continues(node) && !ts.isNonNullExpression(node.parent)) {
      const value = checker.getTypeAtLocation(node);
      if (nullishOf(checker, value, false).length > 0) return undefined;
    }
    // `Box(o.n).value = 1` writes to a value nothing else has, not to `o.n`.
    if (isWriteTarget(node) && !isReference(node.expression)) return undefined;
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

/** The erasure of `.name` on a value of `type`; for a union, one every member agrees on. */
function erasureOfType(
  ctx: MacroContextImpl,
  type: ts.Type,
  name: string,
  depth: number
): AccessorErasure | undefined {
  const resolved = getTypeRewriteForType(ctx.program, type);
  if (resolved) {
    const { entry } = resolved;
    const accessor = entry.accessors?.get(name);
    if (!accessor) return undefined;
    // Transparent scope: not inside the type's own module.
    if (entry.transparent && isInDefiningModule(ctx, entry)) return undefined;
    return { entry, accessor };
  }
  if (depth > 8) return undefined;
  if (type.isUnion()) {
    const all = type.types.map((t) => erasureOfType(ctx, t, name, depth + 1));
    return all.every((e) => e?.accessor.kind === "identity") ? all[0] : undefined;
  }
  if (type.flags & ts.TypeFlags.Instantiable) {
    const constraint = ctx.typeChecker.getBaseConstraintOfType(type);
    return constraint && constraint !== type
      ? erasureOfType(ctx, constraint, name, depth + 1)
      : undefined;
  }
  return undefined;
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

/** The `null`/`undefined` in `type`, as type nodes; a short circuit's only when asked for. */
function nullishOf(
  checker: ts.TypeChecker,
  type: ts.Type,
  shortCircuit: boolean,
  factory: ts.NodeFactory = ts.factory
): ts.TypeNode[] {
  const out: ts.TypeNode[] = [];
  const parts = constituents(type);
  if (
    parts.some(
      (t) => t.flags & ts.TypeFlags.Undefined && (shortCircuit || !isShortCircuit(checker, t))
    )
  ) {
    out.push(factory.createKeywordTypeNode(ts.SyntaxKind.UndefinedKeyword));
  }
  if (parts.some((t) => t.flags & ts.TypeFlags.Null)) {
    out.push(factory.createLiteralTypeNode(factory.createNull()));
  }
  return out;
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
  const name = node.name.text;

  if (accessor.kind === "custom") {
    if (verbose) {
      console.log(`[typesugar] Accessor erasure: ${entry.typeName}.${name} -> ${accessor.value}`);
    }
    const custom = ctx.factory.createIdentifier(accessor.value!);
    const type = accessTypeNode(ctx, node);
    return preserveSourceMap(type ? assertErased(ctx.factory, custom, type) : custom, node);
  }

  if (verbose) {
    console.log(`[typesugar] Accessor erasure: ${entry.typeName}.${name} -> receiver`);
  }
  enterLink(ctx, node);
  const receiver = ts.visitNode(node.expression, visit) as ts.Expression;
  // The chain goes on (`o?.b.value.k`): an assertion here would end it, so
  // its head is asserted instead (finishChainHead).
  if (continuesInPlace(ctx, node)) return receiver;

  let erased = erasedValueOf(receiver);
  // A constructor's argument stays checked: `Box<string>(1).value`.
  const checked = checkedAgainst(receiver);
  // A write assigns the receiver: asserted, `(c as unknown as T) = x` would
  // hide that `c` can't be assigned. Left as it is, B reports that; without
  // the source's casts, which would hide it as well.
  if (isWriteTarget(node) && !isWritableAccess(ctx, node)) {
    return preserveSourceMap(withoutCasts(erased), node);
  }
  if (isJsxTagName(node)) return preserveSourceMap(withoutCasts(erased), node);
  erased = preserveSourceMap(erased, node.expression);
  const nullAsUndefined = shortCircuitsOnNull(ctx, node);
  if (nullAsUndefined) {
    // `b?.value` is `undefined` for a `null` b.
    erased = ctx.factory.createBinaryExpression(
      erased,
      ts.SyntaxKind.QuestionQuestionToken,
      ctx.factory.createIdentifier("undefined")
    );
  }
  // A macro binds the name the source's checker took for another: the type it
  // gives is that one's. With no assertion the check sees the value as it is.
  if (isOfMacroBoundName(ctx, node.expression)) return preserveSourceMap(erased, node);
  const type =
    typeFromExpansion(ctx, node, receiver) ??
    withNarrowedBindings(ctx, node, accessTypeNode(ctx, node));
  return preserveSourceMap(
    type ? assertErased(ctx.factory, erased, type, nullAsUndefined ? undefined : checked) : erased,
    node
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

/**
 * `(Box<typeof n>)["value"]`: the type of an accessor on a receiver the
 * source's checker doesn't know the type of (see expanded-type-node.ts).
 */
function typeFromExpansion(
  ctx: MacroContextImpl,
  node: ts.PropertyAccessExpression,
  receiver: ts.Expression
): ts.TypeNode | undefined {
  const f = ctx.factory;
  // A short circuit's `undefined` isn't in either type below; that of the
  // chain's only link, `f()?.value`, can be added.
  const only = node.questionDotToken && !(node.expression.flags & ts.NodeFlags.OptionalChain);
  if (only && !continues(node)) {
    if (isTypedAsWritten(ctx, node.expression)) return undefined;
    if (!isStandardType(ctx.program, ctx.typeChecker, "NonNullable", node)) return undefined;
    const box = typeNodeOfExpression(ctx.program, ctx.typeChecker, node.expression);
    return (
      box &&
      f.createUnionTypeNode([
        f.createIndexedAccessTypeNode(
          f.createTypeReferenceNode("NonNullable", [box]),
          f.createLiteralTypeNode(f.createStringLiteral(node.name.text))
        ),
        f.createKeywordTypeNode(ts.SyntaxKind.UndefinedKeyword),
      ])
    );
  }
  if (node.flags & ts.NodeFlags.OptionalChain) return undefined;
  while (ts.isParenthesizedExpression(receiver) && !isTypedFromExpansion(receiver)) {
    receiver = receiver.expression;
  }
  const declared = isTypedFromExpansion(receiver) ? assertedType(receiver) : undefined;
  if (declared) {
    return f.createIndexedAccessTypeNode(
      cloneTypeNode(declared),
      f.createLiteralTypeNode(f.createStringLiteral(node.name.text))
    );
  }
  try {
    if (isTypedAsWritten(ctx, node.expression)) return undefined;
    return typeNodeOfExpression(ctx.program, ctx.typeChecker, node);
  } catch (error) {
    warnUnasserted(ctx, node, "an erased accessor", error);
    return undefined;
  }
}

/**
 * `type` for `node` as the source of a pattern: `const { user } = b.value`
 * after a test of `b.value.user`. TypeScript narrows what a pattern takes
 * from a reference, not from an assertion, so the narrowed properties are
 * added to the type: `T & { user: User }`.
 */
function withNarrowedBindings(
  ctx: MacroContextImpl,
  node: ts.Expression,
  type: ts.TypeNode | undefined
): ts.TypeNode | undefined {
  let child: ts.Node = node;
  while (ts.isParenthesizedExpression(child.parent)) child = child.parent;
  const { parent } = child;
  if (
    !type ||
    !ts.isVariableDeclaration(parent) ||
    parent.initializer !== child ||
    !ts.isObjectBindingPattern(parent.name)
  ) {
    return type;
  }
  try {
    const narrowed = narrowedProperties(ctx, parent.name, ctx.typeChecker.getTypeAtLocation(node));
    return narrowed ? ctx.factory.createIntersectionTypeNode([type, narrowed]) : type;
  } catch (error) {
    warnUnasserted(ctx, node, "a pattern's source", error);
    return type;
  }
}

/** The properties `pattern` takes whose type the source narrowed, as a type. */
function narrowedProperties(
  ctx: MacroContextImpl,
  pattern: ts.ObjectBindingPattern,
  source: ts.Type
): ts.TypeNode | undefined {
  const { typeChecker: checker, factory: f } = ctx;
  const parts: ts.TypeNode[] = [];
  for (const element of pattern.elements) {
    const key = element.propertyName ?? element.name;
    if (element.dotDotDotToken || !(ts.isIdentifier(key) || ts.isStringLiteral(key))) continue;
    if (element.initializer) continue;
    const property = checker.getPropertyOfType(source, key.text);
    if (!property) continue;
    const declared = checker.getTypeOfSymbol(property);
    const at = checker.getTypeAtLocation(element.name);
    if (at.flags & ts.TypeFlags.Any) continue;
    const narrowed =
      at !== declared &&
      checker.isTypeAssignableTo(at, declared) &&
      !checker.isTypeAssignableTo(declared, at);
    const own = narrowed ? declaredTypeNodeAt(erasureSite(ctx), at, element) : undefined;
    const inner = ts.isObjectBindingPattern(element.name)
      ? narrowedProperties(ctx, element.name, at)
      : undefined;
    const value = own && inner ? f.createIntersectionTypeNode([own, inner]) : (own ?? inner);
    if (value) {
      // One object type each: a pattern can take a property twice (`{ s, s: { a } }`).
      parts.push(
        f.createTypeLiteralNode([
          f.createPropertySignature(undefined, cloneNodeDeep(key), undefined, value),
        ])
      );
    }
  }
  return parts.length > 1 ? f.createIntersectionTypeNode(parts) : parts[0];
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

/** The type the source gives `node`, as a node valid there; none if it can't be written. */
function accessTypeNode(ctx: MacroContextImpl, node: ts.Expression): ts.TypeNode | undefined {
  try {
    return typeNodeAt(ctx, ctx.typeChecker.getTypeAtLocation(node), node);
  } catch (error) {
    warnUnasserted(ctx, node, "an erased accessor", error);
    return undefined;
  }
}

function typeNodeAt(
  ctx: MacroContextImpl,
  type: ts.Type,
  location: ts.Node
): ts.TypeNode | undefined {
  // `Box<any>`'s value, as declared. (A name a macro binds is `any` here as
  // well: typeFromExpansion comes first.)
  if (type.flags & ts.TypeFlags.Any) {
    return ctx.factory.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword);
  }
  if (type.flags & ts.TypeFlags.Unknown) {
    return ctx.factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword);
  }
  return declaredTypeNodeAt(erasureSite(ctx), type, location);
}

// ---------------------------------------------------------------------------
// After a node's children were visited
// ---------------------------------------------------------------------------

/**
 * `visited` is `node` with its children visited and nothing else done to it.
 * Completes the assertions an erasure inside it needs at this level.
 */
export function finishErasure(ctx: MacroContextImpl, node: ts.Node, visited: ts.Node): ts.Node {
  if (ts.isShorthandPropertyAssignment(node) && ts.isShorthandPropertyAssignment(visited)) {
    return finishShorthand(ctx, node, visited);
  }
  if (!ts.isExpression(node) || !ts.isExpression(visited)) return visited;
  if (ts.isBinaryExpression(visited)) return finishExponent(ctx.factory, visited);
  if (ts.isParenthesizedExpression(node) && ts.isParenthesizedExpression(visited)) {
    const swapped = parenthesizedErasure(ctx.factory, node, visited.expression);
    return swapped ? preserveSourceMap(swapped, node) : visited;
  }
  const isReference = ts.isIdentifier(node) || ts.isPropertyAccessExpression(node);
  if (!isReference && !isLink(node)) return visited;
  if (programTypeRewrites(ctx).length === 0 || !isProgramNode(node)) return visited;
  let out: ts.Expression = visited;
  try {
    if (isLink(node) && isLink(out)) out = finishChainHead(ctx, node, out);
    if (!ts.isCallExpression(node) && !ts.isIdentifier(node)) {
      out = finishErasedAccess(ctx, node as ts.AccessExpression, out);
    }
    if (isReference && out === visited) out = finishReference(ctx, node, out);
  } catch (error) {
    warnUnasserted(ctx, node, "an expression with an erased accessor", error);
  }
  return out;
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

// --- Narrowing -------------------------------------------------------------

/**
 * `b.value.x` after the source narrowed it: TypeScript doesn't narrow a
 * reference through an assertion, so it is asserted to the narrowed type.
 * That type is the checker's for the same node of the program as written, so
 * what the source got wrong (no check, the wrong check) stays an error.
 */
function finishErasedAccess(
  ctx: MacroContextImpl,
  node: ts.AccessExpression,
  visited: ts.Expression
): ts.Expression {
  if (!readsThroughErasure(visited) || continuesInPlace(ctx, node)) return visited;
  const parent = node.parent;
  if (ts.isDeleteExpression(parent) || isJsxTagName(node)) return visited;
  if (isWriteTarget(node) && !isAssignable(ctx.typeChecker, node)) return visited;
  const narrowed = narrowedTypeOf(ctx, node);
  const own = narrowed && declaredTypeNodeAt(erasureSite(ctx), narrowed, node);
  const declared = own ?? accessTypeNode(ctx, node);
  const bound = withNarrowedBindings(ctx, node, declared);
  const type = bound !== declared ? bound : own;
  return type ? preserveSourceMap(assertNarrowed(ctx.factory, visited, type), node) : visited;
}

/** The type at `node`, when it differs from the one its receiver's type declares. */
function narrowedTypeOf(ctx: MacroContextImpl, node: ts.AccessExpression): ts.Type | undefined {
  const checker = ctx.typeChecker;
  const at = withoutShortCircuit(checker, checker.getTypeAtLocation(node));
  if (at.flags & ts.TypeFlags.Any) return undefined;
  const receiver = checker.getNonNullableType(checker.getTypeAtLocation(node.expression));
  if (receiver.flags & ts.TypeFlags.Any) return undefined;
  let name: string | undefined;
  if (ts.isPropertyAccessExpression(node)) {
    // A missing property is the source's own error.
    if (!checker.getSymbolAtLocation(node) && !indexTypeOf(checker, receiver, node.name.text)) {
      return undefined;
    }
    name = node.name.text;
  } else if (ts.isStringLiteralLike(node.argumentExpression)) {
    name = node.argumentExpression.text;
  } else if (ts.isNumericLiteral(node.argumentExpression)) {
    name = node.argumentExpression.text;
  }
  // An element under another key (`b.value[k]`): its own type isn't
  // available, so the type at the node is asserted whether narrowed or not.
  if (name === undefined) return at;
  const property = checker.getPropertyOfType(receiver, name);
  const declared = property
    ? checker.getTypeOfSymbol(property)
    : indexTypeOf(checker, receiver, name);
  if (!declared) return undefined;
  // A chain's own `undefined`, or an optional property's.
  const plain = (t: ts.Type): ts.Type => checker.getNonNullableType(t);
  const lost = (flag: ts.TypeFlags): boolean => {
    const has = (t: ts.Type): boolean => constituents(t).some((c) => c.flags & flag);
    return has(declared) && !has(at);
  };
  // `noUncheckedIndexedAccess` adds the `undefined` a checked read no longer has.
  if (
    !property &&
    ctx.program.getCompilerOptions().noUncheckedIndexedAccess &&
    !isPlainAssignmentTarget(node) &&
    !constituents(at).some((t) => t.flags & ts.TypeFlags.Undefined)
  ) {
    return at;
  }
  return lost(ts.TypeFlags.Null) || lost(ts.TypeFlags.Undefined) || plain(at) !== plain(declared)
    ? at
    : undefined;
}

/** `node = x`: the target isn't read. */
function isPlainAssignmentTarget(node: ts.Expression): boolean {
  let child: ts.Expression = node;
  while (isCast(child.parent)) child = child.parent;
  const { parent } = child;
  return ts.isBinaryExpression(parent)
    ? parent.left === child && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
    : isWriteTarget(node) &&
        !ts.isPrefixUnaryExpression(parent) &&
        !ts.isPostfixUnaryExpression(parent);
}

function indexTypeOf(
  checker: ts.TypeChecker,
  receiver: ts.Type,
  name: string
): ts.Type | undefined {
  return applicableIndex(checker, receiver, name)?.type;
}

/** The index signature a property named `name` is read through. */
function applicableIndex(
  checker: ts.TypeChecker,
  receiver: ts.Type,
  name: string
): ts.IndexInfo | undefined {
  const numeric = String(Number(name)) === name;
  return (
    (numeric ? checker.getIndexInfoOfType(receiver, ts.IndexKind.Number) : undefined) ??
    indexInfoFor(checker, receiver, checker.getStringLiteralType(name))
  );
}

/** The index signature of `object` whose keys include `key` (`string`, `symbol`, `\`a${string}\``). */
function indexInfoFor(
  checker: ts.TypeChecker,
  object: ts.Type,
  key: ts.Type
): ts.IndexInfo | undefined {
  const all = checker.getIndexInfosOfType(object);
  return (
    all.find((i) => i.keyType.flags & ts.TypeFlags.TemplateLiteral && takes(checker, i, key)) ??
    all.find((i) => takes(checker, i, key))
  );
}

function takes(checker: ts.TypeChecker, info: ts.IndexInfo, key: ts.Type): boolean {
  return (
    checker.isTypeAssignableTo(key, info.keyType) ||
    // A `string` index signature takes numbers.
    ((info.keyType.flags & ts.TypeFlags.String) !== 0 &&
      (key.flags & ts.TypeFlags.NumberLike) !== 0)
  );
}

// --- A chain's base, narrowed by the chain ----------------------------------

/**
 * `if (o?.b.value) o.b`: the source's test on the chain also narrows `o`, and
 * the assertion around the erased chain hides that from B. So a reference to
 * such a base that the source narrowed is asserted to its type there.
 */
function finishReference(
  ctx: MacroContextImpl,
  node: ts.Identifier | ts.PropertyAccessExpression,
  visited: ts.Expression
): ts.Expression {
  const bases = chainBasesOf(ctx);
  if (bases.size === 0) return visited;
  const key = referenceKey(ctx.typeChecker, node);
  if (!key || !bases.get(key.root)?.has(key.path)) return visited;
  if (ts.isIdentifier(node) && !isValueReferencePosition(node)) return visited;
  const parent = node.parent;
  if (
    (isLink(parent) && parent.expression === node && parent.questionDotToken) ||
    ts.isDeleteExpression(parent) ||
    ts.isDecorator(parent) ||
    !isExpressionPosition(node) ||
    isJsxTagName(node) ||
    isWriteTarget(node) ||
    continues(node)
  ) {
    return visited;
  }
  return assertNarrowedReference(ctx, node, ctx.typeChecker.getSymbolAtLocation(node), visited);
}

/** `{ o }` where the source narrowed `o` by such a chain: `{ o: (o as O) }`. */
function finishShorthand(
  ctx: MacroContextImpl,
  node: ts.ShorthandPropertyAssignment,
  visited: ts.ShorthandPropertyAssignment
): ts.ObjectLiteralElementLike {
  if (programTypeRewrites(ctx).length === 0 || !isProgramNode(node)) return visited;
  if (node.objectAssignmentInitializer || isWriteTarget(node.parent)) return visited;
  const bases = chainBasesOf(ctx);
  if (bases.size === 0) return visited;
  try {
    const symbol = ctx.typeChecker.getShorthandAssignmentValueSymbol(node);
    if (!symbol || !bases.get(symbol)?.has("")) return visited;
    const name = ctx.factory.createIdentifier(node.name.text);
    const value = assertNarrowedReference(ctx, node.name, symbol, name);
    if (value === name) return visited;
    return preserveSourceMap(
      ctx.factory.createPropertyAssignment(ctx.factory.createIdentifier(node.name.text), value),
      node
    );
  } catch (error) {
    warnUnasserted(ctx, node, `'${node.name.text}'`, error);
    return visited;
  }
}

/** `(visited as T)` when the source narrowed `null`/`undefined` from `symbol`'s type at `node`. */
function assertNarrowedReference(
  ctx: MacroContextImpl,
  node: ts.Identifier | ts.PropertyAccessExpression,
  symbol: ts.Symbol | undefined,
  visited: ts.Expression
): ts.Expression {
  const checker = ctx.typeChecker;
  const at = checker.getTypeAtLocation(node);
  if (!symbol || at.flags & (ts.TypeFlags.Any | ts.TypeFlags.Never)) return visited;
  const declared = checker.getTypeOfSymbol(symbol);
  if (nullishOf(checker, at, true).length >= nullishOf(checker, declared, true).length) {
    return visited;
  }
  const type = declaredTypeNodeAt(erasureSite(ctx), at, node);
  return type ? preserveSourceMap(assertNarrowed(ctx.factory, visited, type), node) : visited;
}

/** Is `node` read as a value (not part of a type, an import or an `extends`)? */
function isExpressionPosition(node: ts.Expression): boolean {
  return !ts.isExpressionWithTypeArguments(node.parent) && !ts.isPartOfTypeNode(node);
}

/** The root of a reference: what it names, or `this` of the file. */
type ReferenceRoot = ts.Symbol | "this";

/** `a.b.c` as its root's symbol and the path from it; undefined for any other expression. */
function referenceKey(
  checker: ts.TypeChecker,
  e: ts.Expression
): { root: ReferenceRoot; path: string } | undefined {
  let path = "";
  for (;;) {
    e = skipNonNull(e);
    if (ts.isPropertyAccessExpression(e)) {
      path = `.${e.name.text}${path}`;
      e = e.expression;
    } else if (ts.isParenthesizedExpression(e)) {
      e = e.expression;
    } else if (e.kind === ts.SyntaxKind.ThisKeyword) {
      return { root: "this", path };
    } else if (ts.isIdentifier(e)) {
      const symbol = checker.getSymbolAtLocation(e);
      return symbol && { root: symbol, path };
    } else {
      return undefined;
    }
  }
}

/**
 * Per file of the program: the references before a `?.` in every chain that
 * has an erased accessor. Derived from the source as written, so it doesn't
 * depend on what the pass has visited.
 */
const chainBases = new WeakMap<
  ts.Program,
  { rewrites: unknown; byFile: WeakMap<ts.SourceFile, Map<ReferenceRoot, Set<string>>> }
>();

function chainBasesOf(ctx: MacroContextImpl): Map<ReferenceRoot, Set<string>> {
  const rewrites = programTypeRewrites(ctx);
  let cache = chainBases.get(ctx.program);
  if (!cache || cache.rewrites !== rewrites) {
    cache = { rewrites, byFile: new WeakMap() };
    chainBases.set(ctx.program, cache);
  }
  const cached = cache.byFile.get(ctx.sourceFile);
  if (cached) return cached;
  const bases = new Map<ReferenceRoot, Set<string>>();
  cache.byFile.set(ctx.sourceFile, bases);
  if (!ctx.sourceFile.text.includes("?.")) return bases;
  const visit = (n: ts.Node): void => {
    if (n.flags & ts.NodeFlags.OptionalChain && accessorErasureOf(ctx, n)) {
      let e: ts.Expression = n as ts.PropertyAccessExpression;
      while (isLink(e) || ts.isNonNullExpression(e)) {
        if (isLink(e) && e.questionDotToken) {
          const key = referenceKey(ctx.typeChecker, e.expression);
          if (key) {
            const paths = bases.get(key.root);
            if (paths) paths.add(key.path);
            else bases.set(key.root, new Set([key.path]));
          }
        }
        e = e.expression;
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(ctx.sourceFile);
  return bases;
}

// --- The head of a chain with an erased accessor -----------------------------

/**
 * `node` is the first link of the chain as it will be printed (the one with
 * the `?.`). When a later link was erased, the chain's base is asserted to a
 * type that gives the rest of the chain its declared types, with the `?.`
 * still outside the assertion:
 *
 *   `o?.b.value.k` → `(o as unknown as { b: { k: number } } | undefined)?.b.k`
 *
 * An erased accessor with the `?.` itself hands it to the next link:
 * `b?.value.k` → `b?.k`.
 */
function finishChainHead(ctx: MacroContextImpl, node: Link, visited: Link): Link {
  if (!(node.flags & ts.NodeFlags.OptionalChain)) return visited;
  // The erased accessors between the base and `node`, outermost first.
  const run: ts.PropertyAccessExpression[] = [];
  let base: ts.Expression | undefined = node.questionDotToken ? node.expression : undefined;
  let nonNulls = 0;
  if (!base) {
    let e: ts.Expression = node.expression;
    for (;;) {
      while (ts.isNonNullExpression(e)) {
        e = e.expression;
        nonNulls++;
      }
      if (!ts.isPropertyAccessExpression(e)) return visited;
      if (accessorErasureOf(ctx, e)?.accessor.kind !== "identity") return visited;
      run.push(e);
      if (e.questionDotToken) {
        base = e.expression;
        break;
      }
      e = e.expression;
    }
  }
  let visitedBase: ts.Expression = visited.expression;
  if (run.length > 0) {
    for (let i = 0; i < nonNulls && ts.isNonNullExpression(visitedBase); i++) {
      visitedBase = visitedBase.expression;
    }
  }

  const steps: Link[] = [...run.reverse(), node];
  for (let next = nextLink(node); next; next = nextLink(next)) steps.push(next);
  const erased = steps.map((s) => accessorErasureOf(ctx, s)?.accessor.kind === "identity");
  // The last link whose type B couldn't work out from the base's own type:
  // an erased one, or one the source narrowed behind an erasure.
  let last = -1;
  let crossed = readsThroughErasure(visitedBase);
  const lastPrinted = erased.lastIndexOf(false);
  for (let i = 0; i < lastPrinted; i++) {
    const step = steps[i];
    if (erased[i]) {
      crossed = true;
      last = i;
    } else if (crossed && !ts.isCallExpression(step) && narrowedTypeOf(ctx, step)) {
      last = i;
    }
  }
  if (last < 0) return visited;

  const type = baseTypeNode(ctx, base, steps.slice(0, last + 1), erased);
  const head = type
    ? preserveSourceMap(
        assertErased(ctx.factory, erasedValueOf(visitedBase), type, checkedAgainst(visitedBase)),
        base
      )
    : visitedBase;
  const questionDot =
    visited.questionDotToken ?? ctx.factory.createToken(ts.SyntaxKind.QuestionDotToken);
  const f = ctx.factory;
  const out = ts.isPropertyAccessExpression(visited)
    ? f.createPropertyAccessChain(head, questionDot, visited.name)
    : ts.isElementAccessExpression(visited)
      ? f.createElementAccessChain(head, questionDot, visited.argumentExpression)
      : f.createCallChain(head, questionDot, visited.typeArguments, visited.arguments);
  return preserveSourceMap(out, node);
}

/**
 * The type to assert `base` to, so that `steps` read from it give the last
 * one's declared type: one object type per link. Undefined (nothing is
 * asserted, and B reports the link it can't type) for a link this can't
 * describe: a private member, a generic call, a key of some other type.
 */
function baseTypeNode(
  ctx: MacroContextImpl,
  base: ts.Expression,
  steps: readonly Link[],
  erased: readonly boolean[]
): ts.TypeNode | undefined {
  const { factory: f, typeChecker: checker } = ctx;
  const withNullish = (node: ts.TypeNode, nullish: ts.TypeNode[]): ts.TypeNode =>
    nullish.length > 0 ? f.createUnionTypeNode([node, ...nullish]) : node;

  const last = steps[steps.length - 1];
  const lastType = checker.getTypeAtLocation(last);
  const lastValue =
    constituents(lastType).length > 1 ? checker.getNonNullableType(lastType) : lastType;
  let node = typeNodeAt(ctx, lastValue, last);
  if (!node) return undefined;
  if (lastValue !== lastType) node = withNullish(node, nullishOf(checker, lastType, false, f));

  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (!erased[i]) {
      const holder = holderTypeNode(ctx, step, node);
      if (!holder) return undefined;
      node = holder;
    }
    // What the source declares nullable without a `?.` after it stays an error.
    if (i > 0) {
      node = withNullish(
        node,
        nullishOf(checker, checker.getTypeAtLocation(steps[i - 1]), false, f)
      );
    }
  }
  return withNullish(node, nullishOf(checker, checker.getTypeAtLocation(base), true, f));
}

/** The type of something whose `step` gives `value`: `{ b: value }`, `() => value`. */
function holderTypeNode(
  ctx: MacroContextImpl,
  step: Link,
  value: ts.TypeNode
): ts.TypeNode | undefined {
  const { factory: f, typeChecker: checker } = ctx;
  const property = (name: string): ts.TypeNode =>
    f.createTypeLiteralNode([
      f.createPropertySignature(
        undefined,
        /^[A-Za-z_$][\w$]*$/.test(name) ? f.createIdentifier(name) : f.createStringLiteral(name),
        undefined,
        value
      ),
    ]);
  if (ts.isPropertyAccessExpression(step)) {
    if (ts.isPrivateIdentifier(step.name)) return undefined;
    const symbol = checker.getSymbolAtLocation(step);
    const hidden = ts.ModifierFlags.Private | ts.ModifierFlags.Protected;
    if (
      symbol
        ? (symbol.declarations ?? []).some((d) => ts.getCombinedModifierFlags(d) & hidden)
        : !applicableIndex(
            checker,
            checker.getNonNullableType(checker.getTypeAtLocation(step.expression)),
            step.name.text
          )
    ) {
      return undefined;
    }
    return property(step.name.text);
  }
  if (ts.isElementAccessExpression(step)) {
    const argument = step.argumentExpression;
    // An error in the source (a missing key) has no type here either.
    if (checker.getTypeAtLocation(step).flags & ts.TypeFlags.Any) return undefined;
    if (ts.isStringLiteralLike(argument)) return property(argument.text);
    const key = checker.getTypeAtLocation(argument);
    const all = (flags: ts.TypeFlags): boolean => constituents(key).every((t) => t.flags & flags);
    const keyword = all(ts.TypeFlags.NumberLike)
      ? ts.SyntaxKind.NumberKeyword
      : all(ts.TypeFlags.StringLike)
        ? ts.SyntaxKind.StringKeyword
        : undefined;
    if (!keyword) return undefined;
    return f.createTypeLiteralNode([
      f.createIndexSignature(
        undefined,
        [
          f.createParameterDeclaration(
            undefined,
            undefined,
            "key",
            undefined,
            f.createKeywordTypeNode(keyword)
          ),
        ],
        value
      ),
    ]);
  }
  if (step.typeArguments) return undefined;
  const signature = checker.getResolvedSignature(step);
  if (!signature?.declaration) return undefined;
  const written = checker.signatureToSignatureDeclaration(
    signature,
    ts.SyntaxKind.FunctionType,
    step,
    PORTABLE_NODE_BUILDER_FLAGS
  );
  if (!written || !ts.isFunctionTypeNode(written) || written.typeParameters) return undefined;
  const fn = portableTypeNode(
    ctx.program,
    checker,
    ctx.sourceFile,
    // Called on the object type made here, not on the `this` the source declares.
    f.updateFunctionTypeNode(
      written,
      undefined,
      f.createNodeArray(
        written.parameters.filter((p) => !(ts.isIdentifier(p.name) && p.name.text === "this"))
      ),
      value
    )
  );
  return fn && isTypeNodeNameableAt(checker, fn, step) ? fn : undefined;
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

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

/**
 * May the erased write to `node` (`b.value = x`) be asserted: the accessor
 * isn't read-only, and its receiver can be assigned?
 */
function isWritableAccess(ctx: MacroContextImpl, node: ts.PropertyAccessExpression): boolean {
  try {
    const accessor = ctx.typeChecker.getSymbolAtLocation(node);
    if (accessor && isReadonlySymbol(accessor)) return false;
    return isAssignable(ctx.typeChecker, node.expression);
  } catch (error) {
    warnUnasserted(ctx, node, `'.${node.name.text}'`, error);
    return false;
  }
}

/**
 * Can the source expression `target` be assigned? The checker's own rules
 * for an assignment's left side, read from its symbols and types, so a
 * getter, `as const`, `readonly T[]` and a module's exports count as
 * read-only whatever the declaration says.
 */
function isAssignable(checker: ts.TypeChecker, target: ts.Expression): boolean {
  target = withoutCasts(target);
  if (ts.isIdentifier(target)) return isVariable(checker.getSymbolAtLocation(target));
  if (!ts.isPropertyAccessExpression(target) && !ts.isElementAccessExpression(target)) {
    return false;
  }
  const receiver = withoutCasts(target.expression);
  const receiverType = checker.getTypeAtLocation(target.expression);
  if (receiverType.flags & ts.TypeFlags.Any) return true;
  const inOwnConstructor = (symbol: ts.Symbol): boolean =>
    receiver.kind === ts.SyntaxKind.ThisKeyword && isOwnConstructorField(target, symbol);

  if (ts.isPropertyAccessExpression(target)) {
    const symbol = checker.getSymbolAtLocation(target);
    // `N.x` of a namespace; a module's exports (`import * as ns`) are not.
    if (symbol && symbol.flags & ts.SymbolFlags.Variable) {
      const holder = ts.isIdentifier(receiver) ? checker.getSymbolAtLocation(receiver) : undefined;
      return !isModuleNamespace(checker, holder) && isVariable(symbol);
    }
    const name = target.name.text;
    const property =
      symbol && symbol.flags & (ts.SymbolFlags.Property | ts.SymbolFlags.Accessor)
        ? symbol
        : undefined;
    if (property) return !isReadonlySymbol(property) || inOwnConstructor(property);
    // Through an index signature, whose own symbol may be given here.
    return isKeyWritable(checker, receiverType, name);
  }

  // `ns["x"]`: a module's or namespace's own variable, as in `ns.x`.
  const holder = ts.isIdentifier(receiver) ? checker.getSymbolAtLocation(receiver) : undefined;
  if (isModuleNamespace(checker, holder)) return false;
  const object =
    receiverType.flags & ts.TypeFlags.Instantiable
      ? checker.getBaseConstraintOfType(receiverType)
      : receiverType;
  if (!object) return false;
  const keys = keysOf(checker, checker.getTypeAtLocation(target.argumentExpression));
  return (
    keys.length > 0 &&
    keys.every((key) => {
      const property = propertyOfKey(checker, object, key);
      if (property && property.flags & ts.SymbolFlags.Variable) return isVariable(property);
      if (property && inOwnConstructor(property)) return true;
      return isTypeKeyWritable(checker, object, key);
    })
  );
}

function isVariable(symbol: ts.Symbol | undefined): boolean {
  const declaration = symbol?.valueDeclaration;
  return (
    !!declaration &&
    (symbol.flags & ts.SymbolFlags.Variable) !== 0 &&
    (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Constant) === 0
  );
}

/** Does `symbol` name a whole module (`import * as ns`, `import ns = require()`)? */
function isModuleNamespace(checker: ts.TypeChecker, symbol: ts.Symbol | undefined): boolean {
  if (!symbol) return false;
  const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  return (target.declarations ?? []).some((d) => ts.isSourceFile(d));
}

function isKeyWritable(checker: ts.TypeChecker, object: ts.Type, name: string): boolean {
  if (object.isUnion()) return object.types.every((t) => isKeyWritable(checker, t, name));
  const property = checker.getPropertyOfType(object, name);
  if (property) return !isReadonlySymbol(property);
  const info = applicableIndex(checker, object, name);
  return !!info && !info.isReadonly;
}

/** The property a literal or unique-symbol key names. */
function propertyOfKey(
  checker: ts.TypeChecker,
  object: ts.Type,
  key: ts.Type
): ts.Symbol | undefined {
  if (key.isStringLiteral() || key.isNumberLiteral()) {
    return checker.getPropertyOfType(object, String(key.value));
  }
  if (!(key.flags & ts.TypeFlags.UniqueESSymbol)) return undefined;
  const { escapedName } = key as ts.UniqueESSymbolType;
  return checker.getPropertiesOfType(object).find((p) => p.escapedName === escapedName);
}

function isTypeKeyWritable(checker: ts.TypeChecker, object: ts.Type, key: ts.Type): boolean {
  if (object.isUnion()) return object.types.every((t) => isTypeKeyWritable(checker, t, key));
  const property = propertyOfKey(checker, object, key);
  if (property) return !isReadonlySymbol(property);
  const info =
    (key.flags & ts.TypeFlags.NumberLike
      ? checker.getIndexInfoOfType(object, ts.IndexKind.Number)
      : undefined) ?? indexInfoFor(checker, object, key);
  return !!info && !info.isReadonly;
}

/** The single keys `key` can be: its union's members, and its constraint's for a type parameter. */
function keysOf(checker: ts.TypeChecker, key: ts.Type): ts.Type[] {
  if (key.isUnion()) return key.types.flatMap((t) => keysOf(checker, t));
  if (key.flags & ts.TypeFlags.Instantiable && !(key.flags & ts.TypeFlags.TemplateLiteral)) {
    const constraint = checker.getBaseConstraintOfType(key);
    return constraint && constraint !== key ? keysOf(checker, constraint) : [];
  }
  return [key];
}

/**
 * Is `this.x` (`target`) a field of the class whose constructor it is
 * written in directly, where a `readonly` one may be assigned?
 */
function isOwnConstructorField(target: ts.Expression, field: ts.Symbol): boolean {
  if (!(field.flags & ts.SymbolFlags.Property)) return false;
  let container: ts.Node | undefined = target.parent;
  while (container) {
    if (
      ts.isPropertyDeclaration(container) ||
      ts.isModuleBlock(container) ||
      (ts.isFunctionLike(container) && !isImmediatelyInvoked(container))
    ) {
      break;
    }
    container = container.parent;
  }
  if (!container || !ts.isConstructorDeclaration(container)) return false;
  const owner = field.valueDeclaration?.parent;
  return owner === container.parent || owner === container;
}

/** `(() => …)()`: its body runs as part of the function around it. */
function isImmediatelyInvoked(fn: ts.Node): boolean {
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return false;
  let child: ts.Node = fn;
  while (ts.isParenthesizedExpression(child.parent)) child = child.parent;
  return ts.isCallExpression(child.parent) && child.parent.expression === child;
}

/** `readonly`, a getter with no setter, or read-only by its type (`as const`, `Readonly<T>`). */
function isReadonlySymbol(symbol: ts.Symbol): boolean {
  if (symbol.flags & ts.SymbolFlags.Accessor && !(symbol.flags & ts.SymbolFlags.SetAccessor)) {
    return true;
  }
  const declaration = symbol.valueDeclaration;
  if (declaration && ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Readonly) {
    return true;
  }
  // The checker's own flag on a property it made (TypeScript has no public
  // reader for it): CheckFlags.Readonly.
  const { getCheckFlags, CheckFlags } = ts as unknown as {
    getCheckFlags?: (symbol: ts.Symbol) => number;
    CheckFlags?: { Readonly: number };
  };
  return !!getCheckFlags && !!CheckFlags && (getCheckFlags(symbol) & CheckFlags.Readonly) !== 0;
}
