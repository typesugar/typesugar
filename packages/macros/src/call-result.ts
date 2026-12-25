/**
 * What a call that typesugar writes returns (`firstOf(users)` for
 * `users.firstOf()`), as far as the declaration of the function says it: the
 * public checker API can't infer the type arguments of a call that isn't in the
 * program.
 *
 * So the type parameters stay in the type (`B[]`), and where the value itself
 * is made of one (`A & { id: number }`, `Omit<T, K>`, `T[K]`, `First<T>`), the
 * type is what the value is at least. What else it could be is `couldBe`: a
 * value has the methods of its own type, whatever its declaration says, and an
 * extension must not replace one of those without a word.
 */

import * as ts from "typescript";
import {
  eraseGenericReturnType,
  hasUnknownKeys,
  inferredFrom,
  isErrorType,
  isPrimitive,
  mappedTypeSource,
  skipWrappers,
  type TypeArguments,
} from "@typesugar/core";
import type { MethodCall, SugaredType } from "./sugared-types.js";

/** The type of a value, and what is not said by it. */
export interface KnownType {
  type: ts.Type;
  /**
   * Set when `type` is only what the value is at least. The value may be one of
   * these, with all of its methods; `any` among them is one with any method.
   */
  couldBe?: readonly ts.Type[];
  /**
   * Those of `couldBe` that the value is an object with some of the fields of
   * (`Omit<T, K>`), which has none of the methods of their class.
   */
  copies?: ReadonlySet<ts.Type>;
  /** The value could also be something that is not in `couldBe`. */
  isOpen?: boolean;
  /** It is an array, and its elements may be more than `type` and `couldBe` say. */
  hasOpenElements?: boolean;
  /** What the type parameters that are left in `type` stand for. */
  standsFor?: TypeArguments;
  /**
   * It has this type from TypeScript, or from imported extensions and typeclass
   * methods alone (`users.sortBy(f).chunk(2)`), not from a part of what
   * they returned. See `variableType` in sugared-types.ts.
   */
  isDirect?: boolean;
}

/** What `call` returns, when it calls `sig` with `receiver` before its own arguments. */
export function resultOfCall(
  checker: ts.TypeChecker,
  call: MethodCall,
  sig: ts.Signature,
  receiver: KnownType,
  typeOf: (arg: ts.Expression) => SugaredType
): SugaredType {
  const returned = checker.getReturnTypeOfSignature(sig);
  const type = eraseGenericReturnType(checker, returned);
  if (!type || type.flags & (ts.TypeFlags.TypeParameter | ts.TypeFlags.Any | ts.TypeFlags.Never)) {
    return { unknown: call, isAny: isDeclaredAny(returned) };
  }
  const inferred = typeArguments(checker, call, sig, receiver, typeOf);
  const { standsFor } = inferred;
  if (!isUninferred(checker, returned)) return { type, standsFor };
  const { couldBe, copies, isOpen } = madeOf(checker, returned, inferred);
  if (!isArray(checker, type)) return { type, standsFor, couldBe, copies, isOpen };
  // An array has the methods of an array, whatever its elements are.
  const arrays = couldBe.filter((other) => isArray(checker, other));
  return {
    type,
    standsFor,
    couldBe: arrays,
    copies,
    hasOpenElements: isOpen || arrays.length === 0,
  };
}

