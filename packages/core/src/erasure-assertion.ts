/**
 * Explicit conversions at the points where an expansion erases an `@opaque`
 * or `@adt` type (PEP-060 item 3, Q1 (b)).
 *
 * The expansion erases `Some(x)` to `x`, `None` to `null`, `m.value` to `m`,
 * and so on, so expanded code holds an underlying value where the
 * declarations say `interface Option<A>`. The expanded program is checked
 * against the declarations as written (the declared view), so each erasure
 * asserts its boundary:
 *
 *   `Some(x)`  →  `(x satisfies number | null) as unknown as Option<number>`
 *
 * `T` (`Option<number>`) is the type the replaced expression had in the
 * program the macros query, from its checker; `U` is the underlying type the
 * `@opaque` tag (or the `@adt`) declares, instantiated with `T`'s type
 * arguments, so the erased value is still checked against it. The assertions
 * are erased from the JavaScript.
 *
 * Where the site has no name for `T` (its module doesn't export it), it is
 * written through the erased expression itself (expression-type-node.ts). Where
 * that isn't possible either, nothing is asserted and the expanded program
 * reports the error, so the gap is visible. Where only `U` can't be, the
 * conversion is written without its `satisfies`.
 */

import * as ts from "typescript";
import { cloneNodeDeep, isSyntheticNode } from "./ast-utils.js";
import { typeNodeThroughExpression } from "./expression-type-node.js";
import {
  PORTABLE_NODE_BUILDER_FLAGS,
  portableTypeNode,
  typeToPortableTypeNode,
} from "./portable-type-node.js";
import { getTypeRewriteForType, type TypeRewriteEntry } from "./type-rewrite-registry.js";
import { sharedAcrossBuilds } from "./shared-state.js";
import { canonicalSymbol, isTypeNodeNameableAt } from "./type-node-scope.js";

/** What an erasure site needs from the macro context. */
export interface ErasureSite {
  readonly program: ts.Program;
  readonly checker: ts.TypeChecker;
  /** The file being expanded (the program's SourceFile). */
  readonly sourceFile: ts.SourceFile;
  readonly factory: ts.NodeFactory;
}

/** The type nodes an erasure at one site asserts with. */
export interface ErasureTypes {
  /** `T`: the declared (opaque) type, as the site can write it. */
  readonly declared: ts.TypeNode;
  /** `U`: the underlying type instantiated with `T`'s arguments, when the site can write it. */
  readonly underlying?: ts.TypeNode;
  /** `U` without its `null`/`undefined` members: the payload a null test narrows to. */
  readonly payload?: ts.TypeNode;
  /** The rewrite `T` resolves to. */
  readonly entry: TypeRewriteEntry;
}

/**
 * The type nodes for an erasure of a value of `type` at `site`, when `type`
 * is an `@opaque`/`@adt` type (by declaration identity) and the site can
 * write it. `site` must be a node of the program (the checker needs a real
 * location); checker failures propagate, so the caller reports them.
 */
export function erasureTypesAt(
  site: ErasureSite,
  type: ts.Type,
  location: ts.Node
): ErasureTypes | undefined {
  if (isSyntheticNode(location) || !location.parent) return undefined;
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return undefined;
  const found = getTypeRewriteForType(site.program, type);
  if (!found) return undefined;
  const declared = declaredTypeNodeAt(site, type, location);
  if (!declared) return undefined;
  const underlying = underlyingTypeNode(site, found.entry, found.symbol, declared, location);
  return {
    declared,
    underlying,
    payload: underlying && withoutNullish(site.factory, underlying),
    entry: found.entry,
  };
}

