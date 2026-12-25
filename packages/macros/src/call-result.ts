/**
 * What a call that typesugar writes returns (`firstOf(users)` for
 * `users.firstOf()`), as far as the declaration of the function says it: the
 * public checker API can't infer the type arguments of a call that isn't in the
 * program.
 *
 * So the type parameters stay in the type (`B[]`), with what they stand for
 * beside it (`TypeParameters`). Only the plain forms are read: a type with none in it,
 * `T`, a union or intersection of these, and as an array's elements or an object's member
 * (`T[]`, `{ v: T }`), when that is read. Of any other form (`Omit<T, K>`, `T[K]`,
 * `First<T>`), no more is known than whether it is an array.
 *
 * An extension must not replace a method of the value itself without a word, so
 * all of that counts when a method is called on such a value.
 */

import * as ts from "typescript";
import {
  eraseGenericReturnType,
  hasUnknownKeys,
  inferredFrom,
  isErrorType,
  isPrimitive,
} from "@typesugar/core";
import type { MethodCall, SugaredType } from "./sugared-types.js";

/** What a value could be. */
export interface Value {
  /** `any`: nothing is known of it. */
  type: ts.Type;
  /** Those that are left in `type`. */
  parameters?: TypeParameters;
  /** It is an array, and `type` doesn't say what its elements are. */
  isUnreadArray?: boolean;
}

/** What each type parameter of the function that a call calls stands for. */
export type TypeParameters = ReadonlyMap<ts.Type, readonly Value[]>;

/** The type of a value, and what is not said by it. */
export interface KnownType {
  /** What the value is at least. */
  type: ts.Type;
  parameters?: TypeParameters;
  /** Set when it may be more than `type` says: it is one of these. */
  couldBe?: readonly Value[];
  /**
   * It has this type from TypeScript, or from imported extensions and typeclass
   * methods alone (`users.sortBy(f).chunk(2)`), not from a part of what
   * they returned. Programs rely on that type.
   */
  isDirect?: boolean;
}

/**
 * What `call` returns, when it calls the first of `signatures` with `receiver` before its own
 * arguments. It may be one of the others that it calls: overloads that take as many arguments.
 */
export function resultOfCall(
  checker: ts.TypeChecker,
  call: MethodCall,
  signatures: readonly ts.Signature[],
  receiver: KnownType,
  typeOf: (arg: ts.Expression) => SugaredType
): SugaredType {
  const returned = checker.getReturnTypeOfSignature(signatures[0]);
  const all = signatures.map((sig): Value => {
    const parameters = typeArguments(checker, call, sig, receiver, typeOf);
    return { type: checker.getReturnTypeOfSignature(sig), parameters };
  });
  const isSaid = all.every(({ type }) => type === returned) && !isUninferred(checker, returned);
  const known: SugaredType | undefined = isSaid
    ? all[0]
    : typeOfValues(
        checker,
        returned,
        [...valuesOf(checker, call, all[0]), ...all.slice(1).map((v) => unread(checker, v))],
        all[0].parameters
      );
  const isAny = isDeclaredAny(returned);
  return known && !isAny ? known : { unknown: call, isAny };
}

/** The type of a value that is declared as `declared`, a type with type parameters, and is one of `couldBe`. */
export function typeOfValues(
  checker: ts.TypeChecker,
  declared: ts.Type,
  couldBe: readonly Value[],
  parameters = couldBe[0]?.parameters
): KnownType | undefined {
  const type = eraseGenericReturnType(checker, declared);
  if (
    type &&
    !(type.flags & (ts.TypeFlags.TypeParameter | ts.TypeFlags.Any | ts.TypeFlags.Never))
  ) {
    return { type, parameters, couldBe };
  }
  // A `T`: its constraint says too little to call an extension by.
  const [one, ...others] = couldBe;
  if (!one || others.length > 0 || one.type.flags & ts.TypeFlags.Any) return undefined;
  return { type: one.type, parameters: one.parameters, couldBe, isDirect: false };
}

export function isArray(checker: ts.TypeChecker, type: ts.Type): boolean {
  return checker.isArrayType(type) || checker.isTupleType(type);
}

/** `[] | [A, ...A[]]` too. */
export function isEachArray(checker: ts.TypeChecker, type: ts.Type): boolean {
  return (type.isUnion() ? type.types : [type]).every((part) => isArray(checker, part));
}

