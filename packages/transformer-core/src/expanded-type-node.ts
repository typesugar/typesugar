/**
 * The type of an expression as it is after expansion, where the checker of
 * the source doesn't know it (PEP-060 item 3 W2).
 *
 * An erasure asserts the type the source's checker gives the erased
 * expression. That checker sees the code before the macros ran, so it has no
 * type for a name a macro binds (`n` in `.case({ n }).then(Some(n))`, `a` in
 * `let: { a << … } yield: Some(a)`) or for an extension method's call, and the
 * wrong one for an operator a typeclass gives (`a * b` on a `Rational` is a
 * `number` to it). Asserting that would hide errors behind `any`, or report
 * false ones. The type is written from the expanded expression instead, for
 * the expanded program's checker to work out: `Option<typeof n>`,
 * `Option<ReturnType<typeof numericRational.mul>>`.
 */

import * as ts from "typescript";
import {
  type MacroContextImpl,
  assertedType,
  cloneNodeDeep,
  declaredTypeNodeAt,
  isSyntheticNode,
  isStandardType,
  typeNodeOfExpression,
} from "@typesugar/core";
import { isPrimitiveByFlags } from "@typesugar/macros";
import { generatedScopesOf } from "./generated-scope.js";
import {
  shapesLiterals,
  wantedElement,
  wantedProperty,
  wantedTuples,
  wantsLiteral,
  type Wanted,
} from "./literal-context.js";
import {
  erasureSite,
  hasOperatorTypeclass,
  hasRewrittenOperator,
  isProgramNode,
  isValueReferencePosition,
  rewrittenOperatorType,
} from "./rewriting.js";

/**
 * The answers of {@link isTypedAsWritten}, per program and the generated code
 * around the node (its frame, or the program itself outside any). Keyed by
 * more than the node because a watch rebuild reuses unchanged files' nodes,
 * and because what a name is depends on where its macro put it.
 */
const typedAsWritten = new WeakMap<object, WeakMap<ts.Node, boolean>>();

/**
 * Does the source's checker give `e` the type it has after expansion? Not when
 * a macro binds a name in it, a member isn't there, or a typeclass replaces an
 * operator. A variable is as good as its initializer.
 */
export function isTypedAsWritten(ctx: MacroContextImpl, e: ts.Node): boolean {
  if (!isProgramNode(e)) return false;
  const key = generatedScopesOf(ctx).current ?? ctx.program;
  let cache = typedAsWritten.get(key);
  if (!cache) typedAsWritten.set(key, (cache = new WeakMap()));
  const cached = cache.get(e);
  if (cached !== undefined) return cached;
  // A variable read in its own initializer.
  cache.set(e, true);
  const result = checkTyped(ctx, e);
  cache.set(e, result);
  return result;
}

function checkTyped(ctx: MacroContextImpl, n: ts.Node): boolean {
  const checker = ctx.typeChecker;
  if (ts.isTypeNode(n)) return true;
  if (ts.isShorthandPropertyAssignment(n)) {
    const symbol = checker.getShorthandAssignmentValueSymbol(n);
    if (generatedScopesOf(ctx).binds(n.name, symbol)) return false;
    return symbol !== undefined && isDeclaredAsTyped(ctx, symbol);
  }
  const isAny = (e: ts.Expression): boolean =>
    (checker.getTypeAtLocation(e).flags & ts.TypeFlags.Any) !== 0;
  if (ts.isIdentifier(n)) {
    if (!isValueReferencePosition(n)) return true;
    const symbol = checker.getSymbolAtLocation(n);
    if (generatedScopesOf(ctx).binds(n, symbol)) return false;
    if (!symbol) return !isAny(n);
    return isDeclaredAsTyped(ctx, symbol);
  }
  if (ts.isPropertyAccessExpression(n)) {
    if (!isTypedAsWritten(ctx, n.expression)) return false;
    const symbol = checker.getSymbolAtLocation(n);
    if (symbol) return isDeclaredAsTyped(ctx, symbol);
    // `any` from an index signature is the property's own type.
    return !isAny(n) || isAny(n.expression) || isIndexed(checker, n.expression);
  }
  if (ts.isCallExpression(n)) {
    if (!isReturnTyped(ctx, checker.getResolvedSignature(n)?.declaration)) return false;
  }
  // Not the operands' types, which these don't have.
  if (ts.isConditionalExpression(n)) {
    return isTypedAsWritten(ctx, n.whenTrue) && isTypedAsWritten(ctx, n.whenFalse);
  }
  if (isAlwaysPrimitive(n)) return true;
  if (ts.isBinaryExpression(n)) {
    // Down the left side in a loop: a long sum is as deep as it has terms.
    let left: ts.Expression = n;
    for (; ts.isBinaryExpression(left); left = left.left) {
      if (rewrittenOperatorType(ctx, left) || !isTypedAsWritten(ctx, left.right)) return false;
    }
    return isTypedAsWritten(ctx, left);
  }
  if (ts.isPrefixUnaryExpression(n) && isRewrittenUnary(ctx, n)) return false;
  return !ts.forEachChild(n, (c) => !isTypedAsWritten(ctx, c));
}