/** `type` as a node the code at `location` can contain, or undefined. */
export function declaredTypeNodeAt(
  site: ErasureSite,
  type: ts.Type,
  location: ts.Node
): ts.TypeNode | undefined {
  if (isSyntheticNode(location) || !location.parent) return undefined;
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return undefined;
  const throughExpression = (t: ts.Type): ts.TypeNode | undefined =>
    typeNodeThroughExpression(site.program, site.checker, t, location);
  const node = typeToPortableTypeNode(site.program, site.checker, site.sourceFile, type, location);
  if (node && isTypeNodeNameableAt(site.checker, node, location)) return node;
  // `Box(class Q {})`: the class expression's constructor has no name outside
  // it (`typeof Q`), but its shape can be written: `{ new (): Q; … }`.
  const ofClassExpression = classExpressionIn(site.checker, type);
  if (ofClassExpression === "hidden") return undefined;
  if (ofClassExpression === "public") {
    const spelled = typeToPortableTypeNode(
      site.program,
      site.checker,
      site.sourceFile,
      type,
      location,
      ts.NodeBuilderFlags.WriteClassExpressionAsTypeLiteral
    );
    if (spelled && isTypeNodeNameableAt(site.checker, spelled, location)) return spelled;
  }
  // `Box<Inner>`, where `Inner`'s module doesn't export it: written through
  // the value that has it, `Box<ReturnType<typeof make>>`.
  return throughNamedParts(site, type, location, throughExpression) ?? throughExpression(type);
}

/**
 * `type` as the checker writes it, with each name the site can't write
 * replaced by a type written through an expression at the site. Undefined
 * when one of them has none.
 */
function throughNamedParts(
  site: ErasureSite,
  type: ts.Type,
  location: ts.Node,
  throughExpression: (type: ts.Type) => ts.TypeNode | undefined
): ts.TypeNode | undefined {
  const { checker } = site;
  const written = checker.typeToTypeNode(type, location, PORTABLE_NODE_BUILDER_FLAGS);
  if (!written) return undefined;
  let ok = true;
  const visit = (n: ts.Node): ts.Node => {
    if (!ok) return n;
    const name = ts.isImportTypeNode(n)
      ? n.isTypeOf
        ? undefined
        : n.qualifier
      : ts.isTypeReferenceNode(n)
        ? n.typeName
        : undefined;
    if (name) {
      // The name alone: its type arguments are looked at on their own.
      const alone = ts.isImportTypeNode(n)
        ? ts.factory.createImportTypeNode(n.argument, n.attributes, n.qualifier)
        : ts.factory.createTypeReferenceNode(name);
      const portable = portableTypeNode(site.program, checker, site.sourceFile, alone);
      if (!portable || !isTypeNodeNameableAt(checker, portable, location)) {
        // The symbol the builder wrote (an internal property of its identifiers).
        const last = ts.isIdentifier(name) ? name : name.right;
        const symbol = (last as { symbol?: ts.Symbol }).symbol;
        const generic = (n as ts.TypeReferenceNode | ts.ImportTypeNode).typeArguments?.length;
        const replacement =
          symbol && !generic
            ? throughExpression(checker.getDeclaredTypeOfSymbol(canonicalSymbol(checker, symbol)))
            : undefined;
        if (!replacement) ok = false;
        return replacement ?? n;
      }
    }
    return ts.visitEachChild(n, visit, undefined);
  };
  const result = ts.visitNode(written, visit) as ts.TypeNode;
  if (!ok) return undefined;
  const portable = portableTypeNode(site.program, checker, site.sourceFile, result);
  return portable && isTypeNodeNameableAt(checker, portable, location) ? portable : undefined;
}

/**
 * Is `type`, or one of its type arguments, the constructor of a class
 * EXPRESSION, and does the class have only public members? A type literal
 * can't carry a `private`, `protected` or `#private` one, and leaving it out
 * would make the written type accept values the class doesn't. Where the
 * class was erased (`Box(class { private x })`) it couldn't be asserted
 * either, so the expanded code has the class itself there, and a read of it
 * needs no assertion.
 */
