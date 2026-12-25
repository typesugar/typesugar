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
 * a value declared `any`; one that a call made of its type parameters keeps
 * what it could be (`KnownType.couldBe`, call-result.ts) for as long as it is the
 * value itself, and a part of it is unknown.
 *
 * Only nodes of the program reach the checker (CLAUDE.md), and what is read are
 * declarations as written, no registry.
 */

import * as ts from "typescript";
import {
  acceptsArgumentCount,
  assignmentTargets,
  eraseGenericReturnType,
  forEachDescendant,
  isConstVariable,
  isErrorType,
  isPrimitive,
  isSyntheticNode,
  skipWrappers,
} from "@typesugar/core";
import {
  hasWithin,
  isArray,
  isDeclaredAny,
  isUninferred,
  resultOfCall,
  type KnownType,
} from "./call-result.js";
// Circular with extension-imports.ts; the binding is only used at call time.
import { hasOwnMethod, isClassMethod } from "./extension-imports.js";

/** A call of a member: `receiver.method(...)`. */
export type MethodCall = ts.CallExpression & { readonly expression: ts.PropertyAccessExpression };

export interface SugaredTypeHost {
  checker: ts.TypeChecker;
  options: ts.CompilerOptions | undefined;
  /** What becomes of `call`, or undefined when it isn't rewritten. */
  rewrittenCall(call: MethodCall, receiverType: ts.Type): RewrittenCall | undefined;
  /** A checker failure, made visible (CLAUDE.md). */
  warn(node: ts.Node, message: string): void;
  /** What was found, for as long as the host says it holds. */
  found: Map<ts.Node, SugaredType>;
}

/** What a call is rewritten to: neither a signature nor a type when that can't be told. */
export interface RewrittenCall {
  /** Those of the function it calls that take such a call, the likeliest first. */
  signatures?: readonly ts.Signature[];
  /** What it returns, when no signature says it. */
  type?: ts.Type;
  /** Is the function one of the file's own, not an import's? */
  isLocal?: boolean;
}

/** An expression's type, or the innermost part of it that has none. */
export type SugaredType =
  | (KnownType & { unknown?: undefined; isAny?: undefined; declared?: undefined })
  | (Partial<Record<keyof KnownType, undefined>> & {
      unknown: ts.Expression;
      /** What the part reads or calls is declared to be `any`. */
      isAny?: boolean;
      /** The type that programs rely on (`KnownType.isDirect`), of a value that may have the method. */
      declared?: ts.Type;
    });

/** Steps from an expression to what it is built on; more is a variable built on itself. */
const MAX_STEPS = 500;

export function isMethodCall(node: ts.Node): node is MethodCall {
  return ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression);
}

/** Is it a type that says what the value is (not an error, `any` or `never`)? */
function saysWhatItIs(type: ts.Type): boolean {
  return !(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Never));
}

export function sugaredType(host: SugaredTypeHost, expr: ts.Expression, steps = 0): SugaredType {
  const { found } = host;
  if (steps > MAX_STEPS || isSyntheticNode(expr)) return { unknown: expr };
  const known = found.get(expr);
  if (known) return known;
  try {
    const type = host.checker.getTypeAtLocation(expr);
    if (saysWhatItIs(type)) return { type, isDirect: true };
    // Declared `any`: no error, so no sugar either.
    if (isDeclaredAny(type)) return { unknown: expr };
    const result = typeOfParts(host, expr, (part) => sugaredType(host, part, steps + 1));
    if (result.type) found.set(expr, result);
    return result;
  } catch (error) {
    host.warn(expr, `typesugar could not find out the type of this expression (${error}).`);
    return { unknown: expr };
  }
}

/**
 * {@link sugaredType} of what `call` is called on, for a call that an extension
 * may be meant by. Unknown as well when the value may have the method itself,
 * as something it could be has.
 */
export function sugaredReceiverType(host: SugaredTypeHost, call: MethodCall): SugaredType {
  const { expression: receiver, name } = call.expression;
  const found = sugaredType(host, receiver);
  if (!found.type || !mayHaveOwn(host.checker, found, name.text)) return found;
  return { unknown: receiver, declared: found.isDirect ? found.type : undefined };
}

/**
 * Does something that `value` could be have a method that its type doesn't show? What it could be
 * isn't always all known: then the answer is yes, but for a value that is made by imported
 * extensions alone, whose type programs rely on.
 */
function mayHaveOwn(checker: ts.TypeChecker, value: KnownType, name: string): boolean {
  const { isDirect = false, isOpen = false, couldBe = [] } = value;
  const type = checker.getNonNullableType(value.type);
  const has = (type: ts.Type, isCopy = false): boolean =>
    (type.flags & ts.TypeFlags.Any) !== 0 ||
    (type.isUnion()
      ? type.types.some((part) => has(part, isCopy))
      : hasOwnMethod(checker, type, name)
        ? !(isCopy && isClassMethod(checker, type, name))
        : holdsFunctions(type));
  /** `Record<string, () => void>` has a method of any name. */
  const holdsFunctions = (type: ts.Type): boolean => {
    const held = checker.getIndexTypeOfType(type, ts.IndexKind.String);
    return held !== undefined && held.getCallSignatures().length > 0;
  };
  // A method that all of its type has is known, and so is what a call of it does.
  const isKnown = isDirect || !type.isUnion() ? has(type) : type.types.every((part) => has(part));
  if (isKnown) return false;
  return (
    (isOpen && !isDirect) ||
    (!isDirect && has(type)) ||
    couldBe.some((other) => {
      if (other.isGuess && isDirect) return false;
      return other.isGuess === "any part"
        ? hasWithin(checker, other, has)
        : has(other.type, other.isCopy);
    })
  );
}