/**
 * What a name without a type annotation takes its type from: a variable's or
 * field's initializer, a `for … of`'s list, or for a callback's parameter what
 * the callback is passed to.
 */
function isDeclaredAsTyped(ctx: MacroContextImpl, symbol: ts.Symbol): boolean {
  let d: ts.Node | undefined = symbol.valueDeclaration;
  while (d && ts.isBindingElement(d)) d = d.parent.parent;
  if (!d || d.getSourceFile().isDeclarationFile) return true;
  let from: ts.Node | undefined;
  if (ts.isVariableDeclaration(d) || ts.isPropertyDeclaration(d)) {
    if (d.type) return true;
    const loop = d.parent.parent;
    from = d.initializer ?? (ts.isForOfStatement(loop) ? loop.expression : undefined);
  } else if (ts.isParameter(d) && !d.type) {
    let fn: ts.Node = d.parent;
    while (ts.isParenthesizedExpression(fn.parent)) fn = fn.parent;
    from = ts.isCallExpression(fn.parent) ? fn.parent.expression : undefined;
  }
  if (ts.isGetAccessorDeclaration(d)) return isReturnTyped(ctx, d);
  if (!from || ts.isFunctionLike(from)) return true;
  const source = from;
  return generatedScopesOf(ctx).at(source, () => isTypedAsWritten(ctx, source));
}

/** A function with no return type has the type of what it returns. */
function isReturnTyped(ctx: MacroContextImpl, fn: ts.Signature["declaration"]): boolean {
  if (!fn || ts.isJSDocSignature(fn) || fn.type || fn.getSourceFile().isDeclarationFile)
    return true;
  const body = (fn as ts.FunctionLikeDeclaration).body;
  if (!body) return true;
  return generatedScopesOf(ctx).at(body, () => returnsTyped(ctx, body));
}

function returnsTyped(ctx: MacroContextImpl, body: ts.ConciseBody): boolean {
  if (!ts.isBlock(body)) return isTypedAsWritten(ctx, body);
  const visit = (n: ts.Node): boolean =>
    ts.isFunctionLike(n) || ts.isClassLike(n)
      ? false
      : ts.isReturnStatement(n)
        ? !!n.expression && !isTypedAsWritten(ctx, n.expression)
        : ts.forEachChild(n, visit) === true;
  return !visit(body);
}

/** `a < b`, `!x`, `` `${x}` ``, `typeof x`: a boolean or a string, whatever is in it. */
function isAlwaysPrimitive(n: ts.Node): boolean {
  if (ts.isBinaryExpression(n)) {
    const op = n.operatorToken.kind;
    return (
      (op >= ts.SyntaxKind.LessThanToken && op <= ts.SyntaxKind.ExclamationEqualsEqualsToken) ||
      op === ts.SyntaxKind.InstanceOfKeyword ||
      op === ts.SyntaxKind.InKeyword
    );
  }
  return (
    (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) ||
    ts.isTemplateExpression(n) ||
    ts.isTypeOfExpression(n)
  );
}

function isIndexed(checker: ts.TypeChecker, e: ts.Expression): boolean {
  const type = checker.getNonNullableType(checker.getTypeAtLocation(e));
  return checker.getIndexInfosOfType(type).length > 0;
}

/** `-r`, where a typeclass active in the file may have an operator for `r`'s type. */
function isRewrittenUnary(ctx: MacroContextImpl, n: ts.PrefixUnaryExpression): boolean {
  if (n.operator === ts.SyntaxKind.ExclamationToken || !hasOperatorTypeclass(ctx)) return false;
  const checker = ctx.typeChecker;
  const type = checker.getTypeAtLocation(n.operand);
  return !isPrimitiveByFlags(checker.getBaseConstraintOfType(type) ?? type);
}

function isArithmetic(op: ts.SyntaxKind): boolean {
  return (
    (op >= ts.SyntaxKind.PlusToken && op <= ts.SyntaxKind.PercentToken) ||
    (op >= ts.SyntaxKind.LessThanLessThanToken && op <= ts.SyntaxKind.CaretToken)
  );
}

