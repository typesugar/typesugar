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
  type MacroDefinition,
  assertedType,
  cloneTypeNode,
  hasNarrowableQuery,
  markNarrowableQuery,
  cloneNodeDeep,
  declaredTypeNodeAt,
  isSyntheticNode,
  isStandardType,
  typeNodeOfExpression,
} from "@typesugar/core";
import { getInactiveOperatorCandidates, isPrimitiveByFlags } from "@typesugar/macros";
import { generatedScopesOf } from "./generated-scope.js";
import { resolveMacroFromSymbol } from "./import-resolution.js";
import {
  hasContext,
  shapesLiterals,
  wantedFunction,
  wantedElement,
  wantedProperty,
  wantsLiteral,
  wantsTuple,
  type Wanted,
} from "./literal-context.js";
import { comparedWith, isWiderInTypeof, matchesOn } from "./narrowing-tests.js";
import {
  erasureSite,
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
  if (ts.isTypeNode(n)) return isTypeAsWritten(ctx, n);
  if (ts.isShorthandPropertyAssignment(n)) {
    const symbol = checker.getShorthandAssignmentValueSymbol(n);
    if (generatedScopesOf(ctx).binds(n.name, symbol)) return false;
    if (isComparedWithUnknown(ctx, n.name)) return false;
    return symbol !== undefined && isDeclaredAsTyped(ctx, symbol);
  }
  const isAny = (e: ts.Expression): boolean =>
    (checker.getTypeAtLocation(e).flags & ts.TypeFlags.Any) !== 0;
  if (ts.isIdentifier(n)) {
    if (!isValueReferencePosition(n)) return true;
    const symbol = checker.getSymbolAtLocation(n);
    if (generatedScopesOf(ctx).binds(n, symbol)) return false;
    if (!symbol) return !isAny(n);
    return !isComparedWithUnknown(ctx, n) && isDeclaredAsTyped(ctx, symbol);
  }
  if (ts.isPropertyAccessExpression(n)) {
    if (n.expression.kind === ts.SyntaxKind.ThisKeyword && isComparedWithUnknown(ctx, n)) {
      return false;
    }
    if (!isTypedAsWritten(ctx, n.expression) && !readsPastMatch(ctx, n)) return false;
    const symbol = checker.getSymbolAtLocation(n);
    if (symbol) return isDeclaredAsTyped(ctx, symbol);
    // `any` from an index signature is the property's own type.
    return !isAny(n) || isAny(n.expression) || isIndexed(checker, n.expression);
  }
  if (ts.isCallExpression(n)) {
    if (isMacroChain(ctx, n)) return false;
    if (!isReturnTyped(ctx, checker.getResolvedSignature(n)?.declaration)) return false;
    // The arguments decide the type only of an overloaded or a generic call:
    // a callback passed to `sort` doesn't change what `sort` returns.
    if (!isOverloaded(checker, n) && !isInferred(ctx, n))
      return isTypedAsWritten(ctx, n.expression);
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
      if (startsArithmetic(left) && isReplacedOperator(ctx, left)) return false;
      if (!isTypedAsWritten(ctx, left.right)) return false;
    }
    return isTypedAsWritten(ctx, left);
  }
  if (ts.isPrefixUnaryExpression(n) && isReplacedUnary(ctx, n)) return false;
  if (ts.isSpreadAssignment(n) && hasMistypedProperty(ctx, n.expression)) return false;
  return !ts.forEachChild(n, (c) => !isTypedAsWritten(ctx, c));
}

/**
 * Does a test around `name` compare it with something the source's checker has
 * no type for? `Box(cur)` after `cur?.id === u.id`: `cur` isn't undefined
 * there in the expanded program only. `typeof cur` is right in both.
 */
function isComparedWithUnknown(
  ctx: MacroContextImpl,
  e: ts.Identifier | ts.PropertyAccessExpression
): boolean {
  return (
    comparedWith(ctx.typeChecker, e).some(
      (e) => !generatedScopesOf(ctx).at(e, () => isTypedAsWritten(ctx, e))
    ) || matchesOn(ctx.typeChecker, e).some((n) => isNarrowedByMatch(ctx, e, n))
  );
}

/**
 * Is `typeof e` better than the source's type of `e` because of `match`, a
 * `match: switch (…)` on `e` or on a property of it? Where the source's checker
 * narrows by one of its patterns it is wrong: `case { kind: "user" }:` compares
 * with an object that lacks the other properties, which leaves `never` or
 * another member of the union. Compared by the type the matched reference has
 * in the `switch (…)` itself. Where it doesn't narrow, its type is right, if
 * wider than the expanded program's, and what the declaration file has to say:
 * `Option<Actor>`, which a method call can take, and not a union of `Option`s.
 */
function isNarrowedByMatch(
  ctx: MacroContextImpl,
  e: ts.Identifier | ts.PropertyAccessExpression,
  match: ts.SwitchStatement
): boolean {
  if (e.pos < match.pos) return false;
  const checker = ctx.typeChecker;
  const inMatch = new Map<string, ts.Type>();
  for (let x: ts.Expression = match.expression; ; ) {
    const read = referenceKey(x);
    if (read !== undefined) inMatch.set(read, checker.getTypeAtLocation(x));
    if (!("expression" in x)) break;
    x = x.expression as ts.Expression;
  }
  let shares = false;
  for (let x: ts.Node = e; ts.isExpression(x); x = x.parent) {
    const type = inMatch.get(referenceKey(x) ?? "");
    if (type) {
      shares = true;
      if (checker.getTypeAtLocation(x) !== type) return true;
    }
    if (!isReadOf(x.parent, x)) break;
  }
  if (shares) return false;
  // `({ kind, v })`: a match on `kind` narrows `v`.
  const symbol = checker.getSymbolAtLocation(e);
  return !symbol || checker.getTypeOfSymbol(symbol) !== checker.getTypeAtLocation(e);
}

/**
 * `u.xs[0]`, the same text for each expression TypeScript takes for that
 * reference; undefined for what it doesn't narrow. Only compared between
 * expressions that read the same symbol.
 */
function referenceKey(e: ts.Expression): string | undefined {
  if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e)) {
    return referenceKey(e.expression);
  }
  if (ts.isIdentifier(e)) return e.text;
  if (e.kind === ts.SyntaxKind.ThisKeyword) return "this";
  if (!ts.isPropertyAccessExpression(e) && !ts.isElementAccessExpression(e)) return undefined;
  const of = referenceKey(e.expression);
  if (of === undefined) return undefined;
  if (ts.isPropertyAccessExpression(e)) return `${of}.${e.name.text}`;
  const key = e.argumentExpression;
  if (ts.isStringLiteralLike(key) || ts.isNumericLiteral(key)) return `${of}.${key.text}`;
  return ts.isIdentifier(key) ? `${of}[${key.text}]` : undefined;
}

/** `x.name`, `x[0]`, `x!`, `(x)`. */
function isReadOf(n: ts.Node, x: ts.Node): boolean {
  return (
    ((ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) && n.expression === x) ||
    ts.isNonNullExpression(n) ||
    ts.isParenthesizedExpression(n)
  );
}

/**
 * What a name without a type annotation takes its type from: a variable's or
 * field's initializer, a `for … of`'s list, or for a callback's parameter what
 * the callback is passed to. A function's type has what it returns.
 */