function classExpressionIn(
  checker: ts.TypeChecker,
  type: ts.Type
): "public" | "hidden" | undefined {
  const args = [
    ...(type.aliasTypeArguments ?? []),
    ...((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference
      ? checker.getTypeArguments(type as ts.TypeReference)
      : []),
  ];
  const hidden = ts.ModifierFlags.Private | ts.ModifierFlags.Protected;
  const isPublic = (d: ts.Declaration): boolean => {
    const { name } = d as ts.NamedDeclaration;
    return !(ts.getCombinedModifierFlags(d) & hidden) && !(name && ts.isPrivateIdentifier(name));
  };
  let found: "public" | undefined;
  for (const t of [type, ...args]) {
    const declaration = t.symbol?.valueDeclaration;
    // Its constructor, not an instance of it.
    if (!declaration || !ts.isClassExpression(declaration)) continue;
    if (t.getConstructSignatures().length === 0) continue;
    // The statics, the constructor, and each instance member (inherited too).
    const properties = [
      ...checker.getPropertiesOfType(t),
      ...t.getConstructSignatures().flatMap((s) => checker.getPropertiesOfType(s.getReturnType())),
    ];
    if (
      !declaration.members.every(isPublic) ||
      !properties.every((p) => (p.declarations ?? []).every(isPublic))
    ) {
      return "hidden";
    }
    found = "public";
  }
  return found;
}

/** An assertion made here: the value it wraps and the types it names. */
interface ErasureAssertion {
  readonly value: ts.Expression;
  readonly declared: ts.TypeNode;
  readonly underlying?: ts.TypeNode;
  /** `(value as T)`: one step, for a narrowed type of the value's own type. */
  readonly narrowing?: true;
}

/**
 * Each assertion made here. Keyed by the generated node (live, same-pass
 * state: only the pass that made the assertion reads it), shared by the
 * package's CJS and ESM builds.
 */
const erasureAssertions = sharedAcrossBuilds(
  "erasureAssertions@2",
  () => new WeakMap<ts.Expression, ErasureAssertion>()
);

/**
 * `e` without its parentheses and erasure assertions: the value an analysis
 * of the generated code decides on (a literal, a name that can be read
 * twice), which the assertions don't change. A user's own `as` stays.
 */
export function skipErasureAssertions(e: ts.Expression): ts.Expression {
  for (;;) {
    const value =
      erasureAssertions.get(e)?.value ??
      (ts.isParenthesizedExpression(e) ? e.expression : undefined);
    if (!value) return e;
    e = value;
  }
}

/** The value inside an assertion made here, or `e` itself. */
export function erasedValueOf(e: ts.Expression): ts.Expression {
  return erasureAssertions.get(e)?.value ?? e;
}

/** The type an assertion made here gives its value. */
export function assertedType(e: ts.Expression): ts.TypeNode | undefined {
  return erasureAssertions.get(e)?.declared;
}

/** The underlying type an assertion made here checks its value against (`satisfies U`). */
export function checkedAgainst(e: ts.Expression): ts.TypeNode | undefined {
  return erasureAssertions.get(e)?.underlying;
}

/** Was `e` made by {@link assertErased}, {@link assertAs} or {@link assertNarrowed}? */
export function isErasureAssertion(e: ts.Expression): boolean {
  return erasureAssertions.has(e);
}

/**
 * Does reading `e` go through an erasure: `(b as unknown as T)`, and any
 * property, element or call on it? TypeScript doesn't narrow such a
 * reference.
 */
export function readsThroughErasure(e: ts.Expression): boolean {
  for (;;) {
    if (erasureAssertions.has(e)) return true;
    if (
      ts.isPropertyAccessExpression(e) ||
      ts.isElementAccessExpression(e) ||
      ts.isNonNullExpression(e) ||
      ts.isParenthesizedExpression(e) ||
      ts.isAsExpression(e) ||
      ts.isSatisfiesExpression(e)
    ) {
      e = e.expression;
      continue;
    }
    return false;
  }
}

/**
 * `type` with no positions. The checker's node builder reuses the nodes of the
 * declaration a type comes from, positions included, and the printer maps
 * those: an error on the assertion would be reported at that declaration.
 */
function unplaced(type: ts.TypeNode): ts.TypeNode {
  return cloneTypeNode(type);
}

/**
 * The type queries (`typeof s`) that mean something else in a declaration
 * file. There `s` has its declared type, and here the one a test around the
 * query narrows it to. By node: only the pass that writes a type reads it.
 */
const narrowableQueries = sharedAcrossBuilds(
  "narrowableQueries@1",
  () => new WeakSet<ts.TypeQueryNode>()
);

/** Mark `query` as one of a name that the user's program declares, not a macro. */
export function markNarrowableQuery(query: ts.TypeQueryNode): ts.TypeQueryNode {
  narrowableQueries.add(query);
  return query;
}

/** Does `type` hold a query marked by {@link markNarrowableQuery}? */
export function hasNarrowableQuery(type: ts.Node): boolean {
  if (ts.isTypeQueryNode(type) && narrowableQueries.has(type)) return true;
  return ts.forEachChild(type, hasNarrowableQuery) === true;
}

/** {@link cloneNodeDeep} that keeps the marks of {@link markNarrowableQuery}. */
export function cloneTypeNode(type: ts.TypeNode): ts.TypeNode {
  const clone = cloneNodeDeep(type);
  if (!hasNarrowableQuery(type)) return clone;
  const queriesIn = (n: ts.Node, found: ts.TypeQueryNode[] = []): ts.TypeQueryNode[] => {
    if (ts.isTypeQueryNode(n)) found.push(n);
    ts.forEachChild(n, (c) => void queriesIn(c, found));
    return found;
  };
  const copies = queriesIn(clone);
  queriesIn(type).forEach((query, i) => {
    if (narrowableQueries.has(query)) narrowableQueries.add(copies[i]);
  });
  return clone;
}

/**
 * `((erased satisfies U) as unknown as T)`, or `(erased as unknown as T)`
 * without `U`. The JavaScript is `erased`, in the parentheses `operandOf`
 * gives it, if any.
 *
 * TypeScript copies the type of an assertion that is all a function returns,
 * or a variable's whole initializer, into the declaration file as it is
 * written. Where it holds a `typeof s` that means something else there, the
 * assertion is `((erased as unknown as T) satisfies unknown)`, which it
 * doesn't copy: it writes out the type.
 */
export function assertErased(
  factory: ts.NodeFactory,
  erased: ts.Expression,
  declared: ts.TypeNode,
  underlying?: ts.TypeNode
): ts.Expression {
  declared = unplaced(declared);
  underlying = underlying && unplaced(underlying);
  const operand = operandOf(factory, erased);
  const checked = underlying
    ? factory.createParenthesizedExpression(factory.createSatisfiesExpression(operand, underlying))
    : operand;
  const unknown = (): ts.TypeNode => factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword);
  const assertion = factory.createParenthesizedExpression(
    factory.createAsExpression(factory.createAsExpression(checked, unknown()), declared)
  );
  const out = hasNarrowableQuery(declared)
    ? factory.createParenthesizedExpression(factory.createSatisfiesExpression(assertion, unknown()))
    : assertion;
  erasureAssertions.set(out, { value: erased, declared, underlying });
  return out;
}