/** Reads the type of a part: the part expanded, and as the source has it. */
type Recur = (
  x: ts.Expression,
  source: ts.Expression | undefined,
  wanted?: Wanted
) => ts.TypeNode | undefined;
/** `NonNullable<…>`; undefined where the user declared another type of that name. */
type Utility = (name: string, ...args: ts.TypeNode[]) => ts.TypeNode | undefined;

/**
 * The type of the expanded expression `e`, at `location` in the source.
 * `source` is the expression `e` was expanded from, where it is known.
 * Undefined for what can't be written from its parts: a function, a generic
 * or overloaded call, a spread of a union.
 *
 * `wanted` decides whether `"loaded"` has the type `"loaded"` or `string`, and
 * `[a, b]` is a tuple (see literal-context.ts).
 */
export function typeNodeOfExpanded(
  ctx: MacroContextImpl,
  e: ts.Expression,
  source: ts.Expression | undefined,
  location: ts.Node,
  wanted: Wanted
): ts.TypeNode | undefined {
  const f = ctx.factory;
  const checker = ctx.typeChecker;
  const recur: Recur = (x, from, as = wanted) => typeNodeOfExpanded(ctx, x, from, location, as);
  while (source && ts.isParenthesizedExpression(source)) source = source.expression;
  /** The source's part that `part` picks, when the source is the same kind of expression. */
  const from = <T extends ts.Expression>(
    is: (n: ts.Node) => n is T,
    part: (n: T) => ts.Expression | undefined
  ): ts.Expression | undefined => (source && is(source) ? part(source) : undefined);
  const keyword = (kind: ts.KeywordTypeSyntaxKind): ts.TypeNode => f.createKeywordTypeNode(kind);
  const utility: Utility = (name, ...args) =>
    isStandardType(ctx.program, ctx.typeChecker, name, location)
      ? f.createTypeReferenceNode(name, args)
      : undefined;
  const union = (parts: ReadonlyArray<ts.TypeNode | undefined>): ts.TypeNode | undefined =>
    parts.every((p) => p !== undefined)
      ? parts.length === 1
        ? parts[0]
        : f.createUnionTypeNode(parts as ts.TypeNode[])
      : undefined;

  const declared = assertedType(e);
  if (declared) return cloneNodeDeep(declared);
  if (ts.isParenthesizedExpression(e) || ts.isSatisfiesExpression(e)) {
    return recur(e.expression, source);
  }
  if (ts.isAsExpression(e))
    return ts.isConstTypeReference(e.type) ? undefined : cloneNodeDeep(e.type);
  for (const written of [source, e]) {
    if (!written || !isProgramNode(written)) continue;
    if (isComposite(written) && shapesLiterals(ctx, wanted)) continue;
    if (isTypedAsWritten(ctx, written)) return writtenType(ctx, written, written, wanted);
  }
  if (source && ts.isBinaryExpression(source) && isProgramNode(source)) {
    const type = rewrittenOperatorType(ctx, source);
    if (type) return declaredTypeNodeAt(erasureSite(ctx), type, source);
  }
  if (source && isProgramNode(source) && isReadThroughName(source)) {
    // `g()`, `this.r`: through the function or class, whose own type the
    // expanded program works out.
    const read = typeNodeOfExpression(ctx.program, checker, source);
    if (read) return read;
    // A private field can't be read from its class's type in a declaration file.
    const field = checker.getSymbolAtLocation(source)?.valueDeclaration;
    if (field && ts.isPropertyDeclaration(field) && !field.type && field.initializer) {
      const type = rewrittenOperatorType(ctx, field.initializer);
      if (type) return declaredTypeNodeAt(erasureSite(ctx), type, source);
    }
  }
  if (ts.isNonNullExpression(e)) {
    const inner = recur(
      e.expression,
      from(ts.isNonNullExpression, (n) => n.expression)
    );
    return inner && utility("NonNullable", inner);
  }
  if (ts.isAwaitExpression(e)) {
    const inner = recur(
      e.expression,
      from(ts.isAwaitExpression, (n) => n.expression)
    );
    return inner && utility("Awaited", inner);
  }
  if (hasMissingMember(ctx, e)) return keyword(ts.SyntaxKind.AnyKeyword);
  // `typeof row.email`, not `(typeof row)["email"]`: what a check around it
  // narrowed is in the first only.
  const name = entityNameOf(f, e);
  if (name) {
    return ts.isIdentifier(name) && name.text === "undefined"
      ? keyword(ts.SyntaxKind.UndefinedKeyword)
      : f.createTypeQueryNode(name);
  }
  if (ts.isTemplateExpression(e)) return keyword(ts.SyntaxKind.StringKeyword);
  const literal = literalKindOf(e);
  if (literal) {
    return wantsLiteral(ctx, wanted, literal.like)
      ? f.createLiteralTypeNode(cloneNodeDeep(e) as ts.LiteralTypeNode["literal"])
      : keyword(literal.keyword);
  }
  if (e.kind === ts.SyntaxKind.NullKeyword) return f.createLiteralTypeNode(f.createNull());
  if (ts.isConditionalExpression(e)) {
    return union([
      recur(
        e.whenTrue,
        from(ts.isConditionalExpression, (n) => n.whenTrue)
      ),
      recur(
        e.whenFalse,
        from(ts.isConditionalExpression, (n) => n.whenFalse)
      ),
    ]);
  }
  if (ts.isArrayLiteralExpression(e)) {
    if (e.elements.length === 0 || e.elements.some((x) => ts.isSpreadElement(x))) return undefined;
    const elements = e.elements.map(
      (x, i) =>
        recur(
          x,
          from(ts.isArrayLiteralExpression, (n) => n.elements[i]),
          wantedElement(ctx, wanted, i)
        ) ?? keyword(ts.SyntaxKind.AnyKeyword)
    );
    if (wantedTuples(ctx, wanted).length > 0) return f.createTupleTypeNode(elements);
    const element = union(elements);
    return element && f.createArrayTypeNode(f.createParenthesizedType(element));
  }
  if (ts.isObjectLiteralExpression(e)) return ofObjectLiteral(ctx, e, source, recur, wanted);
  if (ts.isPropertyAccessExpression(e)) {
    if (e.questionDotToken || !ts.isIdentifier(e.name)) return undefined;
    const object = recur(
      e.expression,
      from(ts.isPropertyAccessExpression, (n) => n.expression)
    );
    return (
      object &&
      f.createIndexedAccessTypeNode(
        object,
        f.createLiteralTypeNode(f.createStringLiteral(e.name.text))
      )
    );
  }
  if (ts.isElementAccessExpression(e)) {
    // The `undefined` this option adds to a read isn't in the indexed type.
    if (e.questionDotToken || ctx.program.getCompilerOptions().noUncheckedIndexedAccess) {
      return undefined;
    }
    const object = recur(
      e.expression,
      from(ts.isElementAccessExpression, (n) => n.expression)
    );
    const { argumentExpression: key } = e;
    const index =
      ts.isStringLiteralLike(key) || ts.isNumericLiteral(key)
        ? f.createLiteralTypeNode(cloneNodeDeep(key))
        : recur(
            key,
            from(ts.isElementAccessExpression, (n) => n.argumentExpression)
          );
    return object && index && f.createIndexedAccessTypeNode(object, index);
  }
  if (ts.isCallExpression(e)) return ofCall(ctx, e, location);
  if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) {
    return keyword(ts.SyntaxKind.BooleanKeyword);
  }
  if (ts.isPrefixUnaryExpression(e) || ts.isBinaryExpression(e)) {
    return ofOperator(ctx, e, source, recur, union, utility);
  }
  return undefined;
}