function isDeclaredAsTyped(ctx: MacroContextImpl, symbol: ts.Symbol): boolean {
  if (symbol.flags & ts.SymbolFlags.Alias) symbol = ctx.typeChecker.getAliasedSymbol(symbol);
  // A mapped type's member (`Pick<Line, "total">`) has its declarations, not a value one.
  let d: ts.Node | undefined = symbol.valueDeclaration ?? symbol.declarations?.[0];
  while (d && ts.isBindingElement(d)) {
    // `{ total }: Line`: what `total` is in the class.
    const property = propertyTakenBy(ctx, d);
    if (property && property !== symbol && !isDeclaredAsTyped(ctx, property)) return false;
    d = d.parent.parent;
  }
  if (!d || d.getSourceFile().isDeclarationFile) return true;
  let from: ts.Node | undefined;
  if (ts.isVariableDeclaration(d) || ts.isPropertyDeclaration(d)) {
    if (d.type) return isTypeAsWritten(ctx, d.type);
    const loop = d.parent.parent;
    from = d.initializer ?? (ts.isForOfStatement(loop) ? loop.expression : undefined);
  } else if (ts.isParameter(d) && d.type) {
    return isTypeAsWritten(ctx, d.type);
  } else if (ts.isPropertyAssignment(d)) {
    from = d.initializer;
  } else if (ts.isExportAssignment(d)) {
    from = d.expression;
  } else if (ts.isPropertySignature(d)) {
    return !d.type || isTypeAsWritten(ctx, d.type);
  } else if (ts.isParameter(d) && d.initializer) {
    from = d.initializer;
  } else if (ts.isParameter(d)) {
    let fn: ts.Node = d.parent;
    while (ts.isParenthesizedExpression(fn.parent)) fn = fn.parent;
    const call = fn.parent;
    // `each([a * b], (x) => …)`: a generic callee infers `x` from the others.
    if (ts.isCallExpression(call) && isProgramNode(call) && isInferred(ctx, call)) {
      const others = call.arguments.filter((a) => a !== fn);
      const typed = (e: ts.Expression): boolean =>
        generatedScopesOf(ctx).at(e, () => isTypedAsWritten(ctx, e));
      if (!others.every(typed)) return false;
    }
    from = ts.isCallExpression(call) ? call.expression : undefined;
  }
  while (from && ts.isExpression(from) && ts.isParenthesizedExpression(from)) {
    from = from.expression;
  }
  const fn = from ?? d;
  if (ts.isFunctionLike(fn)) {
    // Of an overloaded function, what its signatures say.
    if (symbol.declarations?.some((s) => ts.isFunctionDeclaration(s) && !s.body)) return true;
    return isReturnTyped(ctx, fn) && fn.parameters.every((p) => hasTypedDefault(ctx, p));
  }
  if (!from) return true;
  const source = from;
  return generatedScopesOf(ctx).at(source, () => isTypedAsWritten(ctx, source));
}

function propertyTakenBy(ctx: MacroContextImpl, b: ts.BindingElement): ts.Symbol | undefined {
  const name = b.propertyName ?? b.name;
  if (!ts.isObjectBindingPattern(b.parent) || b.dotDotDotToken) return undefined;
  if (!ts.isIdentifier(name) && !ts.isStringLiteral(name)) return undefined;
  const checker = ctx.typeChecker;
  return checker.getPropertyOfType(checker.getTypeAtLocation(b.parent), name.text);
}

/** The type declarations {@link isTypeAsWritten} has followed, with its answers. */
const typesAsWritten = new WeakMap<ts.Program, WeakMap<ts.Node, boolean>>();

/**
 * Does `type` mean in the source what it does after expansion? Not when it,
 * or a type declared in the program that it names, has a type query on a value
 * with another type there: `type State = typeof init`. A class is followed
 * no further: it has its own type after expansion, and a read of a member
 * whose type differs there (`get total() { return this.price * this.qty; }`),
 * also as `Line["total"]`, is told by that member's declaration.
 */
function isTypeAsWritten(ctx: MacroContextImpl, type: ts.TypeNode): boolean {
  if (type.getSourceFile()?.isDeclarationFile) return true;
  let answers = typesAsWritten.get(ctx.program);
  if (!answers) typesAsWritten.set(ctx.program, (answers = new WeakMap()));
  const known = answers.get(type);
  if (known !== undefined) return known;
  // A query reached through itself.
  answers.set(type, true);
  const checker = ctx.typeChecker;
  const followed = new Set<ts.Node>([type]);
  const symbolOf = (name: ts.Node): ts.Symbol | undefined => {
    const symbol = checker.getSymbolAtLocation(name);
    return symbol && symbol.flags & ts.SymbolFlags.Alias
      ? checker.getAliasedSymbol(symbol)
      : symbol;
  };
  const visit = (n: ts.Node): boolean => {
    if (ts.isTypeQueryNode(n)) {
      const symbol = symbolOf(n.exprName);
      if (symbol && !generatedScopesOf(ctx).at(n, () => isDeclaredAsTyped(ctx, symbol))) {
        return true;
      }
    } else if (ts.isTypeReferenceNode(n) || ts.isExpressionWithTypeArguments(n)) {
      const name = ts.isTypeReferenceNode(n) ? n.typeName : n.expression;
      for (const d of symbolOf(name)?.declarations ?? []) {
        if (!ts.isTypeAliasDeclaration(d) && !ts.isInterfaceDeclaration(d)) continue;
        if (d.getSourceFile().isDeclarationFile || followed.has(d)) continue;
        followed.add(d);
        if (answers.get(d) === true) continue;
        if (answers.get(d) === false || visit(d)) return true;
      }
    } else if (ts.isIndexedAccessTypeNode(n)) {
      // `Line["total"]`: the member's own declaration says.
      const object = checker.getTypeFromTypeNode(n.objectType);
      const index = checker.getTypeFromTypeNode(n.indexType);
      const keys = index.isUnion() ? index.types : [index];
      const members = keys.every((k) => k.isStringLiteral())
        ? keys.map((k) => checker.getPropertyOfType(object, (k as ts.StringLiteralType).value))
        : checker.getPropertiesOfType(object);
      if (members.some((m) => m && !isDeclaredAsTyped(ctx, m))) return true;
    }
    return ts.forEachChild(n, visit) === true;
  };
  const mistyped = visit(type);
  // None of those followed has such a query; or one does, and which isn't known.
  if (!mistyped) for (const d of followed) answers.set(d, true);
  answers.set(type, !mistyped);
  return !mistyped;
}

const chainMacros = new WeakMap<MacroContextImpl, Map<string, MacroDefinition | null>>();

/**
 * Does `call` end a fluent macro chain, `match(x).case(…).then(…)` or
 * `extend(x).clamp(0, 1)`? The source's type of one still has the chain's
 * methods (`number & FluentMatch<…>`), or is the `any` of `extend`'s stub. By
 * the macro the root's symbol names.
 */
function isMacroChain(ctx: MacroContextImpl, call: ts.Expression): boolean {
  let root: ts.Expression = call;
  while (ts.isCallExpression(root) && ts.isPropertyAccessExpression(root.expression)) {
    if (!ts.isCallExpression(root.expression.expression)) break;
    root = root.expression.expression;
  }
  if (root === call || !ts.isCallExpression(root) || !isProgramNode(root)) return false;
  const callee = root.expression;
  const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
  if (!ts.isIdentifier(name)) return false;
  let known = chainMacros.get(ctx);
  if (!known) chainMacros.set(ctx, (known = new Map()));
  const { typeChecker, sourceFile, program } = ctx;
  const macro = resolveMacroFromSymbol(
    typeChecker,
    sourceFile,
    known,
    callee,
    name.text,
    "expression",
    undefined,
    program
  );
  return !!macro && "chainable" in macro && macro.chainable === true;
}

/**
 * `label(s).split("")`, where `label` returns a `match(…)`: the source's type
 * of `label(s)` also has the chain's methods, but `split` is the same member
 * as on every arm's value, whose types the source's checker has right. Not
 * for a member that returns `this`, which would carry the chain's methods.
 */
function readsPastMatch(ctx: MacroContextImpl, n: ts.PropertyAccessExpression): boolean {
  const checker = ctx.typeChecker;
  const symbol = checker.getSymbolAtLocation(n);
  const declaration = symbol?.declarations?.[0];
  if (!symbol || !declaration || hasThisType(declaration)) return false;
  const arms = matchArmsOf(ctx, n.expression);
  return (
    arms !== undefined &&
    arms.length > 0 &&
    arms.every((arm) => {
      if (!generatedScopesOf(ctx).at(arm, () => isTypedAsWritten(ctx, arm))) return false;
      const type = checker.getApparentType(checker.getTypeAtLocation(arm));
      const member = checker.getPropertyOfType(type, n.name.text);
      return member?.declarations?.[0] === declaration;
    })
  );
}

function hasThisType(n: ts.Node): boolean {
  return n.kind === ts.SyntaxKind.ThisType || ts.forEachChild(n, hasThisType) === true;
}

/**
 * The values of the arms (`.then(x)`, `.else(x)`) of the `match` chain that `e`
 * is, or that the function `e` calls returns; none of which reads a name a
 * pattern binds. Undefined when `e` is no such chain.
 */