/** `(value as unknown as T)` (an opaque value read as its underlying type). */
export function assertAs(
  factory: ts.NodeFactory,
  value: ts.Expression,
  type: ts.TypeNode
): ts.Expression {
  return assertErased(factory, value, type);
}

/**
 * `(value as T)`, for a reference through an erasure that the source
 * narrowed to `T`. One step, not through `unknown`: `T` must still be
 * comparable to the reference's own type.
 */
export function assertNarrowed(
  factory: ts.NodeFactory,
  value: ts.Expression,
  type: ts.TypeNode
): ts.Expression {
  type = unplaced(type);
  const out = factory.createParenthesizedExpression(
    factory.createAsExpression(operandOf(factory, value), type)
  );
  erasureAssertions.set(out, { value, declared: type, narrowing: true });
  return out;
}

/** The assertion `e` is, made again around `value`. */
function reassert(
  factory: ts.NodeFactory,
  assertion: ErasureAssertion,
  value: ts.Expression
): ts.Expression {
  return assertion.narrowing
    ? assertNarrowed(factory, value, assertion.declared)
    : assertErased(factory, value, assertion.declared, assertion.underlying);
}

/**
 * The source's own parentheses `node`, whose content became `inner`. Around
 * an assertion they go inside it, `((b) as unknown as T)`: TypeScript's emit
 * drops every parenthesis that directly wraps an assertion, and these may
 * hold a comment with a line break (`return (/* why … *\/ b.value)`), which
 * would end the `return`.
 */
export function parenthesizedErasure(
  factory: ts.NodeFactory,
  node: ts.ParenthesizedExpression,
  inner: ts.Expression
): ts.Expression | undefined {
  const assertion = erasureAssertions.get(inner);
  if (!assertion) return undefined;
  return reassert(factory, assertion, factory.updateParenthesizedExpression(node, assertion.value));
}