function literalKindOf(
  e: ts.Expression
): { like: ts.TypeFlags; keyword: ts.KeywordTypeSyntaxKind } | undefined {
  if (ts.isStringLiteralLike(e)) {
    return { like: ts.TypeFlags.StringLike, keyword: ts.SyntaxKind.StringKeyword };
  }
  if (ts.isNumericLiteral(e)) {
    return { like: ts.TypeFlags.NumberLike, keyword: ts.SyntaxKind.NumberKeyword };
  }
  if (ts.isBigIntLiteral(e)) {
    return { like: ts.TypeFlags.BigIntLike, keyword: ts.SyntaxKind.BigIntKeyword };
  }
  if (e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword) {
    return { like: ts.TypeFlags.BooleanLike, keyword: ts.SyntaxKind.BooleanKeyword };
  }
  return undefined;
}

/** `{…}`, `[…]`, `c ? a : b`, `a ?? b`: the literals in it are its parts. */
function isComposite(e: ts.Expression): boolean {
  e = withoutParentheses(e);
  return (
    ts.isObjectLiteralExpression(e) ||
    ts.isArrayLiteralExpression(e) ||
    ts.isConditionalExpression(e) ||
    isLogical(e)
  );
}

/** `a && b`, `a || b`, `a ?? b`. */
function isLogical(e: ts.Expression): e is ts.BinaryExpression {
  if (!ts.isBinaryExpression(e)) return false;
  const op = e.operatorToken.kind;
  return (
    op === ts.SyntaxKind.AmpersandAmpersandToken ||
    op === ts.SyntaxKind.BarBarToken ||
    op === ts.SyntaxKind.QuestionQuestionToken
  );
}