function matchArmsOf(ctx: MacroContextImpl, e: ts.Expression): ts.Expression[] | undefined {
  e = withoutParentheses(e);
  if (!ts.isCallExpression(e)) return undefined;
  if (isMacroChain(ctx, e)) return armsOfChain(e);
  const fn = ctx.typeChecker.getResolvedSignature(e)?.declaration;
  if (!fn || ts.isJSDocSignature(fn) || fn.type) return undefined;
  const body = (fn as ts.FunctionLikeDeclaration).body;
  if (!body || !isProgramNode(body)) return undefined;
  const returned: ts.Expression[] = [];
  if (ts.isBlock(body)) {
    const visit = (n: ts.Node): void => {
      if (ts.isFunctionLike(n) || ts.isClassLike(n)) return;
      if (ts.isReturnStatement(n) && n.expression) returned.push(n.expression);
      else ts.forEachChild(n, visit);
    };
    visit(body);
  } else {
    returned.push(body);
  }
  const arms: ts.Expression[] = [];
  for (const r of returned) {
    const chain = withoutParentheses(r);
    if (!ts.isCallExpression(chain) || !isMacroChain(ctx, chain)) return undefined;
    const of = armsOfChain(chain);
    if (!of) return undefined;
    arms.push(...of);
  }
  return arms;
}

/**
 * By syntax: the macro's own method names. Undefined for a chain with no arms
 * (`extend(x).clamp(0, 1)`), whose value the expanded call gives.
 */
function armsOfChain(chain: ts.CallExpression): ts.Expression[] | undefined {
  const arms: ts.Expression[] = [];
  const bound = new Set<string>();
  for (let c: ts.Expression = chain; ts.isCallExpression(c); ) {
    if (!ts.isPropertyAccessExpression(c.expression)) break;
    const method = c.expression.name.text;
    if (method === "then" || method === "else") {
      const arm = c.arguments[0];
      if (!arm || c.arguments.length !== 1 || ts.isFunctionLike(arm)) return undefined;
      arms.push(arm);
    } else {
      // `.case({ kind: "x", n })`: names a pattern can bind.
      const visit = (n: ts.Node): void => {
        if (ts.isIdentifier(n)) bound.add(n.text);
        ts.forEachChild(n, visit);
      };
      c.arguments.forEach(visit);
    }
    c = c.expression.expression;
  }
  const readsBound = (n: ts.Node): boolean =>
    (ts.isIdentifier(n) && bound.has(n.text)) || ts.forEachChild(n, readsBound) === true;
  return arms.length === 0 || arms.some(readsBound) ? undefined : arms;
}

function hasTypedDefault(ctx: MacroContextImpl, p: ts.ParameterDeclaration): boolean {
  const { initializer } = p;
  if (p.type || !initializer) return true;
  return generatedScopesOf(ctx).at(initializer, () => isTypedAsWritten(ctx, initializer));
}

/** A function with no return type has the type of what it returns. */
function isReturnTyped(ctx: MacroContextImpl, fn: ts.Signature["declaration"]): boolean {
  if (!fn || ts.isJSDocSignature(fn) || fn.getSourceFile().isDeclarationFile) return true;
  if (fn.type) return isTypeAsWritten(ctx, fn.type);
  const body = (fn as ts.FunctionLikeDeclaration).body;
  if (!body) return true;
  return generatedScopesOf(ctx).at(body, () => returnsTyped(ctx, body));
}

function returnsTyped(ctx: MacroContextImpl, body: ts.ConciseBody): boolean {
  if (!ts.isBlock(body)) return isTypedAsWritten(ctx, body);
  const visit = (n: ts.Node): boolean =>
    ts.isFunctionLike(n) || ts.isClassLike(n)
      ? false
      : ts.isReturnStatement(n) || ts.isYieldExpression(n)
        ? !!n.expression && !isTypedAsWritten(ctx, n.expression)
        : ts.forEachChild(n, visit) === true;
  return !visit(body);
}

/**
 * `a < b`, `` `${x}` ``, `typeof x`: a boolean or a string, whatever is in it.
 * Not `!x`, which is `false` for an object.
 */
function isAlwaysPrimitive(n: ts.Node): boolean {
  if (ts.isBinaryExpression(n)) {
    const op = n.operatorToken.kind;
    return (
      (op >= ts.SyntaxKind.LessThanToken && op <= ts.SyntaxKind.ExclamationEqualsEqualsToken) ||
      op === ts.SyntaxKind.InstanceOfKeyword ||
      op === ts.SyntaxKind.InKeyword
    );
  }
  return ts.isTemplateExpression(n) || ts.isTypeOfExpression(n);
}

function isIndexed(checker: ts.TypeChecker, e: ts.Expression): boolean {
  const type = checker.getNonNullableType(checker.getTypeAtLocation(e));
  return checker.getIndexInfosOfType(type).length > 0;
}

/** `a * b + c`, not the `a * b` in it: {@link isReplacedOperator} reads the whole. */
function startsArithmetic(e: ts.BinaryExpression): boolean {
  const { parent } = e;
  return (
    isArithmetic(e.operatorToken.kind) &&
    !(ts.isBinaryExpression(parent) && parent.left === e && isArithmetic(parent.operatorToken.kind))
  );
}

/**
 * Does a typeclass replace an operator in `a * b + c`? TypeScript allows
 * arithmetic on primitives only, so one on an object is a typeclass's. Decided
 * by the operands' types alone, so the answer is the same for a declaration in
 * another file, whose operator typeclasses this one may not have imported.
 */
function isReplacedOperator(ctx: MacroContextImpl, e: ts.BinaryExpression): boolean {
  const { typeChecker: checker } = ctx;
  let onObject = false;
  let adds = true;
  // Down the left side in a loop: a long sum is as deep as it has terms. The
  // checker's type of a binary expression isn't cached, so none is asked for.
  let left: ts.Expression | undefined = e;
  while (left) {
    const at: ts.Expression = withoutParentheses(left);
    let operand = at;
    left = undefined;
    if (ts.isBinaryExpression(at) && isArithmetic(at.operatorToken.kind)) {
      if (at.operatorToken.kind !== ts.SyntaxKind.PlusToken) adds = false;
      operand = withoutParentheses(at.right);
      left = at.left;
    }
    if (!(ts.isBinaryExpression(operand) && isArithmetic(operand.operatorToken.kind))) {
      const type = checker.getTypeAtLocation(operand);
      const base = checker.getBaseConstraintOfType(type) ?? type;
      // `"total: " + r` is a string.
      if (adds && checker.isTypeAssignableTo(base, checker.getStringType())) return false;
      if (!isArithmeticOperand(checker, base)) onObject = true;
    }
  }
  return onObject;
}

/**
 * Does TypeScript allow `t` in arithmetic? A primitive does, also with a brand
 * (`number & { __brand: "Cents" }`), as does a string after `+`.
 */
function isArithmeticOperand(checker: ts.TypeChecker, t: ts.Type): boolean {
  return (
    isPrimitiveByFlags(t) ||
    checker.isTypeAssignableTo(t, checker.getNumberType()) ||
    checker.isTypeAssignableTo(t, checker.getBigIntType()) ||
    checker.isTypeAssignableTo(t, checker.getStringType())
  );
}

/**
 * Does a typeclass replace `-r`? TypeScript allows `+`, `-` and `~` on any
 * type (`-date` is a number), so only where a typeclass in the program has
 * the operator, and `r` isn't a primitive.
 */
function isReplacedUnary(ctx: MacroContextImpl, n: ts.PrefixUnaryExpression): boolean {
  const op =
    n.operator === ts.SyntaxKind.PlusToken
      ? "+"
      : n.operator === ts.SyntaxKind.MinusToken
        ? "-"
        : n.operator === ts.SyntaxKind.TildeToken
          ? "~"
          : undefined;
  if (!op) return false;
  const checker = ctx.typeChecker;
  const type = checker.getTypeAtLocation(n.operand);
  const base = checker.getBaseConstraintOfType(type) ?? type;
  if (isArithmeticOperand(checker, base)) return false;
  return getInactiveOperatorCandidates(ctx.program, [], op, "unary").length > 0;
}

/** Has `...e` a property whose type differs after expansion, as a class's own can? */
function hasMistypedProperty(ctx: MacroContextImpl, e: ts.Expression): boolean {
  const checker = ctx.typeChecker;
  const properties = checker.getPropertiesOfType(checker.getTypeAtLocation(e));
  return properties.some((p) => !isDeclaredAsTyped(ctx, p));
}

