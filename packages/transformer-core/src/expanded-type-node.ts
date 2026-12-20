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
  typeNodeOfExpression,
} from "@typesugar/core";
import { isPrimitiveByFlags } from "@typesugar/macros";
import {
  erasureSite,
  hasOperatorTypeclass,
  hasRewrittenOperator,
  isProgramNode,
  isValueReferencePosition,
  rewrittenOperatorType,
} from "./rewriting.js";

/**
 * Per program: the answers of {@link isTypedAsWritten}. Keyed by the program
 * as well as the node, because a watch rebuild reuses unchanged files' nodes.
 */
const typedAsWritten = new WeakMap<ts.Program, WeakMap<ts.Node, boolean>>();

/**
 * Does the source's checker give `e` the type it has after expansion? Not when
 * a name in it has no declaration, a member isn't there, or a typeclass
 * replaces an operator. A variable is as good as its initializer.
 */
export function isTypedAsWritten(ctx: MacroContextImpl, e: ts.Node): boolean {
  if (!isProgramNode(e)) return false;
  let cache = typedAsWritten.get(ctx.program);
  if (!cache) typedAsWritten.set(ctx.program, (cache = new WeakMap()));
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
    return symbol !== undefined && isDeclaredAsTyped(ctx, symbol);
  }
  const isAny = (e: ts.Expression): boolean =>
    (checker.getTypeAtLocation(e).flags & ts.TypeFlags.Any) !== 0;
  if (ts.isIdentifier(n)) {
    if (!isValueReferencePosition(n)) return true;
    const symbol = checker.getSymbolAtLocation(n);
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
  return !from || ts.isFunctionLike(from) || isTypedAsWritten(ctx, from);
}

/** A function with no return type has the type of what it returns. */
function isReturnTyped(ctx: MacroContextImpl, fn: ts.Signature["declaration"]): boolean {
  if (!fn || ts.isJSDocSignature(fn) || fn.type || fn.getSourceFile().isDeclarationFile)
    return true;
  const body = (fn as ts.FunctionLikeDeclaration).body;
  if (!body) return true;
  if (!ts.isBlock(body)) return isTypedAsWritten(ctx, body);
  const visit = (n: ts.Node): boolean =>
    ts.isFunctionLike(n) || ts.isClassLike(n)
      ? false
      : ts.isReturnStatement(n)
        ? !!n.expression && !isTypedAsWritten(ctx, n.expression)
        : ts.forEachChild(n, visit) === true;
  return !visit(body);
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
type Recur = (x: ts.Expression, source: ts.Expression | undefined) => ts.TypeNode | undefined;

/**
 * The type of the expanded expression `e`, at `location` in the source.
 * `source` is the expression `e` was expanded from, where it is known.
 * Undefined for what can't be written from its parts: a function, a generic
 * or overloaded call, a spread.
 */
export function typeNodeOfExpanded(
  ctx: MacroContextImpl,
  e: ts.Expression,
  source: ts.Expression | undefined,
  location: ts.Node
): ts.TypeNode | undefined {
  const f = ctx.factory;
  const checker = ctx.typeChecker;
  const recur: Recur = (x, from) => typeNodeOfExpanded(ctx, x, from, location);
  while (source && ts.isParenthesizedExpression(source)) source = source.expression;
  /** The source's part that `part` picks, when the source is the same kind of expression. */
  const from = <T extends ts.Expression>(
    is: (n: ts.Node) => n is T,
    part: (n: T) => ts.Expression | undefined
  ): ts.Expression | undefined => (source && is(source) ? part(source) : undefined);
  const keyword = (kind: ts.KeywordTypeSyntaxKind): ts.TypeNode => f.createKeywordTypeNode(kind);
  const utility = (name: string, arg: ts.TypeNode): ts.TypeNode =>
    f.createTypeReferenceNode(name, [arg]);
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
    if (written && isProgramNode(written) && isTypedAsWritten(ctx, written)) {
      return writtenType(ctx, written, written);
    }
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
  if (ts.isIdentifier(e)) {
    return e.text === "undefined"
      ? keyword(ts.SyntaxKind.UndefinedKeyword)
      : f.createTypeQueryNode(f.createIdentifier(e.text));
  }
  if (ts.isStringLiteralLike(e) || ts.isTemplateExpression(e)) {
    return keyword(ts.SyntaxKind.StringKeyword);
  }
  if (ts.isNumericLiteral(e)) return keyword(ts.SyntaxKind.NumberKeyword);
  if (ts.isBigIntLiteral(e)) return keyword(ts.SyntaxKind.BigIntKeyword);
  if (e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword) {
    return keyword(ts.SyntaxKind.BooleanKeyword);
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
    const element = union(
      e.elements.map(
        (x, i) =>
          recur(
            x,
            from(ts.isArrayLiteralExpression, (n) => n.elements[i])
          ) ?? keyword(ts.SyntaxKind.AnyKeyword)
      )
    );
    return element && f.createArrayTypeNode(f.createParenthesizedType(element));
  }
  if (ts.isObjectLiteralExpression(e)) return ofObjectLiteral(ctx, e, source, recur);
  if (ts.isPropertyAccessExpression(e)) {
    if (e.questionDotToken || !ts.isIdentifier(e.name)) return undefined;
    // A member the source doesn't have is an error of its own.
    if (isProgramNode(e) && isTypedAsWritten(ctx, e.expression)) {
      return keyword(ts.SyntaxKind.AnyKeyword);
    }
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
    return ofOperator(ctx, e, source, recur, union);
  }
  return undefined;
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
  location: ts.Node
): ts.TypeNode | undefined {
  const type = ctx.typeChecker.getTypeAtLocation(e);
  if (type.flags & ts.TypeFlags.Any) {
    return ctx.factory.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword);
  }
  const inferred = isLiteral(ctx, e) ? ctx.typeChecker.getBaseTypeOfLiteralType(type) : type;
  return declaredTypeNodeAt(erasureSite(ctx), inferred, location);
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
  union: (parts: ReadonlyArray<ts.TypeNode | undefined>) => ts.TypeNode | undefined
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
    if (op === ts.SyntaxKind.QuestionQuestionToken) {
      const from = source && ts.isBinaryExpression(source) ? source : undefined;
      const left = recur(e.left, from?.left);
      return union([
        left && f.createTypeReferenceNode("NonNullable", [left]),
        recur(e.right, from?.right),
      ]);
    }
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
            f.createTupleTypeNode([
              f.createTypeReferenceNode("Extract", [union(parts)!, keyword(kind)]),
            ]),
            f.createTupleTypeNode([keyword(ts.SyntaxKind.NeverKeyword)]),
            otherwise,
            keyword(kind)
          )
        );
  const some = notNumbers(operands);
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

