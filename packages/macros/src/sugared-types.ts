/**
 * The type an expression will have once typesugar has rewritten the calls in
 * it, where TypeScript has none: `[1, 2].mapAll(f)` is an error to the checker
 * when `mapAll` is an extension, and so is all that is built on it
 * (`.filter(g)`, `[0]`, `const xs = [1, 2].mapAll(f)`).
 *
 * One walk, shared by the transformer (which must type a receiver to know what
 * `.method()` on it is) and `check`'s unused-import rule (`extensionImportUses`,
 * which must agree with it on which imports the output calls). Each says in
 * {@link SugaredTypeHost.rewrittenCall} which calls are rewritten.
 *
 * The type is what the rewrite goes by, so it has to be right: where it can't
 * be told, the value may have the method itself, and replacing that by an
 * extension would run another function without a word. So nothing is read from
 * a value declared `any`, and a type parameter that a call was made with
 * (`T | undefined`, `T[K]`), which the public checker API can't infer, is
 * unknown.
 *
 * Only nodes of the program reach the checker (CLAUDE.md), and what is read are
 * declarations as written, no registry.
 */

import * as ts from "typescript";
import {
  acceptsArgumentCount,
  assignmentTargets,
  eraseGenericReturnType,
  fitsWhenInferred,
  forEachDescendant,
  hasUnknownKeys,
  isConstVariable,
  isErrorType,
  isSyntheticNode,
  skipWrappers,
} from "@typesugar/core";
// Circular with extension-imports.ts; the binding is only used at call time.
import { isGlobalAugmentationStub } from "./extension-imports.js";

/** A call of a member: `receiver.method(...)`. */
export type MethodCall = ts.CallExpression & { readonly expression: ts.PropertyAccessExpression };

export interface SugaredTypeHost {
  checker: ts.TypeChecker;
  options: ts.CompilerOptions | undefined;
  /** What becomes of `call`, or undefined when it isn't rewritten. */
  rewrittenCall(call: MethodCall, receiverType: ts.Type): RewrittenCall | undefined;
  /** A checker failure, made visible (CLAUDE.md). */
  warn(node: ts.Node, message: string): void;
  /** Types found of expressions and variables, for as long as the host says they hold. */
  found: Map<ts.Node, KnownType>;
}

/** The type of a value, and with type parameters left in it, what it was made from. */
interface KnownType {
  type: ts.Type;
  /**
   * What those stand for. A `User` that `withId<A>(self: A): A & { id: number }`
   * was called on is in it, and all members of `User` are members of the value.
   */
  madeFrom?: readonly ts.Type[];
}

/** What a call that is rewritten returns: nothing when that can't be told. */
export type RewrittenCall = Partial<KnownType>;

/** An expression's type, or the innermost part of it that has none. */
export type SugaredType =
  | (KnownType & { unknown?: undefined; isAny?: undefined })
  /** `isAny`: what the part reads or calls is declared to be `any`. */
  | { type?: undefined; madeFrom?: undefined; unknown: ts.Expression; isAny?: boolean };

/** Steps from an expression to what it is built on; more is a variable built on itself. */
const MAX_STEPS = 500;

export function isMethodCall(node: ts.Node): node is MethodCall {
  return ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression);
}

/** Is it a type that says what the value is (not an error, `any` or `never`)? */
function saysWhatItIs(type: ts.Type): boolean {
  return !(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Never));
}

/**
 * Is a value of `type` one of a type parameter's, or a part of one? The value
 * can then have any method. `T[]` is an array, whatever `T` is.
 */
export function isUninferred(checker: ts.TypeChecker, type: ts.Type): boolean {
  return type.isUnionOrIntersection()
    ? type.types.some((part) => isUninferred(checker, part))
    : (type.flags & ts.TypeFlags.InstantiableNonPrimitive) !== 0 || hasUnknownKeys(checker, type);
}