function isArithmetic(op: ts.SyntaxKind): boolean {
  return (
    (op >= ts.SyntaxKind.PlusToken && op <= ts.SyntaxKind.PercentToken) ||
    (op >= ts.SyntaxKind.LessThanLessThanToken && op <= ts.SyntaxKind.CaretToken)
  );
}

/** Where the expression whose type is written stands. */
interface Site {
  /** The node in the source the type is written at. */
  readonly location: ts.Node;
  readonly wanted: Wanted;
  /** Names that a test around the expression, inside the argument, may narrow. */
  readonly narrowed: ReadonlySet<string>;
  /** Operators around it: each can write its operands' types more than once. */
  readonly operators: number;
  /** The source's name in `{ s }`, whose value is a generated `s` here. */
  readonly shorthand?: ts.Identifier;
}

const NONE: ReadonlySet<string> = new Set();
const MAX_OPERATORS = 3;

/** Reads the type of a part: the part expanded, and as the source has it. */
type Recur = (
  x: ts.Expression,
  source: ts.Expression | undefined,
  site?: Partial<Site>
) => ts.TypeNode | undefined;
/** `NonNullable<…>`; undefined where the user declared another type of that name. */
type Utility = (name: string, ...args: ts.TypeNode[]) => ts.TypeNode | undefined;

/**
 * The type of the expanded expression `e`, at `location` in the source.
 * `source` is the expression `e` was expanded from.
 *
 * The rule is never to write a type that can be wrong: that would be a false
 * error on valid code. What only the expanded program's checker can tell (a
 * call or an indexed read on a macro-bound name, a value narrowed by a test
 * beside it, a literal whose context is an ordinary call's argument) is `any`.
 *
 * `wanted` decides whether `"loaded"` has the type `"loaded"` or `string`, and
 * `[a, b]` is a tuple (see literal-context.ts).
 */
export function typeNodeOfExpanded(
  ctx: MacroContextImpl,
  e: ts.Expression,
  source: ts.Expression,
  location: ts.Node,
  wanted: Wanted
): ts.TypeNode {
  const type =
    typeNodeAt(ctx, e, source, { location, wanted, narrowed: NONE, operators: 0 }) ??
    typeInSource(ctx, source, wanted);
  return withoutQueriesInMembers(ctx, type, location);
}

type Method = ts.MethodDeclaration | ts.AccessorDeclaration;

/**
 * The type the source's checker gives a part that can't be written from its
 * own parts. It has `any` for what it doesn't know. Where it may have a wrong
 * type instead, the answer is `any` as a whole.
 */
function typeInSource(
  ctx: MacroContextImpl,
  part: ts.Expression | Method | undefined,
  wanted: Wanted
): ts.TypeNode {
  const any = ctx.factory.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword);
  if (!part || !isProgramNode(part)) return any;
  if (dependsOnContext(ctx, part, wanted) || isMistyped(ctx, part)) {
    return withParameterTypes(ctx, part, wanted) ?? any;
  }
  return (
    (ts.isExpression(part)
      ? writtenType(ctx, part, part, wanted)
      : declaredTypeNodeAt(erasureSite(ctx), ctx.typeChecker.getTypeAtLocation(part), part)) ?? any
  );
}

/**
 * For `(x) => …`, the function type it is wanted as, or `(x: number) => any`:
 * its parameters have the types its context gives, which an `any` for the
 * whole would take away from its body.
 */
function withParameterTypes(
  ctx: MacroContextImpl,
  part: ts.Expression | Method,
  wanted: Wanted
): ts.TypeNode | undefined {
  if (ts.isExpression(part) && ts.isParenthesizedExpression(part)) {
    return withParameterTypes(ctx, part.expression, wanted);
  }
  if (!(ts.isExpression(part) ? isFunction(part) : ts.isMethodDeclaration(part))) return undefined;
  const as = hasUntypedParameter(part as ts.SignatureDeclaration) && wantedFunction(wanted);
  if (as) return declaredTypeNodeAt(erasureSite(ctx), as, part);
  const type = declaredTypeNodeAt(erasureSite(ctx), ctx.typeChecker.getTypeAtLocation(part), part);
  if (!type || !ts.isFunctionTypeNode(type)) return undefined;
  const f = ctx.factory;
  const any = f.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword);
  return f.createFunctionTypeNode(type.typeParameters, type.parameters, any);
}

/**
 * Has the source's checker a wrong type, and not just `any`, for something in
 * `n`: an operator a typeclass replaces, a name that a macro binds and that
 * another variable has, or one whose declaration leads to such?
 */
export function isMistyped(ctx: MacroContextImpl, n: ts.Node): boolean {
  if (ts.isTypeNode(n)) return !isTypeAsWritten(ctx, n);
  const checker = ctx.typeChecker;
  if (ts.isIdentifier(n)) {
    const shorthand = ts.isShorthandPropertyAssignment(n.parent) ? n.parent : undefined;
    if (!shorthand && !isValueReferencePosition(n)) return false;
    const symbol = shorthand
      ? checker.getShorthandAssignmentValueSymbol(shorthand)
      : checker.getSymbolAtLocation(n);
    if (!symbol) return false;
    return (
      generatedScopesOf(ctx).binds(n, symbol) ||
      isComparedWithUnknown(ctx, n) ||
      !isDeclaredAsTyped(ctx, symbol)
    );
  }
  if (ts.isPropertyAccessExpression(n)) {
    const symbol = checker.getSymbolAtLocation(n);
    if (symbol && !isDeclaredAsTyped(ctx, symbol)) return true;
    if (readsPastMatch(ctx, n)) return false;
  } else if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
    if (isMacroChain(ctx, n) || !isReturnTyped(ctx, checker.getResolvedSignature(n)?.declaration))
      return true;
    // Which overload, or what type argument, an `any` for `u.id` can't tell.
    const decides = isOverloaded(checker, n) || isInferred(ctx, n);
    if (decides && n.arguments?.some((a) => !isTypedAsWritten(ctx, a))) return true;
  } else if (ts.isBinaryExpression(n)) {
    if (startsArithmetic(n) && isReplacedOperator(ctx, n)) return true;
  } else if (ts.isPrefixUnaryExpression(n) && isReplacedUnary(ctx, n)) {
    return true;
  } else if (ts.isSpreadAssignment(n) && hasMistypedProperty(ctx, n.expression)) {
    return true;
  }
  return ts.forEachChild(n, (c) => isMistyped(ctx, c)) === true;
}

function isOverloaded(checker: ts.TypeChecker, e: ts.CallExpression | ts.NewExpression): boolean {
  const type = checker.getTypeAtLocation(e.expression);
  const signatures = ts.isNewExpression(e)
    ? type.getConstructSignatures()
    : type.getCallSignatures();
  return signatures.length > 1;
}