/**
 * `left` as the left operand of `**`. An erasure can put a unary operator
 * there (`Box(await p).value ** 2`), which the grammar doesn't allow without
 * parentheses, and TypeScript's emit drops the assertion's own. So the
 * operand inside the assertions gets its own pair. Anything the source wrote
 * itself, with no erasure around it, is returned as it is.
 */
export function exponentBase(factory: ts.NodeFactory, left: ts.Expression): ts.Expression {
  const unary = (e: ts.Expression): boolean =>
    ts.isPrefixUnaryExpression(e) ||
    ts.isAwaitExpression(e) ||
    ts.isTypeOfExpression(e) ||
    ts.isVoidExpression(e) ||
    ts.isDeleteExpression(e);
  return parenthesizeValue(factory, left, (e, erased) => erased && unary(e)) ?? left;
}

/**
 * `e` with the value inside its assertions parenthesized, when `needs` it.
 * Parentheses that directly wrap an assertion don't reach the JavaScript;
 * those around the value itself do. `erased`: the value is inside an
 * assertion made here.
 */
function parenthesizeValue(
  factory: ts.NodeFactory,
  e: ts.Expression,
  needs: (value: ts.Expression, erased: boolean) => boolean,
  erased = false
): ts.Expression | undefined {
  const assertion = erasureAssertions.get(e);
  if (assertion) {
    const value = parenthesizeValue(factory, assertion.value, needs, true);
    return value && reassert(factory, assertion, value);
  }
  if (ts.isParenthesizedExpression(e)) {
    if (!wrapsAssertion(e)) {
      return needs(e, erased) ? factory.createParenthesizedExpression(e) : undefined;
    }
    const inner = parenthesizeValue(factory, e.expression, needs, erased);
    return inner && withoutLeadingComment(factory.updateParenthesizedExpression(e, inner));
  }
  if (isAssertionNode(e)) {
    const inner = parenthesizeValue(factory, e.expression, needs, erased);
    if (!inner) return undefined;
    return withoutLeadingComment(
      ts.isAsExpression(e)
        ? factory.updateAsExpression(e, inner, e.type)
        : ts.isSatisfiesExpression(e)
          ? factory.updateSatisfiesExpression(e, inner, e.type)
          : ts.isNonNullExpression(e)
            ? factory.updateNonNullExpression(e, inner)
            : factory.updateTypeAssertion(e, e.type, inner)
    );
  }
  return needs(e, erased) ? factory.createParenthesizedExpression(e) : undefined;
}

/** `(x as T)`, `((x!))`: parentheses that TypeScript's emit drops with the assertion. */
function wrapsAssertion(e: ts.ParenthesizedExpression): boolean {
  let content = e.expression;
  while (ts.isParenthesizedExpression(content) && !erasureAssertions.has(content)) {
    content = content.expression;
  }
  return isAssertionNode(content) || erasureAssertions.has(content);
}

/**
 * `e` starting at its first token. The comment before `x as T` is before `x`
 * too, and is printed once, with the outer of the two: outside the
 * parentheses `x` was given. TypeScript's emit takes it from the range of the
 * `as` it removes, so a comment range isn't enough.
 */
function withoutLeadingComment<T extends ts.Expression>(e: T): T {
  const parsed = ts.getParseTreeNode(e);
  const source = parsed?.getSourceFile();
  if (!parsed || !source || parsed.pos !== e.pos) return e;
  return ts.setTextRange(e, { pos: parsed.getStart(source), end: e.end });
}

function isAssertionNode(
  e: ts.Expression
): e is ts.AsExpression | ts.SatisfiesExpression | ts.NonNullExpression | ts.TypeAssertion {
  return (
    ts.isAsExpression(e) ||
    ts.isSatisfiesExpression(e) ||
    ts.isNonNullExpression(e) ||
    ts.isTypeAssertionExpression(e)
  );
}

// ---------------------------------------------------------------------------
// The operand
// ---------------------------------------------------------------------------

/**
 * `e` as the operand of `satisfies`/`as`, parenthesized when the printed text
 * would otherwise parse as something else. `ts.factory` doesn't add these
 * parentheses (it does for `+`), and the text is parsed again by the bundler
 * plugin, the expanded check and `.d.ts` emit.
 */