export function isArray(checker: ts.TypeChecker, type: ts.Type): boolean {
  return checker.isArrayType(type) || checker.isTupleType(type);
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

/** The type arguments of a call, as far as the forms of the parameters show them. */
interface Inferred {
  /** The type parameters all of whose types are known. */
  standsFor: ReadonlyMap<ts.Type, readonly ts.Type[]>;
  /** What was found for each, which may not be all. */
  candidates: ReadonlyMap<ts.Type, readonly ts.Type[]>;
  /** See {@link KnownType.copies}. */
  copies: ReadonlySet<ts.Type>;
  /** Are all of them known? */
  isComplete: boolean;
}

function typeArguments(
  checker: ts.TypeChecker,
  call: MethodCall,
  sig: ts.Signature,
  receiver: KnownType,
  typeOf: (arg: ts.Expression) => SugaredType
): Inferred {
  const parameters = sig.getTypeParameters() ?? [];
  const { typeArguments: written } = call;
  if (written && written.length > 0) {
    const types = new Map<ts.Type, ts.Type[]>();
    written.forEach((node, i) => {
      if (parameters[i]) types.set(parameters[i], [checker.getTypeFromTypeNode(node)]);
    });
    const isComplete = types.size === parameters.length;
    return { standsFor: types, candidates: types, copies: new Set(), isComplete };
  }

  const candidates = new Map<ts.Type, ts.Type[]>();
  const copies = new Set<ts.Type>();
  const partly = new Set<ts.Type>();
  const add = (parameter: ts.Type, types: readonly ts.Type[], isAll = true): void => {
    candidates.set(parameter, [...(candidates.get(parameter) ?? []), ...types]);
    if (!isAll) partly.add(parameter);
  };
  /** Add what `param` shows when it is given a value of the type `value`. */
  const inferFrom = (param: ts.Symbol, value: KnownType, arg?: ts.Expression): void => {
    const declared = checker.getTypeOfSymbolAtLocation(param, call);
    value.copies?.forEach((type) => copies.add(type));
    for (const [parameter, type] of inferredFrom(checker, declared, value.type)) {
      if (type.flags & ts.TypeFlags.Any) {
        // What `(x) => x.item` returns is `any` only because `x` has no type here.
        const types = arg && returnedBy(arg, declared);
        add(parameter, types ?? [], types !== undefined);
      } else if (type === value.type) {
        add(parameter, [type, ...(value.couldBe ?? [])], !value.isOpen && !value.hasOpenElements);
      } else if (value.standsFor && isUninferred(checker, type)) {
        // `B`, or `T[number]`, of an earlier call.
        const { standsFor } = value;
        const made = madeOf(checker, type, {
          standsFor,
          candidates: standsFor,
          copies,
          isComplete: false,
        });
        add(parameter, made.couldBe, !made.isOpen);
      } else if (value.hasOpenElements === false) {
        // The arrays that it could be say more of the elements.
        const elements = (value.couldBe ?? []).flatMap((other) =>
          inferredFrom(checker, declared, other).flatMap(([p, t]) => (p === parameter ? [t] : []))
        );
        add(parameter, elements, elements.length > 0);
      } else {
        // A part of what the value is at least is no more than that.
        add(parameter, [type], !value.couldBe || isPrimitive(type));
      }
    }
  };

  /** What `arg` returns, when it is a function like `(x) => x.a.b`, given to a parameter of the type `param`. */
  const returnedBy = (arg: ts.Expression, param: ts.Type): readonly ts.Type[] | undefined => {
    const path = pathOf(arg);
    const [sig] = checker.getNonNullableType(param).getCallSignatures();
    const [first] = sig?.getParameters() ?? [];
    if (!path || !first) return undefined;
    const from = checker.getTypeOfSymbolAtLocation(first, call);
    let types = partly.has(from) ? undefined : candidates.get(from);
    for (const name of path) {
      const parts = types?.map((type) => checker.getPropertyOfType(type, name));
      types = parts?.every((part) => part !== undefined)
        ? parts.map((part) => checker.getTypeOfSymbol(part))
        : undefined;
    }
    return types;
  };

  const [self, ...others] = sig.getParameters();
  if (self) inferFrom(self, receiver);
  for (const [i, arg] of call.arguments.entries()) {
    if (ts.isSpreadElement(arg) || !others[i]) break;
    const type = checker.getTypeAtLocation(arg);
    // `u.merge(u.pick(["a"]))`: sugar in an argument has no type either.
    const value: SugaredType = isErrorType(type) ? typeOf(arg) : { type };
    if (value.type) inferFrom(others[i], value, arg);
  }
  const standsFor = new Map([...candidates].filter(([parameter]) => !partly.has(parameter)));
  return { standsFor, candidates, copies, isComplete: standsFor.size === parameters.length };
}

/** `["a", "b"]` for `(x) => x.a.b`, where `x` has no type. */
function pathOf(node: ts.Expression): string[] | undefined {
  node = skipWrappers(node);
  const [parameter] = ts.isArrowFunction(node) ? node.parameters : [];
  if (!ts.isArrowFunction(node) || node.type || !parameter || parameter.type) return undefined;
  if (ts.isBlock(node.body)) return undefined;
  const path: string[] = [];
  let read = skipWrappers(node.body);
  while (ts.isPropertyAccessExpression(read) && !read.questionDotToken) {
    path.unshift(read.name.text);
    read = skipWrappers(read.expression);
  }
  const { name } = parameter;
  return ts.isIdentifier(read) && ts.isIdentifier(name) && read.text === name.text
    ? path
    : undefined;
}

/**
 * What a value of the type `returned` could be, by its outermost form alone: a
 * `T` that is inside an object, an array or a record is no part of what methods it has.
 */
function madeOf(
  checker: ts.TypeChecker,
  returned: ts.Type,
  inferred: Inferred
): Required<Pick<KnownType, "couldBe" | "copies" | "isOpen">> {
  const { standsFor, candidates } = inferred;
  const couldBe = new Set<ts.Type>();
  const copies = new Set(inferred.copies);
  let isOpen = false;
  const add = (type: ts.Type, as: MadeAs | undefined): void => {
    couldBe.add(type);
    if (as === "some members") copies.add(type);
  };

  /** `as`: the value is no `type`, but an object that a mapped type makes with its members. */
  const visit = (type: ts.Type, as?: MadeAs): void => {
    if (type.isUnionOrIntersection()) return type.types.forEach((part) => visit(part, as));
    if (type.flags & ts.TypeFlags.TypeParameter) {
      for (const candidate of candidates.get(type) ?? []) add(candidate, as);
      if (!standsFor.has(type)) isOpen = true;
      return;
    }
    if (isMapped(type)) {
      const source = mappedTypeSource(type);
      // A record has the members that its keys name, which `type` lists as far as they are known.
      if (source === undefined) return;
      const members = membersOf(type);
      if (!members) return;
      const made = as === "some members" ? as : members;
      return source ? visit(source, made) : visitUnknown(made);
    }
    if (type.flags & ts.TypeFlags.IndexedAccess) {
      return visitAccess(type as ts.IndexedAccessType, as);
    }
    if (!isUninferred(checker, type)) return;
    // `BoundedPartial<Record<K, T[]>>`: a mapped type, whichever way the condition goes.
    const bounds = partsOf(checker.getBaseConstraintOfType(type));
    if (bounds.length > 0 && bounds.every((b) => isMapped(b) && isUninferred(checker, b))) {
      return bounds.forEach((bound) => visit(bound, as));
    }
    return visitUnknown(as);
  };

  /** `T[K]`: that property of what `T` stands for, or any of them if `K` isn't known. */
  const visitAccess = (
    { objectType, indexType }: ts.IndexedAccessType,
    as: MadeAs | undefined
  ): void => {
    const object = madeOf(checker, objectType, inferred);
    if (object.isOpen) isOpen = true;
    const keys = namesIn(standsFor.get(indexType) ?? [indexType]);
    for (const type of object.couldBe) {
      const element = elementOf(type);
      if (element) add(element, as);
      else propertyTypes(type, keys).forEach((t) => add(t, as));
    }
  };

  /**
   * `First<T>`, `Prop<T, K>`: it can be anything that it is made with, or an
   * element of it, or the property that a key names. Not an array itself: a type
   * that is always one is not erased. Nor such a property in an object that is made with that
   * key (`Simplify<Omit<T, K> & Record<K, V>>`).
   */
  const visitUnknown = (as: MadeAs | undefined): void => {
    const all = [...candidates.values()].flat();
    if (!inferred.isComplete) isOpen = true;
    const keys = as ? undefined : namesIn(all);
    for (const type of all) {
      let part = type;
      for (let element; (element = elementOf(part)); ) part = element;
      add(part, as);
      if (keys) propertyTypes(type, keys).forEach((t) => add(t, as));
    }
  };

  /** By its members: `ReorderedArray<T>` with an array for `T` is no array type to the checker. */
  const elementOf = (type: ts.Type): ts.Type | undefined => {
    if (isPrimitive(type)) return undefined;
    const known = checker.getApparentType(type);
    return checker.getPropertyOfType(known, "length")
      ? checker.getIndexTypeOfType(known, ts.IndexKind.Number)
      : undefined;
  };
  const propertyTypes = (type: ts.Type, names: ReadonlySet<string> | undefined): ts.Type[] =>
    checker
      .getPropertiesOfType(checker.getApparentType(type))
      .filter((property) => !names || names.has(property.name))
      .map((property) => checker.getTypeOfSymbol(property));

  visit(returned);
  return { couldBe: [...couldBe], copies, isOpen };
}

function isMapped(type: ts.Type): boolean {
  return (
    (type.flags & ts.TypeFlags.Object) !== 0 &&
    ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Mapped) !== 0
  );
}

