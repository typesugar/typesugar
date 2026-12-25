/**
 * The type an expression will have once typesugar has rewritten the calls in
 * it, where TypeScript has none: `[1, 2].mapAll(f)` is an error to the checker
 * when `mapAll` is an extension, and so is all that is built on it
 * (`.filter(g)`, `[0]`, `const xs = [1, 2].mapAll(f)`).
 *
 * One walk, shared by the transformer (which must type a receiver to know what
 * `.method()` on it is) and `check`'s unused-import rule (`extensionImportUses`,
 * which must agree with it on which imports the output calls). Each says in
 * {@link SugaredTypeHost.rewrittenCallType} which calls are rewritten.
 *
 * Only nodes of the program reach the checker (CLAUDE.md), and what is read are
 * declarations as written, no registry.
 */

import * as ts from "typescript";
import { acceptsArgumentCount, eraseGenericReturnType, isSyntheticNode } from "@typesugar/core";

/** A call of a member: `receiver.method(...)`. */
export type MethodCall = ts.CallExpression & { readonly expression: ts.PropertyAccessExpression };

export interface SugaredTypeHost {
  checker: ts.TypeChecker;
  options: ts.CompilerOptions | undefined;
  /** The type that `call` has once it is rewritten, or undefined when it isn't or that can't be told. */
  rewrittenCallType(call: MethodCall, receiverType: ts.Type): ts.Type | undefined;
  /** A checker failure, made visible (CLAUDE.md). */
  warn(node: ts.Node, message: string): void;
  /** Types found, for as long as the host says they hold. */
  found: Map<ts.Expression, ts.Type>;
}

/** An expression's type, or the innermost part of it that has none. */
export type SugaredType =
  | { type: ts.Type; unknown?: undefined }
  | { type?: undefined; unknown: ts.Expression };

/** Steps from an expression to what it is built on; more is a variable built on itself. */
const MAX_STEPS = 500;

export function isMethodCall(node: ts.Node): node is MethodCall {
  return ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression);
}

/** Does the checker have a type for it that says what it is (not an error, `any` or `never`)? */
function saysWhatItIs(type: ts.Type | undefined): type is ts.Type {
  return type !== undefined && !(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Never));
}

export function sugaredType(host: SugaredTypeHost, expr: ts.Expression, steps = 0): SugaredType {
  if (steps > MAX_STEPS || isSyntheticNode(expr)) return { unknown: expr };
  const known = host.found.get(expr);
  if (known) return { type: known };
  try {
    const type = host.checker.getTypeAtLocation(expr);
    if (saysWhatItIs(type)) return { type };
    const result = typeOfParts(host, expr, (part) => sugaredType(host, part, steps + 1));
    if (result.type) host.found.set(expr, result.type);
    return result;
  } catch (error) {
    host.warn(expr, `typesugar could not find out the type of this expression (${error}).`);
    return { unknown: expr };
  }
}

function typeOfParts(
  host: SugaredTypeHost,
  expr: ts.Expression,
  typeOf: (part: ts.Expression) => SugaredType
): SugaredType {
  const { checker } = host;
  /** `expr`'s type by that of `part`, which it is built on. */
  const from = (part: ts.Expression, step: (type: ts.Type) => ts.Type | undefined): SugaredType => {
    const inner = typeOf(part);
    if (!inner.type) return inner;
    const type = step(inner.type);
    return saysWhatItIs(type) ? { type } : { unknown: expr };
  };

  if (ts.isParenthesizedExpression(expr) || ts.isSatisfiesExpression(expr)) {
    return typeOf(expr.expression);
  }
  if (ts.isNonNullExpression(expr)) {
    return from(expr.expression, (type) => checker.getNonNullableType(type));
  }
  if (ts.isAwaitExpression(expr)) {
    return from(expr.expression, (type) => checker.getAwaitedType(type));
  }
  // `a?.b.c()`: whether it is undefined is up to the whole chain.
  if (expr.flags & ts.NodeFlags.OptionalChain) return { unknown: expr };
  if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) {
    return from(expr.expression, (type) => memberType(host, expr, type));
  }
  if (isMethodCall(expr)) {
    return from(expr.expression.expression, (type) => {
      // Asked first: an extension also stands in for a member that can't be
      // called (std's `step(range, n)` for a Range, whose `step` is a number).
      const rewritten = host.rewrittenCallType(expr, type);
      if (rewritten) return rewritten;
      const method = memberType(host, expr.expression, type);
      return method && returnTypeOf(checker, expr, method);
    });
  }
  if (ts.isCallExpression(expr)) {
    return from(expr.expression, (type) => returnTypeOf(checker, expr, type));
  }
  if (ts.isIdentifier(expr)) {
    const decl = checker.getSymbolAtLocation(expr)?.valueDeclaration;
    if (
      decl &&
      ts.isVariableDeclaration(decl) &&
      ts.isIdentifier(decl.name) &&
      !decl.type &&
      decl.initializer &&
      decl.getSourceFile() === expr.getSourceFile()
    ) {
      return typeOf(decl.initializer);
    }
  }
  return { unknown: expr };
}