/** Does `e`'s type depend on what it is wanted as: is a literal or an array in it? */
export function holdsLiteral(ctx: MacroContextImpl, e: ts.Expression): boolean {
  e = withoutParentheses(e);
  if (ts.isConditionalExpression(e)) {
    return holdsLiteral(ctx, e.whenTrue) || holdsLiteral(ctx, e.whenFalse);
  }
  if (isLogical(e)) return holdsLiteral(ctx, e.left) || holdsLiteral(ctx, e.right);
  if (ts.isArrayLiteralExpression(e)) return true;
  if (ts.isObjectLiteralExpression(e)) {
    return e.properties.some((p) =>
      ts.isPropertyAssignment(p)
        ? holdsLiteral(ctx, p.initializer)
        : ts.isShorthandPropertyAssignment(p) && isLiteral(ctx, p.name)
    );
  }
  return isLiteral(ctx, e);
}

/** `o.nope` in `o.nope.x`: the source has no such member, which is an error of its own. */
function hasMissingMember(ctx: MacroContextImpl, e: ts.Expression): boolean {
  for (; ts.isPropertyAccessExpression(e); e = e.expression) {
    if (
      isProgramNode(e) &&
      !ctx.typeChecker.getSymbolAtLocation(e) &&
      isTypedAsWritten(ctx, e.expression)
    ) {
      return true;
    }
  }
  return false;
}

/** `a.b.c`, as a name a type query can hold. */
function entityNameOf(f: ts.NodeFactory, e: ts.Expression): ts.EntityName | undefined {
  if (ts.isIdentifier(e)) return f.createIdentifier(e.text);
  if (!ts.isPropertyAccessExpression(e) || e.questionDotToken || !ts.isIdentifier(e.name)) {
    return undefined;
  }
  const left = entityNameOf(f, e.expression);
  return left && f.createQualifiedName(left, e.name.text);
}

function isReadThroughName(e: ts.Expression): boolean {
  return (
    (ts.isCallExpression(e) ||
      ts.isPropertyAccessExpression(e) ||
      ts.isElementAccessExpression(e)) &&
    !(e.flags & ts.NodeFlags.OptionalChain)
  );
}

/** The type a type parameter is inferred to be for the source's `e`, as a node. */
function writtenType(
  ctx: MacroContextImpl,
  e: ts.Expression,
  location: ts.Node,
  wanted: Wanted
): ts.TypeNode | undefined {
  const type = ctx.typeChecker.getTypeAtLocation(e);
  if (type.flags & ts.TypeFlags.Any) {
    return ctx.factory.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword);
  }
  const inferred =
    isLiteral(ctx, e) && !wantsLiteral(ctx, wanted, likeOf(type))
      ? ctx.typeChecker.getBaseTypeOfLiteralType(type)
      : type;
  return declaredTypeNodeAt(erasureSite(ctx), inferred, location);
}

/** The kinds of literal in `type`: `"a" | 1` is `StringLike` and `NumberLike`. */
function likeOf(type: ts.Type): ts.TypeFlags {
  return type.isUnion() ? type.types.reduce<number>((all, t) => all | t.flags, 0) : type.flags;
}

/**
 * Is `e` a literal, or a const bound to one? Its type widens (`5` gives
 * `number`), where that of a value declared `"a" | "b"` doesn't. The checker
 * keeps the difference to itself.
 */
function isLiteral(ctx: MacroContextImpl, e: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(e)) return isLiteral(ctx, e.expression);
  if (ts.isPrefixUnaryExpression(e)) return isLiteral(ctx, e.operand);
  if (ts.isConditionalExpression(e)) {
    return isLiteral(ctx, e.whenTrue) || isLiteral(ctx, e.whenFalse);
  }
  if (ts.isIdentifier(e)) {
    const symbol = ts.isShorthandPropertyAssignment(e.parent)
      ? ctx.typeChecker.getShorthandAssignmentValueSymbol(e.parent)
      : ctx.typeChecker.getSymbolAtLocation(e);
    const d = symbol?.valueDeclaration;
    if (!d || !ts.isVariableDeclaration(d) || d.type || !d.initializer) return false;
    return isLiteral(ctx, d.initializer);
  }
  if (ts.isPropertyAccessExpression(e)) {
    const symbol = ctx.typeChecker.getSymbolAtLocation(e);
    return !!symbol && (symbol.flags & ts.SymbolFlags.EnumMember) !== 0;
  }
  return (
    ts.isLiteralExpression(e) ||
    e.kind === ts.SyntaxKind.TrueKeyword ||
    e.kind === ts.SyntaxKind.FalseKeyword
  );
}