export function sugaredType(host: SugaredTypeHost, expr: ts.Expression, steps = 0): SugaredType {
  if (steps > MAX_STEPS || isSyntheticNode(expr)) return { unknown: expr };
  const known = host.found.get(expr);
  if (known) return known;
  try {
    const type = host.checker.getTypeAtLocation(expr);
    if (saysWhatItIs(type)) return { type };
    // Declared `any`: no error, so no sugar either.
    if (type.flags & ts.TypeFlags.Any && !isErrorType(type)) return { unknown: expr };
    const result = typeOfParts(host, expr, (part) => sugaredType(host, part, steps + 1));
    if (result.type) host.found.set(expr, result);
    return result;
  } catch (error) {
    host.warn(expr, `typesugar could not find out the type of this expression (${error}).`);
    return { unknown: expr };
  }
}

/**
 * {@link sugaredType} of what `call` is called on, for a call that an extension
 * may be meant by. Unknown as well when the value may have the method itself,
 * as something it was made from has.
 */
export function sugaredReceiverType(host: SugaredTypeHost, call: MethodCall): SugaredType {
  const { expression: receiver, name } = call.expression;
  const found = sugaredType(host, receiver);
  return found.type && mayHaveOwn(host.checker, found, name.text) ? { unknown: receiver } : found;
}

function mayHaveOwn(checker: ts.TypeChecker, value: KnownType, name: string): boolean {
  const has = (type: ts.Type): boolean => {
    if (type.isUnion()) return type.types.some(has);
    const own = checker.getPropertyOfType(checker.getApparentType(type), name);
    return own !== undefined && !isGlobalAugmentationStub(own);
  };
  return !has(value.type) && (value.madeFrom ?? []).some(has);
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
    return inner.type ? known(step(inner.type)) : inner;
  };
  const known = (type: ts.Type | undefined): SugaredType => {
    if (!type) return { unknown: expr };
    if (saysWhatItIs(type) && !isUninferred(checker, type)) return { type };
    return { unknown: expr, isAny: (type.flags & ts.TypeFlags.Any) !== 0 && !isErrorType(type) };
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
    const receiver = typeOf(expr.expression.expression);
    if (!receiver.type) return receiver;
    if (mayHaveOwn(checker, receiver, expr.expression.name.text)) return { unknown: expr };
    // Asked first: an extension also stands in for a member that can't be
    // called (std's `step(range, n)` for a Range, whose `step` is a number).
    const rewritten = host.rewrittenCall(expr, receiver.type);
    if (rewritten) {
      const { type } = rewritten;
      if (!type) return { unknown: expr };
      // `p.clone()` is what `p` is.
      const madeFrom = rewritten.madeFrom ?? (type === receiver.type ? [] : undefined);
      return madeFrom ? { type, madeFrom: [...madeFrom, ...(receiver.madeFrom ?? [])] } : { type };
    }
    const method = memberType(host, expr.expression, receiver.type);
    return known(method && returnTypeOf(checker, expr, method));
  }
  if (ts.isCallExpression(expr)) {
    return from(expr.expression, (type) => returnTypeOf(checker, expr, type));
  }
  if (ts.isIdentifier(expr)) {
    const symbol = checker.getSymbolAtLocation(expr);
    const decl = symbol?.valueDeclaration;
    if (
      decl &&
      symbol.declarations?.length === 1 &&
      ts.isVariableDeclaration(decl) &&
      ts.isIdentifier(decl.name) &&
      !decl.type &&
      decl.initializer &&
      decl.getSourceFile() === expr.getSourceFile()
    ) {
      const first = typeOf(decl.initializer);
      return first.type && !keepsType(host, decl, first) ? { unknown: expr } : first;
    }
  }
  return { unknown: expr };
}