/** Undefined for what can't be written from its parts. */
function typeNodeAt(
  ctx: MacroContextImpl,
  e: ts.Expression,
  source: ts.Expression | undefined,
  site: Site
): ts.TypeNode | undefined {
  const { location, wanted, narrowed } = site;
  const f = ctx.factory;
  const checker = ctx.typeChecker;
  const recur: Recur = (x, from, at) => typeNodeAt(ctx, x, from, { ...site, ...at });
  const any = (): ts.TypeNode => f.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword);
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
  const union = (written: ReadonlyArray<ts.TypeNode | undefined>): ts.TypeNode | undefined => {
    if (!written.every((p) => p !== undefined)) return undefined;
    // `number | number`: one keyword once.
    const kinds = new Set<ts.SyntaxKind>();
    const parts = (written as readonly ts.TypeNode[]).filter((p) => {
      if (!ts.isToken(p)) return true;
      if (kinds.has(p.kind)) return false;
      kinds.add(p.kind);
      return true;
    });
    if (parts.length === 1) return parts[0];
    // TypeScript gives `c ? { a } : { a, b }` a `b?: undefined` in the first.
    const shapes = new Set(parts.map(shapeOf).filter((shape) => shape !== ""));
    return shapes.size > 1 ? any() : f.createUnionTypeNode(parts);
  };

  const declared = assertedType(e);
  if (declared) return cloneTypeNode(declared);
  if (ts.isParenthesizedExpression(e) || ts.isSatisfiesExpression(e)) {
    return recur(e.expression, source);
  }
  if (ts.isAsExpression(e) || ts.isTypeAssertionExpression(e)) {
    return ts.isConstTypeReference(e.type) ? undefined : withMarkedQueries(ctx, e.type);
  }
  for (const written of [source, e]) {
    if (!written || !isProgramNode(written)) continue;
    const depends = dependsOnContext(ctx, written, wanted);
    if ((depends && isComposite(written)) || !isTypedAsWritten(ctx, written)) continue;
    return depends && !isLiteral(ctx, written)
      ? (withParameterTypes(ctx, written, wanted) ?? any())
      : writtenType(ctx, written, written, wanted);
  }
  if (source && ts.isBinaryExpression(source) && isProgramNode(source)) {
    const type = rewrittenOperatorType(ctx, source);
    if (type) return declaredTypeNodeAt(erasureSite(ctx), type, source);
  }
  const root = rootNameOf(e);
  if (narrowed.has(root ? root.text : readsThis(e) ? "this" : "")) return any();
  if (source && isProgramNode(source) && isReadThroughName(source) && !isOfBoundName(ctx, source)) {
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
  const named = [source, e, site.shorthand].find((n) => n && isProgramNode(n));
  const isPredicate = (call: ts.CallExpression): boolean => {
    const signature = isProgramNode(call) && checker.getResolvedSignature(call);
    if (!signature || !signature.declaration) return true;
    return checker.getTypePredicateOfSignature(signature) !== undefined;
  };
  if (isWiderInTypeof(ctx.typeChecker, withoutNonNull(e), location, isPredicate)) return any();
  if (ts.isNonNullExpression(e)) {
    const inner = entityNameOf(f, withoutParentheses(e.expression));
    return inner && utility("NonNullable", queryOf(ctx, inner, named));
  }
  if (ts.isAwaitExpression(e)) {
    const inner = recur(
      e.expression,
      from(ts.isAwaitExpression, (n) => n.expression)
    );
    return inner && utility("Awaited", inner);
  }
  if (hasMissingMember(ctx, e)) return any();
  // `typeof row.email`, not `(typeof row)["email"]`: what a check around the
  // constructor call narrowed is in the first only. `row[0]` and `row!.email`
  // have no such form, so their types aren't written.
  const name = entityNameOf(f, e);
  const isUndefined = name && ts.isIdentifier(name) && name.text === "undefined";
  if (isUndefined || e.kind === ts.SyntaxKind.NullKeyword) {
    // TypeScript widens both to `any` without strictNullChecks.
    if (!isStrictNull(ctx)) return any();
    return isUndefined
      ? keyword(ts.SyntaxKind.UndefinedKeyword)
      : f.createLiteralTypeNode(f.createNull());
  }
  if (name) {
    // `typeof k` is `"a"` for a `const k = "a"`, which is inferred as `string`.
    const isWidened = source && isProgramNode(source) && isLiteral(ctx, source);
    return isWidened ? any() : queryOf(ctx, name, named);
  }
  if (ts.isTemplateExpression(e)) {
    // `a${string}`, where that is wanted.
    const asWritten = wantsLiteral(ctx, wanted, ts.TypeFlags.StringLike);
    return asWritten ? any() : keyword(ts.SyntaxKind.StringKeyword);
  }
  const literal = literalKindOf(e);
  if (literal) {
    const asWritten = wantsLiteral(ctx, wanted, literal.like);
    if (asWritten === "maybe") return any();
    return asWritten
      ? f.createLiteralTypeNode(cloneNodeDeep(e) as ts.LiteralTypeNode["literal"])
      : keyword(literal.keyword);
  }
  if (ts.isConditionalExpression(e)) {
    const inBranch = { narrowed: narrowedBy(e.condition, narrowed) };
    return union([
      recur(
        e.whenTrue,
        from(ts.isConditionalExpression, (n) => n.whenTrue),
        inBranch
      ),
      recur(
        e.whenFalse,
        from(ts.isConditionalExpression, (n) => n.whenFalse),
        inBranch
      ),
    ]);
  }
  if (ts.isArrayLiteralExpression(e)) {
    const spreads = e.elements.filter(ts.isSpreadElement);
    // `[...pair]` is a tuple or an array, as `pair` is.
    if (spreads.some((x) => !isTypedAsWritten(ctx, x.expression))) return any();
    if (e.elements.length === 0 || spreads.length > 0) return undefined;
    const asTuple = wantsTuple(ctx, wanted);
    if (asTuple === "maybe") return any();
    const elements = e.elements.map(
      (x, i) =>
        recur(
          x,
          from(ts.isArrayLiteralExpression, (n) => n.elements[i]),
          { wanted: wantedElement(ctx, wanted, i) }
        ) ??
        typeInSource(
          ctx,
          from(ts.isArrayLiteralExpression, (n) => n.elements[i]),
          wantedElement(ctx, wanted, i)
        )
    );
    if (asTuple) return f.createTupleTypeNode(elements);
    const element = union(elements);
    return element && f.createArrayTypeNode(f.createParenthesizedType(element));
  }
  if (ts.isObjectLiteralExpression(e)) return ofObjectLiteral(ctx, e, source, recur, site);
  // `match(s).case(…).then(2).else(1)`: what its arms give, as for `c ? 2 : 1`.
  const arms =
    source && ts.isCallExpression(source) && isProgramNode(source) && isMacroChain(ctx, source)
      ? armsOfChain(source)
      : undefined;
  if (arms) return union(arms.map((arm) => typeInSource(ctx, arm, wanted)));
  if (ts.isCallExpression(e)) return ofCall(ctx, e, location);
  if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) {
    return keyword(ts.SyntaxKind.BooleanKeyword);
  }
  if (ts.isPrefixUnaryExpression(e) || ts.isBinaryExpression(e)) {
    if (site.operators >= MAX_OPERATORS) return any();
    return ofOperator(ctx, e, source, recur, union, utility, site);
  }
  return undefined;
}

function isStrictNull(ctx: MacroContextImpl): boolean {
  const { strict, strictNullChecks = strict } = ctx.program.getCompilerOptions();
  return strictNullChecks === true;
}

/**
 * Is the name that `e` reads through (`u` in `u.f().x`) one a macro binds, or
 * narrowed by one?
 */
function isOfBoundName(ctx: MacroContextImpl, e: ts.Expression): boolean {
  const root = rootNameOf(e);
  if (!root) return readsThis(e) && !!firstOfThis(e) && isComparedWithUnknown(ctx, firstOfThis(e)!);
  const symbol = ctx.typeChecker.getSymbolAtLocation(root);
  return generatedScopesOf(ctx).binds(root, symbol) || isComparedWithUnknown(ctx, root);
}

/** `this.cur` in `this.cur.id`. */
function firstOfThis(e: ts.Expression): ts.PropertyAccessExpression | undefined {
  let first: ts.PropertyAccessExpression | undefined;
  for (let x = e; "expression" in x; x = x.expression as ts.Expression) {
    if (ts.isPropertyAccessExpression(x)) first = x;
  }
  return first?.expression.kind === ts.SyntaxKind.ThisKeyword ? first : undefined;
}

/** Can a type parameter be in scope at `n`? A conditional type on one is never resolved. */
function isInGeneric(n: ts.Node): boolean {
  for (let p: ts.Node | undefined = n; p; p = p.parent) {
    if ((ts.isFunctionLike(p) || ts.isClassLike(p)) && p.typeParameters?.length) return true;
  }
  return false;
}

/** The property names in an object type, at every depth; `""` for another type. */
function shapeOf(type: ts.TypeNode): string {
  if (ts.isParenthesizedTypeNode(type)) return shapeOf(type.type);
  const all = (parts: readonly ts.TypeNode[]): string => {
    const shapes = parts.map(shapeOf);
    return shapes.some((shape) => shape !== "") ? `[${shapes.join()}]` : "";
  };
  if (ts.isArrayTypeNode(type)) return all([type.elementType]);
  if (ts.isTupleTypeNode(type)) return all(type.elements);
  if (ts.isUnionTypeNode(type)) return all(type.types);
  if (!ts.isTypeLiteralNode(type)) return "";
  const members = type.members.map((m) => {
    const name = m.name && (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name)) && m.name.text;
    const of = ts.isPropertySignature(m) && m.type ? shapeOf(m.type) : "";
    return `${JSON.stringify(name)}${m.questionToken ? "?" : ""}:${of}`;
  });
  return `{${members.sort().join()}}`;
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

function isFunction(e: ts.Expression): boolean {
  return ts.isArrowFunction(e) || ts.isFunctionExpression(e);
}