function operandOf(factory: ts.NodeFactory, e: ts.Expression): ts.Expression {
  if (bindsLooserThanAs(e) || endsWithComment(e) || usesIn(e) || isModifierName(e)) {
    return factory.createParenthesizedExpression(e);
  }
  // The user's own assertion in `Box(match(n)… as Level)`, once `match` is a
  // `? :`, is of its last branch only. So the value inside it is looked at.
  const leads = startsWithLineBreak(e);
  const needs = (v: ts.Expression): boolean =>
    leads || isSigned(v) || bindsLooserThanAs(v) || usesIn(v);
  return parenthesizeValue(factory, e, needs) ?? e;
}

/**
 * Is there a comment before `e`, and a line break between them or in it:
 * `return Some(/* why … *\/ row.id)`? With the call and the assertion's own
 * parentheses gone, the line break would end the `return`, `throw` or `yield`.
 */
function startsWithLineBreak(e: ts.Expression): boolean {
  let n: ts.Expression | undefined = e;
  while (n) {
    const parsed = ts.getParseTreeNode(n);
    if (parsed && !isSyntheticNode(parsed)) {
      const source = parsed.getSourceFile();
      if (source) {
        const start = parsed.getStart(source);
        const before = source.text.slice(parsed.pos, start);
        const comment = start - before.trimStart().length;
        const lineOf = (at: number): number => source.getLineAndCharacterOfPosition(at).line;
        if (lineOf(comment) < lineOf(start)) return true;
      }
    }
    // The first part, where nothing opens `n` before it.
    if (ts.isParenthesizedExpression(n)) n = wrapsAssertion(n) ? n.expression : undefined;
    else if (ts.isBinaryExpression(n)) n = n.left;
    else if (ts.isConditionalExpression(n)) n = n.condition;
    else if (ts.isPostfixUnaryExpression(n)) n = n.operand;
    else if (ts.isTaggedTemplateExpression(n)) n = n.tag;
    else if (
      ts.isPropertyAccessExpression(n) ||
      ts.isElementAccessExpression(n) ||
      ts.isCallExpression(n) ||
      ts.isAsExpression(n) ||
      ts.isSatisfiesExpression(n) ||
      ts.isNonNullExpression(n) ||
      // Not its first part, but its type isn't printed.
      ts.isTypeAssertionExpression(n)
    ) {
      n = n.expression;
    } else n = undefined;
  }
  return false;
}

/**
 * A variable called `out`, `declare` or another modifier's name: TypeScript
 * parses `(out satisfies T)` as the parameters of an arrow function.
 */
function isModifierName(e: ts.Expression): boolean {
  const kind = ts.isIdentifier(e) ? ts.identifierToKeywordKind(e) : undefined;
  return kind !== undefined && ts.isModifier(ts.factory.createToken(kind));
}

/** `x => y`, `a ? b : c`, `a || b`: `as` would apply to the last part only. */
function bindsLooserThanAs(e: ts.Expression): boolean {
  if (ts.isBinaryExpression(e)) {
    switch (e.operatorToken.kind) {
      case ts.SyntaxKind.AsteriskAsteriskToken:
      case ts.SyntaxKind.AsteriskToken:
      case ts.SyntaxKind.SlashToken:
      case ts.SyntaxKind.PercentToken:
      case ts.SyntaxKind.PlusToken:
      case ts.SyntaxKind.MinusToken:
      case ts.SyntaxKind.LessThanLessThanToken:
      case ts.SyntaxKind.GreaterThanGreaterThanToken:
      case ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken:
      // Same precedence as `as`, and left-associative.
      case ts.SyntaxKind.LessThanToken:
      case ts.SyntaxKind.GreaterThanToken:
      case ts.SyntaxKind.LessThanEqualsToken:
      case ts.SyntaxKind.GreaterThanEqualsToken:
      case ts.SyntaxKind.InstanceOfKeyword:
      case ts.SyntaxKind.InKeyword:
        return false;
      default:
        return true;
    }
  }
  return (
    ts.isArrowFunction(e) ||
    ts.isConditionalExpression(e) ||
    ts.isYieldExpression(e) ||
    ts.isSpreadElement(e) ||
    ts.isCommaListExpression(e)
  );
}

/**
 * `"k" in o`: in `for (let i = Box("k" in o).value ? …; …)` the grammar
 * doesn't allow it without parentheses, and the assertion's own are dropped.
 */