/** Is the value of the variable `decl` one like the `first` after each assignment to it? */
function keepsType(host: SugaredTypeHost, decl: ts.VariableDeclaration, first: KnownType): boolean {
  if (isConstVariable(decl) || host.found.has(decl)) return true;
  const { checker } = host;
  const kind = checker.getBaseTypeOfLiteralType(first.type);
  // As if it were: `r = r.step(2)` is of that type if `r` is.
  const found = new Map(host.found).set(decl, first);
  const fits = (value: ts.Expression): boolean => {
    const assigned = sugaredType({ ...host, found }, value).type;
    if (!assigned || assigned.flags & ts.TypeFlags.Unknown) return false;
    // A call on `null` or `undefined` fails, whatever becomes of it.
    return fitsWhenInferred(checker, checker.getNonNullableType(assigned), kind);
  };
  const isNumeric = (kind.flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.BigIntLike)) !== 0;
  const keeps = assignmentsTo(checker, decl).every(({ target, by }) => {
    if (ts.isPrefixUnaryExpression(by) || ts.isPostfixUnaryExpression(by)) return isNumeric;
    if (!ts.isBinaryExpression(by) || skipWrappers(by.left) !== target) return false;
    switch (by.operatorToken.kind) {
      case ts.SyntaxKind.EqualsToken:
      case ts.SyntaxKind.BarBarEqualsToken:
      case ts.SyntaxKind.AmpersandAmpersandEqualsToken:
      case ts.SyntaxKind.QuestionQuestionEqualsToken:
        return fits(by.right);
      case ts.SyntaxKind.PlusEqualsToken:
        return (kind.flags & ts.TypeFlags.StringLike) !== 0 || (isNumeric && fits(by.right));
      default:
        return isNumeric;
    }
  });
  if (keeps) host.found.set(decl, first);
  return keeps;
}

/** What the variable `decl` is given another value by. */
function assignmentsTo(checker: ts.TypeChecker, decl: ts.VariableDeclaration): Assignment[] {
  const sourceFile = decl.getSourceFile();
  let all = assignmentsIn.get(sourceFile);
  if (!all) {
    const byName = new Map<string, Assignment[]>();
    forEachDescendant(sourceFile, (by) => {
      for (const target of assignmentTargets(by)) {
        if (!ts.isIdentifier(target)) continue;
        const others = byName.get(target.text);
        if (others) others.push({ target, by });
        else byName.set(target.text, [{ target, by }]);
      }
    });
    assignmentsIn.set(sourceFile, (all = byName));
  }
  const named = (ts.isIdentifier(decl.name) && all.get(decl.name.text)) || [];
  return named.filter(({ target }) => {
    const symbol = ts.isShorthandPropertyAssignment(target.parent)
      ? checker.getShorthandAssignmentValueSymbol(target.parent)
      : checker.getSymbolAtLocation(target);
    return symbol?.valueDeclaration === decl;
  });
}

interface Assignment {
  target: ts.Identifier;
  /** The assignment, `++` or loop. */
  by: ts.Node;
}

/** The assignments to variables in a file as written, by the variable's name. */
const assignmentsIn = new WeakMap<ts.SourceFile, ReadonlyMap<string, Assignment[]>>();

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
  if (property) return checker.getTypeOfSymbolAtLocation(property, access);
  const element =
    checker.getIndexTypeOfType(type, kind) ?? checker.getIndexTypeOfType(type, ts.IndexKind.String);
  // It can be undefined, and there is no asking the checker for that type.
  if (host.options?.noUncheckedIndexedAccess && !isAsserted(access)) return undefined;
  return element;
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
  if (returned.size !== 1) return undefined;
  const [type] = returned;
  // `Chunks<T>` is an array, whatever `T` is.
  const erased = eraseGenericReturnType(checker, type);
  return erased && (checker.isArrayType(erased) || checker.isTupleType(erased)) ? erased : type;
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

/**
 * Has `expr` no type because of a call that is rewritten (`isRewritten`, for a
 * call whose receiver the checker does have a type for)? It is then what such a
 * call returned, or a part of it, or a parameter of a function that one was
 * given (`users.mapAll((u) => u.name)`), directly or through a variable, a
 * property or a function that has no type annotation. Not when it is declared
 * `any`, comes from an untyped module, or has an error of the user's in it.
 */