/** The parts of `e` that give its value. */
function valuesOf(e: ts.Expression): readonly ts.Expression[] {
  e = withoutParentheses(e);
  if (ts.isConditionalExpression(e)) return [e.whenTrue, e.whenFalse];
  if (isLogical(e)) return [e.left, e.right];
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.CommaToken) {
    return [e.right];
  }
  if (ts.isArrayLiteralExpression(e)) return e.elements;
  if (ts.isSpreadElement(e) || ts.isAwaitExpression(e) || ts.isNonNullExpression(e)) {
    return [e.expression];
  }
  return ts.isObjectLiteralExpression(e)
    ? e.properties.flatMap((p) =>
        ts.isPropertyAssignment(p) ? p.initializer : ts.isSpreadAssignment(p) ? p.expression : []
      )
    : [];
}

function hasUntypedParameter(fn: ts.SignatureDeclaration): boolean {
  return fn.parameters.some((p) => !p.type);
}

/** Is there a function in `e` whose parameters have the types its context gives? */
export function takesParameterTypes(e: ts.Expression): boolean {
  e = withoutParentheses(e);
  if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return hasUntypedParameter(e);
  return (
    (ts.isObjectLiteralExpression(e) &&
      e.properties.some((p) => ts.isMethodDeclaration(p) && hasUntypedParameter(p))) ||
    valuesOf(e).some(takesParameterTypes)
  );
}

/**
 * Is there something in `e` that its context completes, whatever it wants: a
 * callback's parameters, or a type argument that nothing in the call gives
 * (`new Set()`, `empty()`)?
 */
function isOpen(ctx: MacroContextImpl, e: ts.Expression): boolean {
  e = withoutParentheses(e);
  if (takesParameterTypes(e)) return true;
  if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return isOpenFunction(ctx, e);
  if (
    ts.isObjectLiteralExpression(e) &&
    e.properties.some((p) => ts.isMethodDeclaration(p) && isOpenFunction(ctx, p))
  ) {
    return true;
  }
  if (!ts.isCallExpression(e) && !ts.isNewExpression(e)) {
    return valuesOf(e).some((x) => isOpen(ctx, x));
  }
  if (!isProgramNode(e) || !isInferred(ctx, e)) return false;
  const args = e.arguments ?? [];
  const generic = genericOf(ctx, e);
  if (!generic) return true;
  const given = new Set<ts.Symbol>();
  const collect = (n: ts.Node): void => {
    const symbol = ts.isIdentifier(n) ? ctx.typeChecker.getSymbolAtLocation(n) : undefined;
    if (symbol) given.add(symbol);
    ts.forEachChild(n, collect);
  };
  const parameters = generic.signature?.parameters.filter((p) => p.name.getText() !== "this") ?? [];
  for (const [i, p] of parameters.entries()) if (p.type && i < args.length) collect(p.type);
  const isGiven = (t: ts.TypeParameterDeclaration): boolean => {
    const symbol = ctx.typeChecker.getSymbolAtLocation(t.name);
    return !!symbol && given.has(symbol);
  };
  return (
    !generic.typeParameters.every(isGiven) || args.some((a) => !isFunction(a) && isOpen(ctx, a))
  );
}

function isOpenFunction(ctx: MacroContextImpl, fn: ts.FunctionLikeDeclaration): boolean {
  if (hasUntypedParameter(fn)) return true;
  if (fn.type || !fn.body) return false;
  if (!ts.isBlock(fn.body)) return isOpen(ctx, fn.body);
  const visit = (n: ts.Node): boolean =>
    ts.isReturnStatement(n)
      ? !!n.expression && isOpen(ctx, n.expression)
      : !ts.isFunctionLike(n) && ts.forEachChild(n, visit) === true;
  return visit(fn.body);
}

/** A call that infers type arguments. */
function isInferred(ctx: MacroContextImpl, e: ts.CallExpression | ts.NewExpression): boolean {
  if (e.typeArguments || !isProgramNode(e)) return false;
  const generic = genericOf(ctx, e);
  return !generic || generic.typeParameters.length > 0;
}

/** What a call's type arguments are for; undefined where it isn't known. */
function genericOf(
  ctx: MacroContextImpl,
  e: ts.CallExpression | ts.NewExpression
):
  | {
      signature?: ts.SignatureDeclaration;
      typeParameters: readonly ts.TypeParameterDeclaration[];
    }
  | undefined {
  const checker = ctx.typeChecker;
  const signature = checker.getResolvedSignature(e)?.declaration;
  if (signature && ts.isJSDocSignature(signature)) return undefined;
  if (signature && !ts.isConstructorDeclaration(signature)) {
    return { signature, typeParameters: signature.typeParameters ?? [] };
  }
  if (ts.isCallExpression(e)) return { typeParameters: [] };
  // `class C<T> { constructor(t: T) }`, or a class without a constructor.
  const type = checker.getTypeAtLocation(e);
  const owner = signature?.parent ?? type.symbol?.declarations?.find(ts.isClassLike);
  return owner && ts.isClassLike(owner)
    ? { signature, typeParameters: owner.typeParameters ?? [] }
    : undefined;
}

/**
 * `typeof name`, for the source's `e`. Marked where the user's program declares
 * the name (or it is `this`), which a declaration file can see too: there it
 * means the name as declared. Not for a name a macro binds, by the identity of
 * its declaration.
 */
function queryOf(
  ctx: MacroContextImpl,
  name: ts.EntityName,
  e: ts.Expression | undefined
): ts.TypeQueryNode {
  const query = ctx.factory.createTypeQueryNode(name);
  const root = e && rootNameOf(e);
  if (root) {
    const symbol = ts.isShorthandPropertyAssignment(root.parent)
      ? ctx.typeChecker.getShorthandAssignmentValueSymbol(root.parent)
      : ctx.typeChecker.getSymbolAtLocation(root);
    if (generatedScopesOf(ctx).binds(root, symbol)) return query;
  }
  return markNarrowableQuery(query);
}

/**
 * A copy of a type the source has (`{ ...s, n } as typeof s`), its queries of
 * a name that is narrowed there marked, as `queryOf` marks those it makes.
 */
function withMarkedQueries(ctx: MacroContextImpl, type: ts.TypeNode): ts.TypeNode {
  const checker = ctx.typeChecker;
  const isNarrowed = (query: ts.TypeQueryNode): boolean => {
    if (!isProgramNode(query)) return true;
    // `s.n`, then `s`: a narrowed `s` can have an `n` that it isn't declared with.
    let name: ts.EntityName = query.exprName;
    for (; ; name = name.left) {
      let symbol = checker.getSymbolAtLocation(name);
      if (ts.isIdentifier(name)) {
        if (name.text === "this") return true;
        if (generatedScopesOf(ctx).binds(name, symbol)) return false;
        if (matchesOn(checker, name).length > 0 || isComparedWithUnknown(ctx, name)) return true;
      }
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      if (!symbol) return true;
      const declared = checker.getTypeOfSymbol(symbol);
      if (!checker.isTypeAssignableTo(declared, checker.getTypeAtLocation(name))) return true;
      if (ts.isIdentifier(name)) return false;
    }
  };
  const visit = (n: ts.Node): ts.Node => {
    if (!ts.isTypeQueryNode(n)) return ts.visitEachChild(n, visit, undefined);
    const query = cloneNodeDeep(n);
    return isNarrowed(n) ? markNarrowableQuery(query) : query;
  };
  return cloneTypeNode(ts.visitNode(type, visit) as ts.TypeNode);
}

/**
 * `type` with no marked query (see `queryOf`) under a member of an object
 * type: `{ w: number } & Record<"s", typeof s>` for `{ w: number; s: typeof s }`.
 * TypeScript copies the annotation of a member into a declaration file as it is
 * written, and writes out a type argument. In a member, `typeof this.x` would
 * also be the object type's own `this`.
 */
