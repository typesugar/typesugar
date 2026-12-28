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
 * a value declared `any`. One that a call made of its type parameters keeps
 * what it could be (`KnownType.couldBe`, call-result.ts), and so does a part of it.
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
  linkedType,
  packageNameOfSourceFile,
  type ChainLink,
} from "@typesugar/core";
import {
  isDeclaredAny,
  isEachArray,
  isUninferred,
  resultOfCall,
  typeOfValues,
  valuesOf,
  type KnownType,
  type Value,
} from "./call-result.js";
// Circular with extension-imports.ts; the binding is only used at call time.
import { entriesNamed, hasOwnMethod, isGlobalAugmentationStub } from "./extension-imports.js";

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
  | (KnownType & Partial<Record<"unknown" | "isAny" | "mayHaveOwn" | "declared", undefined>>)
  | (Partial<Record<keyof KnownType, undefined>> & {
      unknown: ts.Expression;
      /** What the part reads or calls is declared to be `any`. */
      isAny?: boolean;
      /** Something that the value could be has the method that is called on it. */
      mayHaveOwn?: boolean;
      /** The type that programs rely on (`KnownType.isDirect`), of a value that `mayHaveOwn`. */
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

/**
 * `x`, if `expr` is a call `extend(x)` of typesugar's `extend`: its methods are called on `x`.
 * TypeScript has `any` for what they return, as only typesugar knows which they are.
 */
export function extendedValue(
  checker: ts.TypeChecker,
  expr: ts.Expression
): ts.Expression | undefined {
  if (!ts.isCallExpression(expr) || expr.arguments.length !== 1) return undefined;
  const { expression: callee } = expr;
  let symbol = checker.getSymbolAtLocation(callee);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  // The name first: asking for the declaration may parse the file that it is in.
  const decl = symbol?.name === "extend" ? symbol.valueDeclaration : undefined;
  const isExtend =
    decl &&
    ts.isFunctionDeclaration(decl) &&
    packageNameOfSourceFile(decl.getSourceFile()) === "@typesugar/macros";
  return isExtend ? expr.arguments[0] : undefined;
}

/**
 * `expr` and what it is built on, as {@link sugaredType} goes from one to the next: `f(x).a`, then
 * `f(x)`, then `f`. From a name, what `initializerOf` gives: what its variable starts with.
 */
export function* builtOn(
  expr: ts.Expression,
  initializerOf: (name: ts.Identifier) => ts.Expression | undefined
): Generator<ts.Expression, void> {
  const seen = new Set<ts.Node>(); // A variable can be built on itself.
  let at: ts.Expression | undefined = expr;
  while (at && !seen.has(at)) {
    seen.add(at);
    yield at;
    if (ts.isIdentifier(at)) at = initializerOf(at);
    else if (
      ts.isPropertyAccessExpression(at) ||
      ts.isElementAccessExpression(at) ||
      ts.isCallExpression(at) ||
      ts.isAwaitExpression(at) ||
      ts.isNonNullExpression(at) ||
      ts.isParenthesizedExpression(at) ||
      ts.isSatisfiesExpression(at)
    ) {
      at = at.expression;
    } else return;
  }
}

/** What `declaration` starts with, if it is a variable without a type of its own. */
export const untypedInitializer = (
  declaration: ts.Declaration | undefined
): ts.Expression | undefined =>
  declaration && ts.isVariableDeclaration(declaration) && !declaration.type
    ? declaration.initializer
    : undefined;

/** Is `expr`, which TypeScript has `any` for, what a method of `extend(x)` returned, or a part of it? */
function isMadeOfExtended(checker: ts.TypeChecker, expr: ts.Expression): boolean {
  const initializerOf = (name: ts.Identifier) =>
    untypedInitializer(checker.getSymbolAtLocation(name)?.valueDeclaration);
  for (const part of builtOn(expr, initializerOf)) if (extendedValue(checker, part)) return true;
  return false;
}

export function sugaredType(host: SugaredTypeHost, expr: ts.Expression, steps = 0): SugaredType {
  const { found } = host;
  if (steps > MAX_STEPS || isSyntheticNode(expr)) return { unknown: expr };
  const known = found.get(expr);
  if (known) return known;
  try {
    const { checker } = host;
    const extended = extendedValue(checker, expr);
    if (extended) return sugaredType(host, extended, steps + 1);
    const type = checker.getTypeAtLocation(expr);
    if (saysWhatItIs(type)) return { type, isDirect: true };
    // Declared `any`: no error, so no sugar either.
    if (isDeclaredAny(type) && !isMadeOfExtended(checker, expr)) return { unknown: expr };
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
  const { expression: receiver } = call.expression;
  const found = linkedFrom(host.checker, call.expression, sugaredType(host, receiver));
  // `null` after a `?.`: nothing is ever there to call it on.
  if (found.type && !saysWhatItIs(found.type)) return { unknown: receiver };
  if (!found.type || !mayHaveOwn(host.checker, found, call.expression)) return found;
  return {
    unknown: receiver,
    mayHaveOwn: true,
    declared: found.isDirect ? found.type : undefined,
  };
}

/** `value`, that of the expression before `link`, as `link` has it: after a `?.`, it isn't missing. */
function linkedFrom(checker: ts.TypeChecker, link: ChainLink, value: SugaredType): SugaredType {
  if (!value.type || !(link.flags & ts.NodeFlags.OptionalChain)) return value;
  const linked = <V extends Value>(v: V): V => ({ ...v, type: linkedType(checker, link, v.type) });
  const couldBe = link.questionDotToken
    ? value.couldBe?.filter((v) => !isNullish(v))
    : value.couldBe;
  return { ...linked(value), couldBe: couldBe?.length ? couldBe.map(linked) : value.couldBe };
}

/**
 * Does something that `value` could be have a method that its type doesn't show? One of which nothing
 * is known may, but for a value that is made by imported extensions alone: programs rely on its type.
 */
function mayHaveOwn(
  checker: ts.TypeChecker,
  value: KnownType,
  { expression: at, name: { text: name } }: ts.PropertyAccessExpression
): boolean {
  const { isDirect = false, couldBe } = value;
  const has = ({ type, parameters, isUnreadArray }: Value): boolean =>
    isAny(type) ||
    // `readonly unknown[]` may be an array that can be changed, with a `sort` and `push` of its own.
    (isUnreadArray && !isDirect && isArrayMethod(name)) ||
    (type.isUnion()
      ? type.types.some((part) => has({ type: part, parameters }))
      : hasOwnMethod(checker, type, name) || mayBeMember({ type, parameters }));
  /** `Record<"clone", V>` has a method, if `V` is a function; `Record<string, V>` one of any name. */
  const mayBeMember = ({ type, parameters }: Value): boolean => {
    const property = checker.getPropertyOfType(type, name);
    // `"a".capitalize`, which std declares: the extension is what it stands for.
    if (property && isGlobalAugmentationStub(property)) return false;
    const held = property ? [checker.getTypeOfSymbol(property)] : entriesNamed(checker, type, name);
    return held
      .filter((member) => !isPrimitive(member))
      .flatMap((member) => valuesOf(checker, at, { type: member, parameters }))
      .some(({ type }) => isAny(type) || type.getCallSignatures().length > 0);
  };
  const type = checker.getNonNullableType(value.type);
  const parts = type.isUnion() ? type.types : [type];
  // A method that all of its type has is known, and so is what a call of it does.
  if (parts.every((part) => hasOwnMethod(checker, part, name))) return false;
  const all: readonly Value[] = couldBe ?? [value];
  return all.filter(({ type }) => !isDirect || !isAny(type)).some(has);
}

function isArrayMethod(name: string): boolean {
  return typeof (Array.prototype as unknown as Record<string, unknown>)[name] === "function";
}

function isNullish({ type }: Value): boolean {
  return (type.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) !== 0;
}

function isAny(type: ts.Type): boolean {
  return (type.flags & ts.TypeFlags.Any) !== 0;
}

function typeOfParts(
  host: SugaredTypeHost,
  expr: ts.Expression,
  typeOf: (part: ts.Expression) => SugaredType
): SugaredType {
  const { checker } = host;
  /** `expr`, a part of `value` or what a method of it returned, whose type `read` gives. */
  const partOf = (value: KnownType, read: (type: ts.Type) => ts.Type | undefined): SugaredType => {
    const type = read(value.type);
    if (!type || !saysWhatItIs(type)) return { unknown: expr, isAny: type && isDeclaredAny(type) };
    const { parameters, couldBe } = value;
    if (couldBe) {
      // It may be what another overload returns, whose part of that name is of another type.
      if (couldBe.some((v) => isAny(v.type))) return { unknown: expr };
      // Else it is at least what its type says, and so is a part of it.
      if (isPrimitive(type)) return { type };
      const parts = couldBe
        .filter((v) => !isNullish(v))
        .flatMap((v): readonly Value[] => {
          const part = read(v.type);
          if (part && !v.isUnreadArray) return valuesOf(checker, expr, { ...v, type: part });
          const isKnown = part && (isPrimitive(part) || isEachArray(checker, part));
          return [isKnown ? { type: part, isUnreadArray: true } : { type: checker.getAnyType() }];
        });
      return isUninferred(checker, type) || parts.some((v) => isAny(v.type))
        ? { unknown: expr }
        : { type, parameters, couldBe: parts };
    }
    if (!isUninferred(checker, type)) return { type, parameters };
    return (
      typeOfValues(checker, type, valuesOf(checker, expr, { type, parameters })) ?? {
        unknown: expr,
      }
    );
  };

  if (ts.isParenthesizedExpression(expr)) return typeOf(expr.expression);
  if (ts.isNonNullExpression(expr) || ts.isSatisfiesExpression(expr)) {
    const value = typeOf(expr.expression);
    if (!value.type) return value;
    const type = ts.isNonNullExpression(expr) ? checker.getNonNullableType(value.type) : value.type;
    if (!saysWhatItIs(type)) return { unknown: expr };
    return { ...whole(checker, { ...value, type }), isDirect: false };
  }
  if (ts.isAwaitExpression(expr)) {
    const value = typeOf(expr.expression);
    if (!value.type) return value;
    const { type, ...rest } = whole(checker, value);
    if (rest.couldBe) return { unknown: expr };
    const awaited = partOf({ type, ...rest }, (t) => checker.getAwaitedType(t));
    // Of a `Promise<T & Tag>` where `T` is a promise, it is what that is a promise of.
    const ofPromise = (v: Value) => ({ ...v, type: checker.getAwaitedType(v.type) ?? v.type });
    return awaited.couldBe ? { ...awaited, couldBe: awaited.couldBe.map(ofPromise) } : awaited;
  }
  // Of `a?.b.c()`, what it is when nothing is missing. That it may be undefined is for the
  // check of the expanded code to say: there is no asking the checker for that type.
  if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) {
    const found = linkedFrom(checker, expr, typeOf(expr.expression));
    if (!found.type) return found;
    const value = whole(checker, found);
    return partOf(value, (type) => memberType(host, expr, type));
  }
  if (isMethodCall(expr)) {
    const receiver = linkedFrom(checker, expr.expression, typeOf(expr.expression.expression));
    if (!receiver.type) return receiver;
    if (mayHaveOwn(checker, receiver, expr.expression)) return { unknown: expr };
    // Asked first: an extension also stands in for a member that can't be
    // called (std's `step(range, n)` for a Range, whose `step` is a number).
    const rewritten = host.rewrittenCall(expr, receiver.type);
    if (rewritten) {
      const { signatures, type } = rewritten;
      const isDirect = receiver.isDirect && !rewritten.isLocal;
      if (signatures?.length) {
        const result = resultOfCall(checker, expr, signatures, receiver, typeOf);
        return result.type ? { isDirect, ...result } : result;
      }
      if (!type) return { unknown: expr };
      // `p.clone()` is what `p` is.
      return type === receiver.type ? { ...receiver, isDirect } : { type, isDirect };
    }
    const value = whole(checker, receiver);
    return partOf(value, (type) => {
      const method = memberType(host, expr.expression, type);
      return method && returnTypeOf(checker, expr, linkedType(checker, expr, method));
    });
  }
  if (ts.isCallExpression(expr)) {
    const callee = linkedFrom(checker, expr, typeOf(expr.expression));
    return callee.type ? partOf(callee, (type) => returnTypeOf(checker, expr, type)) : callee;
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
      const couldBe = [...(first.couldBe ?? [first]), { type: checker.getAnyType() }];
      return first.isDirect ? { ...first, couldBe } : { unknown: expr };
    }
  }
  return { unknown: expr };
}

/** `value` by the one type that it can be, if that is known. */
function whole(checker: ts.TypeChecker, value: KnownType): KnownType {
  if (!value.couldBe) return value;
  const [one, ...others] = value.couldBe.filter((v) => !isNullish(v));
  if (!one || others.length > 0 || isAny(one.type) || one.isUnreadArray) return value;
  return { type: checker.getNonNullableType(one.type), parameters: one.parameters };
}

/**
 * The type of what the variable `expr` is set to somewhere, where it has none of its own:
 * `let v; v = p; while (…) v = v.next();` is `any` for as long as `v.next()` is.
 */
export function assignedType(checker: ts.TypeChecker, expr: ts.Expression): ts.Type | undefined {
  const decl =
    ts.isIdentifier(expr) && !isSyntheticNode(expr)
      ? checker.getSymbolAtLocation(expr)?.valueDeclaration
      : undefined;
  if (!decl || !ts.isVariableDeclaration(decl) || decl.type) return undefined;
  return assignmentsTo(checker, decl)
    .flatMap(({ target, by }) =>
      ts.isBinaryExpression(by) && by.left === target ? [checker.getTypeAtLocation(by.right)] : []
    )
    .find(
      (type) => !(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Undefined | ts.TypeFlags.Null))
    );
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
  // As declared: with `exactOptionalPropertyTypes`, that of one at a place says nothing of a missing one.
  if (property) return checker.getTypeOfSymbol(property);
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
  const signatures = callee
    .getCallSignatures()
    .filter((sig) => count === undefined || acceptsArgumentCount(sig, count))
    .filter((sig) => !lacksTypeGuard(checker, call, sig));
  const [type, ...others] = new Set(signatures.map((s) => checker.getReturnTypeOfSignature(s)));
  if (!type || others.length > 0) return undefined;
  // What it makes of a type parameter of its own: nothing says what that stands for.
  if (isUninferred(checker, type) && signatures.some((s) => s.getTypeParameters()?.length)) {
    return undefined;
  }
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
    if (extendedValue(checker, call.expression.expression)) return true;
    const type = checker.getTypeAtLocation(call.expression.expression);
    const linked = linkedType(checker, call.expression, type);
    return !(type.flags & ts.TypeFlags.Any) && isRewritten(call, linked);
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
export function returnedBy(fn: ts.SignatureDeclaration): ts.Expression[] {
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