function usesIn(e: ts.Expression): boolean {
  return (
    ts.isBinaryExpression(e) &&
    (e.operatorToken.kind === ts.SyntaxKind.InKeyword || usesIn(e.left) || usesIn(e.right))
  );
}

/**
 * `-1`, `+x`, `--x`, `-a * b`. TypeScript's emit drops the assertion's
 * parentheses without a space, so `-((-1) as T)` needs its own or becomes
 * `--1`.
 */
function isSigned(e: ts.Expression): boolean {
  if (ts.isBinaryExpression(e)) return isSigned(e.left);
  return (
    ts.isPrefixUnaryExpression(e) &&
    e.operator !== ts.SyntaxKind.ExclamationToken &&
    e.operator !== ts.SyntaxKind.TildeToken
  );
}

/**
 * Does the source have a comment right after `e`? It is printed with `e`, and
 * `satisfies`/`as` can't follow the line break a `//` comment ends with.
 */
function endsWithComment(e: ts.Expression): boolean {
  let n: ts.Node | undefined = e;
  while (n) {
    const parsed = ts.getParseTreeNode(n);
    if (parsed && !isSyntheticNode(parsed)) {
      const text = parsed.getSourceFile()?.text;
      if (text !== undefined && ts.getTrailingCommentRanges(text, parsed.end)?.length) return true;
    }
    // The last part, where nothing closes `n` after it.
    n = ts.isBinaryExpression(n)
      ? n.right
      : ts.isPropertyAccessExpression(n)
        ? n.name
        : ts.isPrefixUnaryExpression(n)
          ? n.operand
          : ts.isAwaitExpression(n) || ts.isTypeOfExpression(n) || ts.isVoidExpression(n)
            ? n.expression
            : undefined;
  }
  return false;
}

// ---------------------------------------------------------------------------
// The underlying type
// ---------------------------------------------------------------------------

/**
 * Per rewrite entry: its underlying type as a type node with no positions,
 * or null when the text isn't a single type. Entries are made per program
 * from their declaration (core's type-rewrite index), so this is a cache
 * keyed by declaration identity.
 */
const parsedUnderlying = new WeakMap<TypeRewriteEntry, ts.TypeNode | null>();

/**
 * The entry's underlying type as a type node. The `@opaque` tag (and an
 * `@adt`'s variant list) carries it only as text: there is no AST of it
 * anywhere to start from, so it is parsed once, as a type, here (CLAUDE.md,
 * exception list).
 */
export function underlyingTypeOf(entry: TypeRewriteEntry): ts.TypeNode | undefined {
  let node = parsedUnderlying.get(entry);
  if (node === undefined) {
    node = parseTypeText(entry.underlyingTypeText) ?? null;
    parsedUnderlying.set(entry, node);
  }
  return node ?? undefined;
}