function withoutQueriesInMembers(
  ctx: MacroContextImpl,
  type: ts.TypeNode,
  location: ts.Node
): ts.TypeNode {
  if (!hasNarrowableQuery(type)) return type;
  const f = ctx.factory;
  const isStandard = (name: string): boolean =>
    isStandardType(ctx.program, ctx.typeChecker, name, location);
  const record = (m: ts.PropertySignature): ts.TypeNode | undefined => {
    const name = ts.isComputedPropertyName(m.name) ? m.name.expression : m.name;
    if (!ts.isIdentifier(m.name) && !ts.isStringLiteral(name) && !ts.isNumericLiteral(name)) {
      return undefined;
    }
    const isReadonly = m.modifiers?.some((k) => k.kind === ts.SyntaxKind.ReadonlyKeyword);
    const needed = ["Record", m.questionToken && "Partial", isReadonly && "Readonly"];
    if (!needed.every((n) => !n || isStandard(n))) return undefined;
    const text = (name as ts.Identifier | ts.StringLiteral | ts.NumericLiteral).text;
    const key = ts.isNumericLiteral(name)
      ? f.createNumericLiteral(text)
      : f.createStringLiteral(text);
    let of = f.createTypeReferenceNode("Record", [f.createLiteralTypeNode(key), m.type!]);
    if (m.questionToken) of = f.createTypeReferenceNode("Partial", [of]);
    return isReadonly ? f.createTypeReferenceNode("Readonly", [of]) : of;
  };
  const visit = (n: ts.Node): ts.Node => {
    const inner = ts.visitEachChild(n, visit, undefined);
    if (!ts.isTypeLiteralNode(inner)) return inner;
    const records: ts.TypeNode[] = [];
    const members: ts.TypeElement[] = [];
    for (const m of inner.members) {
      if (!ts.isPropertySignature(m) || !m.type || !hasNarrowableQuery(m.type)) {
        members.push(m);
        continue;
      }
      const of = record(m);
      const any = f.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword);
      if (of) records.push(of);
      else members.push(f.createPropertySignature(m.modifiers, m.name, m.questionToken, any));
    }
    if (records.length === 0) return f.createTypeLiteralNode(members);
    if (members.length > 0) records.unshift(f.createTypeLiteralNode(members));
    return records.length === 1 ? records[0] : f.createIntersectionTypeNode(records);
  };
  return visit(type) as ts.TypeNode;
}

/** `u` in `u.name`, `u!.xs[0]`, `u.f()`. */
function rootNameOf(e: ts.Expression): ts.Identifier | undefined {
  e = rootOf(e);
  return ts.isIdentifier(e) ? e : undefined;
}

function readsThis(e: ts.Expression): boolean {
  return rootOf(e).kind === ts.SyntaxKind.ThisKeyword;
}

function rootOf(e: ts.Expression): ts.Expression {
  while (
    ts.isPropertyAccessExpression(e) ||
    ts.isElementAccessExpression(e) ||
    ts.isCallExpression(e) ||
    ts.isNonNullExpression(e) ||
    ts.isParenthesizedExpression(e)
  ) {
    e = e.expression;
  }
  return e;
}

/**
 * `around`, and the names that the test `condition` may narrow. By their text:
 * within one expression a name is one variable, or an inner function's own,
 * which only makes the answer `any` once too often.
 */
function narrowedBy(
  condition: ts.Expression,
  around: ReadonlySet<string> = NONE
): ReadonlySet<string> {
  const names = new Set(around);
  const visit = (n: ts.Node): void => {
    if (ts.isIdentifier(n)) names.add(n.text);
    else if (n.kind === ts.SyntaxKind.ThisKeyword) names.add("this");
    else if (!(ts.isBinaryExpression(n) && comparesOnly(n))) ts.forEachChild(n, visit);
  };
  visit(condition);
  return names;
}

/** `n > 3`, `n % 2`: says nothing of the type, but for a `?.` in it. */
function comparesOnly(e: ts.BinaryExpression): boolean {
  const op = e.operatorToken.kind;
  const relational =
    op >= ts.SyntaxKind.LessThanToken && op <= ts.SyntaxKind.GreaterThanEqualsToken;
  const chained = (n: ts.Node): boolean =>
    ts.isOptionalChain(n) ||
    (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) ||
    ts.forEachChild(n, chained) === true;
  return (relational || isArithmetic(op)) && !chained(e);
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

/**
 * May `part` have another type in the expanded program, for being wanted as
 * `wanted` there, than the source's checker gives it?
 */
export function dependsOnContext(
  ctx: MacroContextImpl,
  part: ts.Expression | Method,
  wanted: Wanted
): boolean {
  if (!hasContext(wanted)) return false;
  if (!ts.isExpression(part)) {
    return shapesLiterals(ctx, wanted) || isOpenFunction(ctx, part);
  }
  return (shapesLiterals(ctx, wanted) && holdsLiteral(ctx, part)) || isOpen(ctx, part);
}

/** Is there anything in `e` whose type can depend on its context? */
export function mayDependOnContext(ctx: MacroContextImpl, e: ts.Expression): boolean {
  return holdsLiteral(ctx, e) || isOpen(ctx, e);
}

/** Is a literal, an array or a function that may return one in `e`? */
function holdsLiteral(ctx: MacroContextImpl, e: ts.Expression): boolean {
  e = withoutParentheses(e);
  if (ts.isConditionalExpression(e)) {
    return holdsLiteral(ctx, e.whenTrue) || holdsLiteral(ctx, e.whenFalse);
  }
  if (isLogical(e)) return holdsLiteral(ctx, e.left) || holdsLiteral(ctx, e.right);
  if (ts.isArrayLiteralExpression(e) || ts.isTemplateExpression(e)) return true;
  if (isFunction(e)) return true;
  if (ts.isAwaitExpression(e) || ts.isNonNullExpression(e)) return holdsLiteral(ctx, e.expression);
  if (ts.isCallExpression(e) || ts.isNewExpression(e)) {
    return isInferred(ctx, e) && !!e.arguments?.some((a) => holdsLiteral(ctx, a));
  }
  if (ts.isObjectLiteralExpression(e)) {
    return e.properties.some((p) =>
      ts.isPropertyAssignment(p)
        ? holdsLiteral(ctx, p.initializer)
        : ts.isShorthandPropertyAssignment(p)
          ? isLiteral(ctx, p.name)
          : !ts.isSpreadAssignment(p)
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
  if (e.kind === ts.SyntaxKind.ThisKeyword) return f.createIdentifier("this");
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
  const checker = ctx.typeChecker;
  // Without strictNullChecks the checker's `[]` is `undefined[]` and its
  // `null` is `null`, which inferring the constructor's type argument widens
  // to `any[]` and `any`.
  const shown = checker.getTypeAtLocation(e);
  const isStrict = isStrictNull(ctx);
  const type = isStrict ? shown : checker.getWidenedType(shown);
  const nullish = ts.TypeFlags.Null | ts.TypeFlags.Undefined;
  if (type.flags & (isStrict ? ts.TypeFlags.Any : ts.TypeFlags.Any | nullish)) {
    return ctx.factory.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword);
  }
  const asWritten = isLiteral(ctx, e) ? wantsLiteral(ctx, wanted, likeOf(type)) : true;
  if (asWritten === "maybe") return ctx.factory.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword);
  const inferred = asWritten ? type : checker.getBaseTypeOfLiteralType(type);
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
    const isAlias = symbol && symbol.flags & ts.SymbolFlags.Alias;
    const d = (isAlias ? ctx.typeChecker.getAliasedSymbol(symbol) : symbol)?.valueDeclaration;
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

/** Too long to write once more for each operator around it: `Box(Box(a + b).value + c)`. */
function isLarge(type: ts.TypeNode): boolean {
  let left = 200;
  const visit = (n: ts.Node): boolean => --left < 0 || ts.forEachChild(n, visit) === true;
  return visit(type);
}

/** For `key` of a type `K extends string`: an operator's result goes by the `string`. */
function constraintKeyword(
  ctx: MacroContextImpl,
  e: ts.Expression | undefined
): ts.TypeNode | undefined {
  if (!e || !isProgramNode(e) || !isTypedAsWritten(ctx, e)) return undefined;
  const type = ctx.typeChecker.getTypeAtLocation(e);
  if (!(type.flags & ts.TypeFlags.Instantiable)) return undefined;
  const constraint = ctx.typeChecker.getBaseConstraintOfType(type);
  if (!constraint) return undefined;
  const all = (flags: ts.TypeFlags): boolean =>
    (constraint.isUnion() ? constraint.types : [constraint]).every((t) => t.flags & flags);
  const { NumberKeyword, StringKeyword, BigIntKeyword } = ts.SyntaxKind;
  const kind = all(ts.TypeFlags.NumberLike)
    ? NumberKeyword
    : all(ts.TypeFlags.StringLike)
      ? StringKeyword
      : all(ts.TypeFlags.BigIntLike)
        ? BigIntKeyword
        : undefined;
  return kind && ctx.factory.createKeywordTypeNode(kind);
}

/** The type of an operator that no typeclass replaced. */
function ofOperator(
  ctx: MacroContextImpl,
  e: ts.PrefixUnaryExpression | ts.BinaryExpression,
  source: ts.Expression | undefined,
  recur: Recur,
  union: (parts: ReadonlyArray<ts.TypeNode | undefined>) => ts.TypeNode | undefined,
  utility: Utility,
  site: Site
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
    if (isLogical(e)) return ofLogical(ctx, e, source, recur, union, utility, site);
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
      const type =
        constraintKeyword(ctx, written) ?? recur(x, written, { operators: site.operators + 1 });
      if (type && isLarge(type)) return f.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword);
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
  if (some.length > 0 && isInGeneric(site.location)) return keyword(AnyKeyword);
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
 * `a ?? b` has what `a` is when it isn't null, and `b`; `a || b` what `a` is
 * when it is truthy, and `b`. A chain of one operator is taken at once.
 * `a && b` is mostly a test of what `b` reads, so it isn't written.
 */
function ofLogical(
  ctx: MacroContextImpl,
  e: ts.BinaryExpression,
  source: ts.Expression | undefined,
  recur: Recur,
  union: (parts: ReadonlyArray<ts.TypeNode | undefined>) => ts.TypeNode | undefined,
  utility: Utility,
  site: Site
): ts.TypeNode | undefined {
  const f = ctx.factory;
  const op = e.operatorToken.kind;
  if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
    return f.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword);
  }
  const operands: Array<{ e: ts.Expression; source: ts.Expression | undefined }> = [];
  let left: ts.Expression = e;
  let from = source && withoutParentheses(source);
  for (; ts.isBinaryExpression(left) && left.operatorToken.kind === op; ) {
    operands.unshift({ e: left.right, source: rightOf(from) });
    from = leftOf(from);
    left = withoutParentheses(left.left);
  }
  operands.unshift({ e: left, source: from });
  const isNullish = op === ts.SyntaxKind.QuestionQuestionToken;
  const { target = ts.ScriptTarget.ES5 } = ctx.program.getCompilerOptions();
  /** What makes `??` or `||` give its right side. */
  const passed = (): ts.TypeNode =>
    f.createUnionTypeNode([
      f.createLiteralTypeNode(f.createNull()),
      f.createKeywordTypeNode(ts.SyntaxKind.UndefinedKeyword),
      ...(isNullish
        ? []
        : [
            f.createLiteralTypeNode(f.createFalse()),
            f.createLiteralTypeNode(f.createNumericLiteral(0)),
            f.createLiteralTypeNode(f.createStringLiteral("")),
            ...(target >= ts.ScriptTarget.ES2020
              ? [f.createLiteralTypeNode(f.createBigIntLiteral("0n"))]
              : []),
          ]),
    ]);
  let { narrowed } = site;
  let type: ts.TypeNode | undefined;
  for (const operand of operands) {
    const right = recur(operand.e, operand.source, { narrowed, operators: site.operators + 1 });
    if (!right) return undefined;
    narrowed = narrowedBy(operand.e, narrowed);
    if (!type) {
      type = right;
      continue;
    }
    const kept = isNullish ? utility("NonNullable", type) : utility("Exclude", type, passed());
    const either = kept && union([kept, right]);
    // `tags ?? null` is `tags` when that is never null, without the `null`:
    // `[Extract<null | undefined, T>] extends [never] ? T : either`.
    const passes = utility("Extract", passed(), type);
    if (!either || !passes) return undefined;
    if (either.kind === ts.SyntaxKind.AnyKeyword || isInGeneric(site.location) || isLarge(type)) {
      return f.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword);
    }
    type = isStrictNull(ctx)
      ? f.createParenthesizedType(
          f.createConditionalTypeNode(
            f.createTupleTypeNode([passes]),
            f.createTupleTypeNode([f.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword)]),
            type,
            either
          )
        )
      : either;
  }
  return type;
}