export function isDeclaredAny(type: ts.Type): boolean {
  return (type.flags & ts.TypeFlags.Any) !== 0 && !isErrorType(type);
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

/** Is nothing left open of `value`, and of its elements if it is an array? */
export function isRead(checker: ts.TypeChecker, value: Value, depth = 0): boolean {
  const { type, parameters, isUnreadArray } = value;
  if (type.flags & ts.TypeFlags.Any || isUnreadArray || depth > 8) return false;
  const areRead = (types: readonly ts.Type[]): boolean =>
    types.every((part) => isRead(checker, { type: part, parameters }, depth + 1));
  if (type.isUnionOrIntersection()) return areRead(type.types);
  if (isArray(checker, type)) return areRead(checker.getTypeArguments(type as ts.TypeReference));
  const known = parameters?.get(type);
  if (known) return known.every((v) => isRead(checker, v, depth + 1));
  // `Many<T>`, a class that is an array: what an extension takes is compared by no more than its name.
  const isList = !isPrimitive(type) && checker.getIndexTypeOfType(type, ts.IndexKind.Number);
  if (isList && parameters) return false;
  // `keyof T` is a primitive, whatever `T` is.
  return !(type.flags & ts.TypeFlags.Instantiable) && !isUninferred(checker, type);
}

/** What a value of the type `from` could be, by its outermost form alone. */
export function valuesOf(checker: ts.TypeChecker, call: ts.Node, from: Value): readonly Value[] {
  const { type, parameters } = from;
  if (!isUninferred(checker, type)) return [from];
  if (type.isUnionOrIntersection()) {
    const values = type.types.flatMap((part) => valuesOf(checker, call, { ...from, type: part }));
    if (type.isUnion()) return values;
    // `T & Tag` has none of the `undefined` of `T`.
    return values.map((v) => ({ ...v, type: checker.getNonNullableType(v.type) }));
  }
  if (!(type.flags & ts.TypeFlags.TypeParameter)) return [unread(checker, from)];
  const known = parameters?.get(type);
  if (known) return known;
  // That of the function around the call goes by its declaration, as everywhere in it.
  return [isDeclaredAround(type, call) ? from : { type: checker.getAnyType() }];
}

/**
 * A value of a type that isn't read. It is an array if its declaration says so for all that the type
 * parameters can be, and they are nothing but arrays and primitives: `T extends readonly unknown[]` may
 * also be a class that extends `Array`, with methods of its own, and `T["v"]` one in what was given.
 */
function unread(checker: ts.TypeChecker, { type, parameters }: Value): Value {
  const erased = eraseGenericReturnType(checker, type);
  /** `declared`: what the declaration says that `given` is at least. */
  const isPlain = (given: ts.Type, declared: ts.Type | undefined, depth = 0): boolean => {
    if (depth > 8 || isPrimitive(given)) return true;
    if (given.isUnion()) return given.types.every((part) => isPlain(part, declared, depth));
    if (isArray(checker, given)) {
      const element = declared && checker.getIndexTypeOfType(declared, ts.IndexKind.Number);
      const elements = checker.getTypeArguments(given as ts.TypeReference);
      return elements.every((held) => isPlain(held, element, depth + 1));
    }
    // What an element holds isn't looked at.
    return (
      depth > 0 && !isAsked(declared) && !checker.getIndexTypeOfType(given, ts.IndexKind.Number)
    );
  };
  /** `T extends { list: unknown[] }[]`: something in an element is asked for, that may be the result. */
  const isAsked = (declared: ts.Type | undefined): boolean =>
    declared !== undefined &&
    (declared.getCallSignatures().length > 0 ||
      checker.getIndexInfosOfType(declared).length > 0 ||
      declared.getProperties().some((held) => !isPrimitive(checker.getTypeOfSymbol(held))));
  // One that something is known of: another argument can add `any` to it (`sortBy(users, (u) => u.age)`),
  // and `users.first()!` an `undefined`.
  const isUnknown = ts.TypeFlags.Any | ts.TypeFlags.Undefined | ts.TypeFlags.Null;
  const isPlainOne = ([parameter, values]: [ts.Type, readonly Value[]]): boolean => {
    const known = values.filter((v) => !(v.type.flags & isUnknown));
    const declared = checker.getBaseConstraintOfType(parameter);
    return known.length > 0 && known.every((v) => isPlain(v.type, declared));
  };
  const isPlainArray =
    erased && isEachArray(checker, erased) && [...(parameters ?? [])].every(isPlainOne);
  return isPlainArray ? { type: erased, isUnreadArray: true } : { type: checker.getAnyType() };
}

function typeArguments(
  checker: ts.TypeChecker,
  call: MethodCall,
  sig: ts.Signature,
  receiver: KnownType,
  typeOf: (arg: ts.Expression) => SugaredType
): TypeParameters {
  const values = new Map<ts.Type, Value[]>();
  const add = (parameter: ts.Type, ...found: readonly Value[]): void => {
    const known = values.get(parameter);
    if (!known) values.set(parameter, [...found]);
    else known.push(...found.filter((v) => !known.some((other) => isSame(v, other))));
  };
  const declared = sig.getTypeParameters() ?? [];
  const unknown: Value = { type: checker.getAnyType() };

  /** Add what a parameter of the type `param` shows when it is given `value`. */
  const inferFrom = (param: ts.Type, value: KnownType, isAll = true): void => {
    const all: readonly Value[] = value.couldBe ?? [value];
    for (const given of all) {
      // Its elements aren't what its type says.
      const isUnread = given.isUnreadArray && !(param.flags & ts.TypeFlags.TypeParameter);
      const found = isUnread ? [] : inferredFrom(checker, param, given.type);
      for (const [parameter, type] of found) {
        if (!isAll) add(parameter, unknown);
        else add(parameter, ...valuesOf(checker, call, { ...given, type }));
      }
      // `self: Partial<T>` is not read.
      const others = declared.filter((parameter) => !found.some(([p]) => p === parameter));
      others.forEach((p) => isUsedIn(checker, param, p) && add(p, unknown));
    }
  };

  if (call.typeArguments?.length) {
    call.typeArguments.forEach((node, i) => {
      const type = checker.getTypeFromTypeNode(node);
      if (declared[i]) add(declared[i], ...valuesOf(checker, call, { type }));
    });
  } else {
    const [self, ...others] = sig.getParameters().map((param) => ({
      type: checker.getTypeOfSymbolAtLocation(param, call),
      isRest: isRestParameter(param),
    }));
    if (self) inferFrom(self.type, receiver);
    const last = others.at(-1);
    for (const [i, arg] of call.arguments.entries()) {
      const param = others[i] ?? last;
      if (!param || (i >= others.length && !param.isRest)) break;
      if (ts.isSpreadElement(arg)) {
        declared.forEach((parameter) => add(parameter, unknown));
        break;
      }
      // `...others: B[]` takes a `B` each time; `...others: B` has all of them in `B`.
      const isElement = param.isRest && isArray(checker, param.type);
      const paramType = isElement
        ? checker.getIndexTypeOfType(param.type, ts.IndexKind.Number)!
        : param.type;
      const type = checker.getTypeAtLocation(arg);
      // `u.merge(u.pick(["a"]))`: sugar in an argument has no type either.
      const value: SugaredType = isErrorType(type) ? typeOf(arg) : { type };
      if (value.type) inferFrom(paramType, value, isElement || !param.isRest);
      else declared.forEach((p) => isUsedIn(checker, paramType, p) && add(p, unknown));
    }
  }
  // `U = T`, which nothing shows.
  for (const parameter of declared) {
    if (values.has(parameter)) continue;
    const type = checker.getDefaultFromTypeParameter(parameter);
    add(parameter, ...(type ? valuesOf(checker, call, { type, parameters: values }) : [unknown]));
  }
  return values;
}

function isSame(a: Value, b: Value): boolean {
  return a.type === b.type && a.parameters === b.parameters && a.isUnreadArray === b.isUnreadArray;
}

function isRestParameter({ valueDeclaration: decl }: ts.Symbol): boolean {
  return decl !== undefined && ts.isParameter(decl) && decl.dotDotDotToken !== undefined;
}

/** Is the type parameter `type` one of a function or class that `node` is in? */
function isDeclaredAround(type: ts.Type, node: ts.Node): boolean {
  const declarations = type.symbol?.declarations ?? [];
  // `this` has the class itself for a declaration.
  const owners = declarations.map((d) => (ts.isTypeParameterDeclaration(d) ? d.parent : d));
  return ts.findAncestor(node, (n) => (owners as ts.Node[]).includes(n)) !== undefined;
}

/** Does `type` use the type parameter `parameter`, other than for what a function takes? */
function isUsedIn(checker: ts.TypeChecker, type: ts.Type, parameter: ts.Type, depth = 0): boolean {
  if (type === parameter || depth > 5) return true;
  if (isPrimitive(type) || type.flags & ts.TypeFlags.TypeParameter) return false;
  const isUsed = (part: ts.Type): boolean => isUsedIn(checker, part, parameter, depth + 1);
  if (type.isUnionOrIntersection()) return type.types.some(isUsed);
  if (isUninferred(checker, type)) return true;
  if ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) {
    return checker.getTypeArguments(type as ts.TypeReference).some(isUsed);
  }
  const signatures = [...type.getCallSignatures(), ...type.getConstructSignatures()];
  const members = checker.getPropertiesOfType(type).map((m) => checker.getTypeOfSymbol(m));
  return [...signatures.map((sig) => sig.getReturnType()), ...members].some(isUsed);
}