/** The type of an operator that no typeclass replaced. */
function ofOperator(
  ctx: MacroContextImpl,
  e: ts.PrefixUnaryExpression | ts.BinaryExpression,
  source: ts.Expression | undefined,
  recur: Recur,
  union: (parts: ReadonlyArray<ts.TypeNode | undefined>) => ts.TypeNode | undefined,
  utility: Utility
): ts.TypeNode | undefined {
  const f = ctx.factory;
  if (ts.isBinaryExpression(e)) {
    const op = e.operatorToken.kind;
    if (
      (op >= ts.SyntaxKind.LessThanToken && op <= ts.SyntaxKind.ExclamationEqualsEqualsToken) ||
      op === ts.SyntaxKind.InstanceOfKeyword ||
      op === ts.SyntaxKind.InKeyword
    ) {
      return f.createKeywordTypeNode(ts.SyntaxKind.BooleanKeyword);
    }
    if (isLogical(e)) return ofLogical(ctx, e, source, recur, union, utility);
    if (!isArithmetic(op)) return undefined;
  }
  // The whole expression at once: each operand is written at most three times
  // below, where a type made of its parts' types doubles with every operator.
  const operands: ts.TypeNode[] = [];
  const maybeText: ts.TypeNode[] = [];
  const pending: Array<{ e: ts.Expression; source: ts.Expression | undefined; plus: boolean }> = [
    { e, source, plus: true },
  ];
  while (pending.length > 0) {
    const { source: from, plus, ...part } = pending.pop()!;
    const x = withoutParentheses(part.e);
    const written = from && withoutParentheses(from);
    if (
      ts.isBinaryExpression(x) &&
      isArithmetic(x.operatorToken.kind) &&
      !(written && rewrittenOperatorType(ctx, written))
    ) {
      const of = written && ts.isBinaryExpression(written) ? written : undefined;
      const added = plus && x.operatorToken.kind === ts.SyntaxKind.PlusToken;
      pending.push({ e: x.right, source: of?.right, plus: added });
      pending.push({ e: x.left, source: of?.left, plus: added });
    } else if (x === e && ts.isPrefixUnaryExpression(e)) {
      const of = written && ts.isPrefixUnaryExpression(written) ? written.operand : undefined;
      pending.push({ e: e.operand, source: of, plus: false });
    } else {
      const type = recur(x, written);
      if (!type || type.kind === ts.SyntaxKind.AnyKeyword) return type;
      operands.push(type);
      if (plus) maybeText.push(type);
    }
  }
  const { NumberKeyword, StringKeyword, BigIntKeyword, AnyKeyword } = ts.SyntaxKind;
  const keyword = (kind: ts.KeywordTypeSyntaxKind): ts.TypeNode => f.createKeywordTypeNode(kind);
  if (maybeText.some((t) => t.kind === StringKeyword)) return keyword(StringKeyword);
  const notNumbers = (parts: ts.TypeNode[]): ts.TypeNode[] =>
    parts.filter((t) => t.kind !== NumberKeyword);
  // `[Extract<A | B, string>] extends [never] ? otherwise : string`
  const ifAny = (
    parts: ts.TypeNode[],
    kind: ts.KeywordTypeSyntaxKind,
    otherwise: ts.TypeNode
  ): ts.TypeNode =>
    parts.length === 0
      ? otherwise
      : f.createParenthesizedType(
          f.createConditionalTypeNode(
            f.createTupleTypeNode([utility("Extract", union(parts)!, keyword(kind))!]),
            f.createTupleTypeNode([keyword(ts.SyntaxKind.NeverKeyword)]),
            otherwise,
            keyword(kind)
          )
        );
  const some = notNumbers(operands);
  if (some.length > 0 && !utility("Extract")) return undefined;
  const type = ifAny(
    notNumbers(maybeText),
    StringKeyword,
    ifAny(some, BigIntKeyword, keyword(NumberKeyword))
  );
  if (some.length === 0) return type;
  // `any` in, `any` out: `0 extends 1 & T` holds for `any` only.
  return f.createParenthesizedType(
    f.createConditionalTypeNode(
      f.createLiteralTypeNode(f.createNumericLiteral(0)),
      f.createIntersectionTypeNode([
        f.createLiteralTypeNode(f.createNumericLiteral(1)),
        f.createParenthesizedType(union(some)!),
      ]),
      keyword(AnyKeyword),
      type
    )
  );
}