function leftOf(e: ts.Expression | undefined): ts.Expression | undefined {
  return e && ts.isBinaryExpression(e) ? withoutParentheses(e.left) : undefined;
}

function rightOf(e: ts.Expression | undefined): ts.Expression | undefined {
  return e && ts.isBinaryExpression(e) ? withoutParentheses(e.right) : undefined;
}

function withoutNonNull(e: ts.Expression): ts.Expression {
  while (ts.isNonNullExpression(e) || ts.isParenthesizedExpression(e)) e = e.expression;
  return e;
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
  { wanted }: Site
): ts.TypeNode | undefined {
  const f = ctx.factory;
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
    const written =
      source && ts.isObjectLiteralExpression(source) ? source.properties[i] : undefined;
    // A part whose type can't be written doesn't cost the others theirs.
    let value: ts.TypeNode;
    if (ts.isShorthandPropertyAssignment(p)) {
      value = ofShorthand(ctx, p, as, recur);
    } else if (ts.isPropertyAssignment(p)) {
      const from = written && ts.isPropertyAssignment(written) ? written.initializer : undefined;
      value = recur(p.initializer, from, { wanted: as }) ?? typeInSource(ctx, from, as);
    } else {
      const from = written && ts.isObjectLiteralElement(written) ? written : undefined;
      value = typeInSource(
        ctx,
        from && (ts.isMethodDeclaration(from) || ts.isAccessor(from)) ? from : undefined,
        as
      );
    }
    members.set(
      name.text,
      f.createPropertySignature(undefined, cloneNodeDeep(name), undefined, value)
    );
  }
  return f.createTypeLiteralNode([...members.values()]);
}

function ofShorthand(
  ctx: MacroContextImpl,
  p: ts.ShorthandPropertyAssignment,
  wanted: Wanted,
  recur: Recur
): ts.TypeNode {
  const value =
    isProgramNode(p) && isTypedAsWritten(ctx, p)
      ? writtenType(ctx, p.name, p, wanted)
      : recur(ctx.factory.createIdentifier(p.name.text), undefined, {
          wanted,
          shorthand: p.name,
        });
  return value ?? ctx.factory.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword);
}

/** The members `...e` adds, when `e` is one object type the source's checker has right. */
function spreadMembers(
  ctx: MacroContextImpl,
  e: ts.Expression
): Map<string, ts.PropertySignature> | undefined {
  if (!isProgramNode(e) || !isTypedAsWritten(ctx, e)) return undefined;
  const { typeChecker: checker, factory: f } = ctx;
  const type = checker.getTypeAtLocation(e);
  // Of a `Partial<T>` the checker shows only what `T`'s constraint has.
  if (
    !(type.flags & ts.TypeFlags.Object) ||
    (type as ts.ObjectType).objectFlags & ts.ObjectFlags.Mapped ||
    checker.getIndexInfosOfType(type).length > 0
  ) {
    return undefined;
  }
  const members = new Map<string, ts.PropertySignature>();
  for (const p of checker.getPropertiesOfType(type)) {
    // As TypeScript's spread: a class's methods, accessors and private or
    // protected members are not its instances' own, so not in the spread.
    const inClass = p.declarations?.some((d) => ts.isClassLike(d.parent)) === true;
    const isHidden =
      p.declarations?.some(
        (d) =>
          ts.getCombinedModifierFlags(d) &
            (ts.ModifierFlags.Private | ts.ModifierFlags.Protected) ||
          ((ts.isPropertyDeclaration(d) || ts.isMethodDeclaration(d) || ts.isAccessor(d)) &&
            ts.isPrivateIdentifier(d.name))
      ) === true;
    const isMember = (p.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Accessor)) !== 0;
    if (isHidden || (inClass && isMember)) continue;
    if (p.flags & ts.SymbolFlags.Method || p.name.startsWith("__")) return undefined;
    // `(typeof i)["tag"]`, for a field whose type differs after expansion.
    const name = isDeclaredAsTyped(ctx, p) ? undefined : entityNameOf(f, e);
    const node = isDeclaredAsTyped(ctx, p)
      ? declaredTypeNodeAt(erasureSite(ctx), checker.getTypeOfSymbolAtLocation(p, e), e)
      : name &&
        f.createIndexedAccessTypeNode(
          queryOf(ctx, name, e),
          f.createLiteralTypeNode(f.createStringLiteral(p.name))
        );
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