function typeOfParts(
  host: SugaredTypeHost,
  expr: ts.Expression,
  typeOf: (part: ts.Expression) => SugaredType
): SugaredType {
  const { checker } = host;
  /** `expr`, a part of `value`, or what a method of it returned, when that has the type `type`. */
  const partOf = (value: KnownType, type: ts.Type | undefined): SugaredType => {
    if (!type || value.isOpen) return { unknown: expr };
    if (!saysWhatItIs(type) || isUninferred(checker, type)) {
      return { unknown: expr, isAny: isDeclaredAny(type) };
    }
    const { parameters } = value;
    if (!value.couldBe || isPrimitive(type)) return { type, parameters };
    // `value` is at least what its type says, and so is a part of it. That says enough of an
    // array; any other object may have more methods.
    return isArray(checker, type)
      ? { type, parameters, couldBe: [], hasOpenElements: true }
      : { unknown: expr };
  };

  if (ts.isParenthesizedExpression(expr)) return typeOf(expr.expression);
  if (ts.isNonNullExpression(expr) || ts.isSatisfiesExpression(expr)) {
    const value = typeOf(expr.expression);
    if (!value.type) return value;
    if (value.isOpen) return { unknown: expr };
    const type = ts.isNonNullExpression(expr) ? checker.getNonNullableType(value.type) : value.type;
    return saysWhatItIs(type) ? { ...value, type, isDirect: false } : { unknown: expr };
  }
  if (ts.isAwaitExpression(expr)) {
    const value = typeOf(expr.expression);
    if (!value.type) return value;
    return value.couldBe ? { unknown: expr } : partOf(value, checker.getAwaitedType(value.type));
  }
  // `a?.b.c()`: whether it is undefined is up to the whole chain, but for an extension's result.
  const isOptional = (expr.flags & ts.NodeFlags.OptionalChain) !== 0;
  if (isOptional && !isMethodCall(expr)) return { unknown: expr };
  if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) {
    const value = typeOf(expr.expression);
    return value.type ? partOf(value, memberType(host, expr, value.type)) : value;
  }
  if (isMethodCall(expr)) {
    const receiver = typeOf(expr.expression.expression);
    if (!receiver.type) return receiver;
    if (mayHaveOwn(checker, receiver, expr.expression.name.text)) return { unknown: expr };
    // Asked first: an extension also stands in for a member that can't be
    // called (std's `step(range, n)` for a Range, whose `step` is a number).
    const rewritten = host.rewrittenCall(expr, receiver.type);
    if (rewritten) {
      const { signatures, type } = rewritten;
      const isDirect = receiver.isDirect && !rewritten.isLocal;
      if (signatures?.length) {
        const result = resultOfCall(checker, expr, signatures, receiver, typeOf);
        return result.type ? { ...result, isDirect } : result;
      }
      if (!type) return { unknown: expr };
      // `p.clone()` is what `p` is.
      return type === receiver.type ? { ...receiver, isDirect } : { type, isDirect };
    }
    if (isOptional) return { unknown: expr };
    const method = memberType(host, expr.expression, receiver.type);
    return partOf(receiver, method && returnTypeOf(checker, expr, method));
  }
  if (ts.isCallExpression(expr)) {
    const callee = typeOf(expr.expression);
    return callee.type ? partOf(callee, returnTypeOf(checker, expr, callee.type)) : callee;
  }
  if (ts.isIdentifier(expr)) {
    const symbol = checker.getSymbolAtLocation(expr);
    const decl = symbol?.valueDeclaration;
    if (
      decl &&
      ts.isVariableDeclaration(decl) &&
      ts.isIdentifier(decl.name) &&
      !decl.type &&
      decl.initializer &&
      decl.getSourceFile() === expr.getSourceFile()
    ) {
      const first = typeOf(decl.initializer);
      const isOnce = (symbol.declarations ?? []).filter(ts.isVariableDeclaration).length === 1;
      if (!first.type || isConstVariable(decl)) return first;
      if (isOnce && assignmentsTo(checker, decl).length === 0) return first;
      // Set from an extension call, it is most likely given another value of that kind
      // (`st = { ...st, name }`).
      return first.isDirect ? { ...first, isOpen: true } : { unknown: expr };
    }
  }
  return { unknown: expr };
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
 * property or a function that has no type annotation, here or in another file.
 * Not when it is declared `any`, comes from an untyped module, or has an error of the user's in it.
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
    // `{ ..."a".toTeam() }.name`; what a property is given is looked at where the property is read.
    if (ts.isObjectLiteralExpression(node)) {
      return node.properties.some((p) => ts.isSpreadAssignment(p) && isMade(p.expression));
    }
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
    const symbol = checker.getSymbolAtLocation(name);
    const isImport = symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0;
    let decl: ts.Node | undefined = (isImport ? checker.getAliasedSymbol(symbol) : symbol)
      ?.valueDeclaration;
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
      if (decl.type) return false;
      return (
        isMade(from) ||
        // `let t; t = "a".toTeam();`
        assignmentsTo(checker, decl).some(({ by }) => ts.isBinaryExpression(by) && isMade(by.right))
      );
    }
    if (!ts.isParameter(decl)) return isMade(decl);
    if (decl.type) return false;
    const call = callThatTakes(decl.parent);
    return (
      isMade(decl.initializer) ||
      (!!call &&
        ((isMethodCall(call) && isSugar(call)) ||
          isMade(call.expression) ||
          // `run("a".toTeam(), (t) => t.name)`, where `t` is not declared `any`
          (isErrorType(checker.getTypeAtLocation(name)) && takesOne(call))))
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