export function isMadeWithSugar(
  checker: ts.TypeChecker,
  expr: ts.Expression,
  isRewritten: (call: MethodCall, receiverType: ts.Type) => boolean
): boolean {
  const seen = new Set<ts.Node>();
  const isMade = (node: ts.Node | undefined): boolean => {
    if (!node || seen.has(node) || isSyntheticNode(node)) return false;
    seen.add(node);
    if (ts.isIdentifier(node)) return isDeclaredWithSugar(node);
    if (ts.isPropertyAccessExpression(node)) {
      return isDeclaredWithSugar(node.name) || isMade(node.expression);
    }
    if (isMethodCall(node)) return isSugar(node) || isMade(node.expression) || takesOne(node);
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      return isMade(node.expression) || takesOne(node);
    }
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) return false;
    if (
      ts.isElementAccessExpression(node) ||
      ts.isAwaitExpression(node) ||
      ts.isSpreadElement(node) ||
      ts.isParenthesizedExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isSatisfiesExpression(node)
    ) {
      return isMade(node.expression);
    }
    if (ts.isBinaryExpression(node)) return isMade(node.left) || isMade(node.right);
    if (ts.isConditionalExpression(node)) return isMade(node.whenTrue) || isMade(node.whenFalse);
    if (ts.isArrayLiteralExpression(node)) return node.elements.some(isMade);
    return ts.isFunctionLike(node) && !node.type && returnedBy(node).some(isMade);
  };
  const isSugar = (call: MethodCall): boolean => {
    const type = checker.getTypeAtLocation(call.expression.expression);
    return !(type.flags & ts.TypeFlags.Any) && isRewritten(call, type);
  };
  /** `pick(users.sortBy(f))`, unless `pick` is declared to return `any`. */
  const takesOne = (call: ts.CallExpression | ts.NewExpression): boolean =>
    (ts.isNewExpression(call) ||
      checker
        .getTypeAtLocation(call.expression)
        .getCallSignatures()
        .every((sig) => !(checker.getReturnTypeOfSignature(sig).flags & ts.TypeFlags.Any))) &&
    (call.arguments ?? []).some(isMade);
  const isDeclaredWithSugar = (name: ts.MemberName): boolean => {
    let decl: ts.Node | undefined = checker.getSymbolAtLocation(name)?.valueDeclaration;
    if (decl && ts.isShorthandPropertyAssignment(decl)) {
      decl = checker.getShorthandAssignmentValueSymbol(decl)?.valueDeclaration;
    }
    if (decl && ts.isBindingElement(decl)) decl = ts.walkUpBindingElementsAndPatterns(decl);
    if (!decl) return false;
    if (ts.isPropertyAssignment(decl)) return isMade(decl.initializer);
    if (ts.isPropertyDeclaration(decl)) return !decl.type && isMade(decl.initializer);
    if (ts.isVariableDeclaration(decl)) {
      const loop = decl.parent.parent;
      const from = ts.isForOfStatement(loop) ? loop.expression : decl.initializer;
      return !decl.type && isMade(from);
    }
    if (!ts.isParameter(decl)) return isMade(decl);
    if (decl.type) return false;
    const call = callThatTakes(decl.parent);
    return (
      isMade(decl.initializer) ||
      (!!call && ((isMethodCall(call) && isSugar(call)) || isMade(call.expression)))
    );
  };
  return isMade(expr);
}

/** What the function `fn` returns, as far as it is written in it. */
function returnedBy(fn: ts.SignatureDeclaration): ts.Expression[] {
  const { body } = fn as ts.FunctionLikeDeclaration;
  if (!body) return [];
  if (!ts.isBlock(body)) return [body];
  const returned: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isReturnStatement(node) && node.expression) returned.push(node.expression);
    else if (!ts.isFunctionLike(node) && !ts.isClassLike(node)) ts.forEachChild(node, visit);
  };
  visit(body);
  return returned;
}

/** The call that has the function `fn` as an argument, or in an array or object that is one. */
function callThatTakes(fn: ts.SignatureDeclaration): ts.CallExpression | undefined {
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return undefined;
  let node: ts.Node = fn;
  while (
    ts.isParenthesizedExpression(node.parent) ||
    ts.isArrayLiteralExpression(node.parent) ||
    ts.isPropertyAssignment(node.parent) ||
    ts.isObjectLiteralExpression(node.parent)
  ) {
    node = node.parent;
  }
  const { parent } = node;
  return ts.isCallExpression(parent) && parent.expression !== node ? parent : undefined;
}