function parseTypeText(text: string): ts.TypeNode | undefined {
  const source = ts.createSourceFile(
    "underlying.ts",
    `type __U = ${text};`,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TS
  );
  const diagnostics = (source as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics;
  if (diagnostics && diagnostics.length > 0) return undefined;
  const [statement] = source.statements;
  if (source.statements.length !== 1 || !statement || !ts.isTypeAliasDeclaration(statement)) {
    return undefined;
  }
  return statement.type;
}

/**
 * The entry's underlying type with the declaration's type parameters
 * replaced by `declared`'s type arguments, written as `location` can: every
 * other name in it resolves at `location` to what it resolves to in the
 * declaration (compared by symbol), or is written as an import type, or there
 * is no node.
 */
function underlyingTypeNode(
  site: ErasureSite,
  entry: TypeRewriteEntry,
  typeSymbol: ts.Symbol,
  declared: ts.TypeNode,
  location: ts.Node
): ts.TypeNode | undefined {
  const parsed = underlyingTypeOf(entry);
  if (!parsed) return undefined;
  const declaration = (typeSymbol.declarations ?? []).find(
    (d): d is ts.InterfaceDeclaration | ts.TypeAliasDeclaration =>
      ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d)
  );
  if (!declaration) return undefined;
  const parameters = declaration.typeParameters ?? [];
  const args =
    ts.isTypeReferenceNode(declared) || ts.isImportTypeNode(declared)
      ? (declared.typeArguments ?? [])
      : [];
  if (args.length !== parameters.length) return undefined;
  const substitutions = new Map<string, ts.TypeNode>();
  parameters.forEach((p, i) => substitutions.set(p.name.text, args[i]));

  const checker = site.checker;
  const canonical = (symbol: ts.Symbol): ts.Symbol => canonicalSymbol(checker, symbol);
  let ok = true;
  /** `import("./conf.js").Cfg`, for a name of the declaration's module the site doesn't have. */
  const writtenElsewhere = (symbol: ts.Symbol, n: ts.TypeReferenceNode): ts.Node | undefined => {
    const node = declaredTypeNodeAt(site, checker.getDeclaredTypeOfSymbol(symbol), location);
    const typeArguments = n.typeArguments?.map((a) => ts.visitNode(a, visit) as ts.TypeNode);
    if (!node || !typeArguments) return node;
    const { factory } = site;
    if (ts.isTypeReferenceNode(node)) {
      return factory.createTypeReferenceNode(node.typeName, typeArguments);
    }
    return ts.isImportTypeNode(node)
      ? factory.createImportTypeNode(
          node.argument,
          node.attributes,
          node.qualifier,
          typeArguments,
          node.isTypeOf
        )
      : undefined;
  };
  const visit = (n: ts.Node): ts.Node => {
    if (!ok) return n;
    // `<A>(a: A) => A` rebinds `A`: not the declaration's parameter.
    if (ts.isTypeParameterDeclaration(n) && substitutions.has(n.name.text)) {
      ok = false;
      return n;
    }
    if (ts.isTypeReferenceNode(n) && ts.isIdentifier(n.typeName)) {
      // The declaration's own type parameter: the argument `declared` has.
      const replacement = !n.typeArguments ? substitutions.get(n.typeName.text) : undefined;
      if (replacement) return cloneNodeDeep(replacement);
    }
    if (ts.isTypeReferenceNode(n) || ts.isTypeQueryNode(n)) {
      const name = ts.isTypeReferenceNode(n) ? n.typeName : n.exprName;
      const first = leftmost(name);
      const meaning = ts.isTypeQueryNode(n)
        ? ts.SymbolFlags.Value
        : ts.isIdentifier(name)
          ? ts.SymbolFlags.Type
          : ts.SymbolFlags.Namespace;
      const inDeclaration = checker.resolveName(first.text, declaration, meaning, false);
      const atSite = checker.resolveName(first.text, location, meaning, false);
      if (!inDeclaration || !atSite || canonical(inDeclaration) !== canonical(atSite)) {
        const written =
          inDeclaration && ts.isTypeReferenceNode(n) && ts.isIdentifier(n.typeName)
            ? writtenElsewhere(canonical(inDeclaration), n)
            : undefined;
        if (!written) ok = false;
        return written ?? n;
      }
    }
    if (ts.isImportTypeNode(n)) {
      ok = false;
      return n;
    }
    return ts.visitEachChild(n, visit, undefined);
  };
  // A copy with no positions: the parsed node belongs to no program.
  const result = ts.visitNode(cloneNodeDeep(parsed), visit) as ts.TypeNode;
  return ok ? result : undefined;
}

function leftmost(name: ts.EntityName): ts.Identifier {
  return ts.isIdentifier(name) ? name : leftmost(name.left);
}

/** `U` without its `null`/`undefined` union members (`A | null` → `A`). */
function withoutNullish(factory: ts.NodeFactory, node: ts.TypeNode): ts.TypeNode | undefined {
  const inner = ts.isParenthesizedTypeNode(node) ? node.type : node;
  if (!ts.isUnionTypeNode(inner)) return isNullishTypeNode(inner) ? undefined : node;
  const rest = inner.types.filter((t) => !isNullishTypeNode(t));
  if (rest.length === 0) return undefined;
  if (rest.length === 1) return rest[0];
  return factory.createUnionTypeNode(rest);
}

function isNullishTypeNode(n: ts.TypeNode): boolean {
  if (n.kind === ts.SyntaxKind.UndefinedKeyword || n.kind === ts.SyntaxKind.NullKeyword)
    return true;
  return ts.isLiteralTypeNode(n) && n.literal.kind === ts.SyntaxKind.NullKeyword;
}