/**
 * `a || b` has what `a` is when it is truthy, and `b`; `a && b` what `a` is
 * when it is falsy, and `b`. A chain of one operator is taken at once: each
 * operand is written a fixed number of times, whatever its length.
 */
function ofLogical(
  ctx: MacroContextImpl,
  e: ts.BinaryExpression,
  source: ts.Expression | undefined,
  recur: Recur,
  union: (parts: ReadonlyArray<ts.TypeNode | undefined>) => ts.TypeNode | undefined,
  utility: Utility
): ts.TypeNode | undefined {
  const f = ctx.factory;
  const { AmpersandAmpersandToken, QuestionQuestionToken } = ts.SyntaxKind;
  const op = e.operatorToken.kind;
  const literal = (node: ts.LiteralTypeNode["literal"]): ts.TypeNode =>
    f.createLiteralTypeNode(node);
  const keyword = (kind: ts.KeywordTypeSyntaxKind): ts.TypeNode => f.createKeywordTypeNode(kind);
  const falsy = (): ts.TypeNode =>
    f.createUnionTypeNode([
      literal(f.createNull()),
      keyword(ts.SyntaxKind.UndefinedKeyword),
      literal(f.createFalse()),
      literal(f.createNumericLiteral(0)),
      literal(f.createStringLiteral("")),
    ]);
  // `[string] extends [A] ? "" : never`
  const ifWhole = (
    kind: ts.KeywordTypeSyntaxKind,
    type: ts.TypeNode,
    value: ts.TypeNode
  ): ts.TypeNode =>
    f.createParenthesizedType(
      f.createConditionalTypeNode(
        f.createTupleTypeNode([keyword(kind)]),
        f.createTupleTypeNode([type]),
        value,
        keyword(ts.SyntaxKind.NeverKeyword)
      )
    );
  /** What of `a : type` the operator gives without looking at its right. */
  const passed = (type: ts.TypeNode): ReadonlyArray<ts.TypeNode | undefined> => {
    if (op === QuestionQuestionToken) return [utility("NonNullable", type)];
    if (op !== AmpersandAmpersandToken) return [utility("Exclude", type, falsy())];
    // Without strictNullChecks TypeScript leaves the left out of `a && b`.
    const { strict, strictNullChecks = strict } = ctx.program.getCompilerOptions();
    if (!strictNullChecks) return [];
    return [
      utility("Extract", type, falsy()),
      ifWhole(ts.SyntaxKind.StringKeyword, type, literal(f.createStringLiteral(""))),
      ifWhole(ts.SyntaxKind.NumberKeyword, type, literal(f.createNumericLiteral(0))),
    ];
  };
  const parts: Array<ts.TypeNode | undefined> = [recur(e.right, rightOf(source))];
  let left: ts.Expression = withoutParentheses(e.left);
  let from = leftOf(source);
  for (; ts.isBinaryExpression(left) && left.operatorToken.kind === op; ) {
    const type = recur(left.right, rightOf(from));
    parts.push(...(type ? passed(type) : [undefined]));
    from = leftOf(from);
    left = withoutParentheses(left.left);
  }
  const type = recur(left, from);
  parts.push(...(type ? passed(type) : [undefined]));
  return union(parts.reverse());
}

function leftOf(e: ts.Expression | undefined): ts.Expression | undefined {
  return e && ts.isBinaryExpression(e) ? withoutParentheses(e.left) : undefined;
}

function rightOf(e: ts.Expression | undefined): ts.Expression | undefined {
  return e && ts.isBinaryExpression(e) ? withoutParentheses(e.right) : undefined;
}

function withoutParentheses(e: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(e) && !assertedType(e)) e = e.expression;
  return e;
}