/** The type of the member `access` reads from a value of type `receiver`, if it declares one. */
function memberType(
  host: SugaredTypeHost,
  access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  receiver: ts.Type
): ts.Type | undefined {
  const { checker } = host;
  const type = checker.getApparentType(receiver);
  let name: string | undefined;
  let kind = ts.IndexKind.String;
  if (ts.isPropertyAccessExpression(access)) {
    name = access.name.text;
  } else {
    const key = checker.getTypeAtLocation(access.argumentExpression);
    if (key.isStringLiteral() || key.isNumberLiteral()) name = String(key.value);
    if (key.flags & ts.TypeFlags.NumberLike) kind = ts.IndexKind.Number;
    else if (!(key.flags & ts.TypeFlags.StringLike)) return undefined;
  }
  const property = name === undefined ? undefined : checker.getPropertyOfType(type, name);
  if (property) return bareParameterIsUnknown(checker.getTypeOfSymbolAtLocation(property, access));
  const element =
    checker.getIndexTypeOfType(type, kind) ?? checker.getIndexTypeOfType(type, ts.IndexKind.String);
  // It can be undefined, and there is no asking the checker for that type.
  if (host.options?.noUncheckedIndexedAccess && !isAsserted(access)) return undefined;
  return element && bareParameterIsUnknown(element);
}

/** `access!`, parentheses aside. */
function isAsserted(access: ts.Expression): boolean {
  let { parent } = access;
  while (ts.isParenthesizedExpression(parent)) parent = parent.parent;
  return ts.isNonNullExpression(parent);
}

/**
 * The return type of `call`, whose callee has the type `callee`, when all the
 * overloads it can be calling agree on one. Type parameters stay in it, as the
 * public checker API can't infer them: `U[]` still says it is an array.
 */
function returnTypeOf(
  checker: ts.TypeChecker,
  call: ts.CallExpression,
  callee: ts.Type
): ts.Type | undefined {
  const count = call.arguments.some(ts.isSpreadElement) ? undefined : call.arguments.length;
  const returned = new Set(
    callee
      .getCallSignatures()
      .filter((sig) => count === undefined || acceptsArgumentCount(sig, count))
      .filter((sig) => !lacksTypeGuard(checker, call, sig))
      .map((sig) => checker.getReturnTypeOfSignature(sig))
  );
  const [type] = returned;
  return returned.size === 1
    ? bareParameterIsUnknown(eraseGenericReturnType(checker, type))
    : undefined;
}

/**
 * Does `sig` take a type guard where `call` passes a function that is none?
 * `xs.filter(isEven)` is then the overload that returns a `T[]`, not an `S[]`.
 */
function lacksTypeGuard(
  checker: ts.TypeChecker,
  call: ts.CallExpression,
  sig: ts.Signature
): boolean {
  const isGuard = (type: ts.Type): boolean =>
    type.getCallSignatures().some((s) => checker.getTypePredicateOfSignature(s) !== undefined);
  return sig.getParameters().some((param, i) => {
    const arg = call.arguments[i];
    if (!arg || ts.isSpreadElement(arg)) return false;
    if (!isGuard(checker.getTypeOfSymbolAtLocation(param, call))) return false;
    const type = checker.getTypeAtLocation(arg);
    return type.getCallSignatures().length > 0 && !isGuard(type);
  });
}

/** `T` alone says nothing about the value: it could be anything the signature was called with. */
function bareParameterIsUnknown(type: ts.Type | undefined): ts.Type | undefined {
  return type && type.flags & ts.TypeFlags.TypeParameter ? undefined : type;
}