function withoutParentheses(e: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(e) && !assertedType(e)) e = e.expression;
  return e;
}

function ofObjectLiteral(
  ctx: MacroContextImpl,
  e: ts.ObjectLiteralExpression,
  source: ts.Expression | undefined,
  recur: Recur
): ts.TypeNode | undefined {
  const f = ctx.factory;
  // A part whose type can't be written has the source's own, `any` where that
  // is wrong, and doesn't cost the others theirs.
  const fallback = (part: ts.Expression | undefined): ts.TypeNode =>
    (part && isProgramNode(part) && !hasRewrittenOperator(ctx, part)
      ? writtenType(ctx, part, part)
      : undefined) ?? f.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword);
  const members: ts.TypeElement[] = [];
  for (const [i, p] of e.properties.entries()) {
    let value: ts.TypeNode | undefined;
    let from: ts.Expression | undefined;
    if (ts.isShorthandPropertyAssignment(p)) {
      value =
        isProgramNode(p) && isTypedAsWritten(ctx, p)
          ? writtenType(ctx, p.name, p)
          : f.createTypeQueryNode(f.createIdentifier(p.name.text));
    } else if (ts.isPropertyAssignment(p)) {
      const written = source && ts.isObjectLiteralExpression(source) && source.properties[i];
      from = written && ts.isPropertyAssignment(written) ? written.initializer : undefined;
      value = recur(p.initializer, from);
    }
    const name = p.name;
    if (!name || !(ts.isIdentifier(name) || ts.isStringLiteral(name))) return undefined;
    members.push(
      f.createPropertySignature(undefined, cloneNodeDeep(name), undefined, value ?? fallback(from))
    );
  }
  return f.createTypeLiteralNode(members);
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