function ofObjectLiteral(
  ctx: MacroContextImpl,
  e: ts.ObjectLiteralExpression,
  source: ts.Expression | undefined,
  recur: Recur,
  wanted: Wanted
): ts.TypeNode | undefined {
  const f = ctx.factory;
  // A part whose type can't be written has the source's own, `any` where that
  // is wrong, and doesn't cost the others theirs.
  const fallback = (part: ts.Expression | undefined, as: Wanted): ts.TypeNode =>
    (part && isProgramNode(part) && !hasRewrittenOperator(ctx, part)
      ? writtenType(ctx, part, part, as)
      : undefined) ?? f.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword);
  const members = new Map<string, ts.TypeElement>();
  for (const [i, p] of e.properties.entries()) {
    if (ts.isSpreadAssignment(p)) {
      const written = source && ts.isObjectLiteralExpression(source) && source.properties[i];
      const spread =
        written && ts.isSpreadAssignment(written) && spreadMembers(ctx, written.expression);
      if (!spread || [...spread].some(([name, m]) => m.questionToken && members.has(name))) {
        return undefined;
      }
      for (const [name, member] of spread) members.set(name, member);
      continue;
    }
    const { name } = p;
    if (!name || !(ts.isIdentifier(name) || ts.isStringLiteral(name))) return undefined;
    const as = wantedProperty(ctx, wanted, name.text);
    let value: ts.TypeNode | undefined;
    let from: ts.Expression | undefined;
    if (ts.isShorthandPropertyAssignment(p)) {
      value =
        isProgramNode(p) && isTypedAsWritten(ctx, p)
          ? writtenType(ctx, p.name, p, as)
          : f.createTypeQueryNode(f.createIdentifier(p.name.text));
    } else if (ts.isPropertyAssignment(p)) {
      const written = source && ts.isObjectLiteralExpression(source) && source.properties[i];
      from = written && ts.isPropertyAssignment(written) ? written.initializer : undefined;
      value = recur(p.initializer, from, as);
    }
    members.set(
      name.text,
      f.createPropertySignature(
        undefined,
        cloneNodeDeep(name),
        undefined,
        value ?? fallback(from, as)
      )
    );
  }
  return f.createTypeLiteralNode([...members.values()]);
}

/** The members `...e` adds, when `e` is one object type the source's checker has right. */
function spreadMembers(
  ctx: MacroContextImpl,
  e: ts.Expression
): Map<string, ts.PropertySignature> | undefined {
  if (!isProgramNode(e) || !isTypedAsWritten(ctx, e)) return undefined;
  const { typeChecker: checker, factory: f } = ctx;
  const type = checker.getTypeAtLocation(e);
  if (!(type.flags & ts.TypeFlags.Object) || checker.getIndexInfosOfType(type).length > 0) {
    return undefined;
  }
  const members = new Map<string, ts.PropertySignature>();
  for (const p of checker.getPropertiesOfType(type)) {
    // A class's methods are not its instances' own.
    if (p.flags & ts.SymbolFlags.Method || p.name.startsWith("__")) return undefined;
    const node = declaredTypeNodeAt(erasureSite(ctx), checker.getTypeOfSymbolAtLocation(p, e), e);
    if (!node) return undefined;
    const optional = p.flags & ts.SymbolFlags.Optional;
    members.set(
      p.name,
      f.createPropertySignature(
        undefined,
        f.createStringLiteral(p.name),
        optional ? f.createToken(ts.SyntaxKind.QuestionToken) : undefined,
        node
      )
    );
  }
  return members;
}

/** What a call returns, when its callee has one signature that isn't generic. */
function ofCall(
  ctx: MacroContextImpl,
  e: ts.CallExpression,
  location: ts.Node
): ts.TypeNode | undefined {
  if (e.questionDotToken) return undefined;
  const type = calleeType(ctx, e.expression, location);
  if (type) {
    const signatures = type.getCallSignatures();
    if (signatures.length !== 1 || signatures[0].typeParameters?.length) return undefined;
    if (!isReturnTyped(ctx, signatures[0].declaration)) return undefined;
    return declaredTypeNodeAt(erasureSite(ctx), signatures[0].getReturnType(), location);
  }
  return undefined;
}

/** The callee's type: the checker's for a source node, else what its name means at the site. */
function calleeType(
  ctx: MacroContextImpl,
  callee: ts.Expression,
  location: ts.Node
): ts.Type | undefined {
  const checker = ctx.typeChecker;
  while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
  if (isProgramNode(callee)) {
    return isTypedAsWritten(ctx, callee) ? checker.getTypeAtLocation(callee) : undefined;
  }
  if (ts.isIdentifier(callee) && isSyntheticNode(callee)) {
    const symbol = checker.resolveName(callee.text, location, ts.SymbolFlags.Value, false);
    return symbol && checker.getTypeOfSymbolAtLocation(symbol, location);
  }
  if (ts.isPropertyAccessExpression(callee)) {
    const object = calleeType(ctx, callee.expression, location);
    const property = object && checker.getPropertyOfType(object, callee.name.text);
    return property && checker.getTypeOfSymbolAtLocation(property, location);
  }
  return undefined;
}