/** Which members of its source an object has: of `Readonly<T>`, or of `Pick<T, K>`. */
type MadeAs = "all members" | "some members";

/** The members of its source that a mapped type has as they are (`T[P]`), if not others by their names. */
function membersOf(mapped: ts.Type): MadeAs | undefined {
  const declaration = mapped.symbol?.declarations?.[0];
  if (!declaration || !ts.isMappedTypeNode(declaration)) return "all members";
  const reads = (node: ts.Node): boolean =>
    ts.isIndexedAccessTypeNode(node) || (ts.forEachChild(node, reads) ?? false);
  if (declaration.type && !reads(declaration.type)) return undefined;
  const { constraint } = declaration.typeParameter;
  const isAll = constraint && ts.isTypeOperatorNode(constraint) && !declaration.nameType;
  return isAll ? "all members" : "some members";
}

function partsOf(type: ts.Type | undefined): readonly ts.Type[] {
  if (!type) return [];
  return type.isUnionOrIntersection() ? type.types.flatMap(partsOf) : [type];
}

/** The names that `types` consist of, if they are nothing else but some. */
function namesIn(types: readonly ts.Type[]): ReadonlySet<string> | undefined {
  const names = types
    .flatMap(partsOf)
    .flatMap((type) => (type.isStringLiteral() ? type.value : []));
  return names.length > 0 ? new Set(names) : undefined;
}
