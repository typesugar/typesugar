/**
 * Does a receiver fit an extension function's first parameter?
 *
 * Shared by the transformer's import-scoped extension resolution
 * (transformer-core `checkImportedSymbolForExtension`) and the diagnostic
 * suppression rule that hides the pre-expansion TS2339 for the same calls
 * (macros `ExtensionMethodCall`), so the two agree on which `recv.method()`
 * calls are extension calls. They used to differ for generic extensions:
 * the rule's plain assignability check against `Effect<A, E, R>` was false,
 * and `typesugar check` reported TS2339 for `eff.map(f)` with `EffectExt`
 * imported, a call the transformer rewrites.
 *
 * @packageDocumentation
 */

import * as ts from "typescript";
import { hasRestParameter } from "./checker-internals.js";

/**
 * Can `receiverType` be passed as the first argument of `sig`?
 *
 * A generic signature's parameter types still mention its own type
 * parameters (`head<A>(arr: readonly A[])` has `readonly A[]`), and the
 * public checker API offers no way to infer/instantiate them, so a plain
 * `isTypeAssignableTo(number[], readonly A[])` is always false. For a generic
 * signature, the two types are compared part by part, with its type parameters
 * as wildcards. That can let through a value that TypeScript then refuses in
 * the call, which is an error there.
 *
 * With `standsFor`, `receiverType` is a type that was recovered with the type
 * parameters of a call left in it (`B[]`), and the question is whether it could
 * be passed if they were known: `B[]` could be a `number[]`, unless `B` is known
 * to stand for something else.
 */
export function receiverMatchesFirstParam(
  checker: ts.TypeChecker,
  receiverType: ts.Type,
  sig: ts.Signature,
  standsFor?: TypeArguments,
  // remove-in 0.7.0: this, with TS9054
  /** As in 0.5, which didn't compare the members of two types: a `Set` was no `Iterable<A>`. */
  isBefore = false
): boolean {
  const params = sig.getParameters();
  if (params.length === 0) return false;
  // A rest first parameter (`join(...paths: string[])`) is not a receiver
  // slot: its array type would swallow an array receiver, turning
  // `xs.join("/")` into node:path's `join(xs, "/")`.
  const decl =
    params.length === 1 && hasRestParameter(sig) ? params[0].valueDeclaration : undefined;
  if (decl && ts.isParameter(decl) && decl.dotDotDotToken) return false;
  const paramType = checker.getTypeOfSymbol(params[0]);
  if (checker.isTypeAssignableTo(receiverType, paramType)) return true;
  const typeParams = sig.getTypeParameters() ?? [];
  if (typeParams.length === 0 && !standsFor) return false;
  const matching: Matching = {
    checker,
    typeParams: new Set<ts.Type>(typeParams),
    standsFor,
    isBefore,
    compared: new ComparedTypes(),
  };
  return matchesErased(matching, receiverType, paramType);
}

/** What type parameters stand for; one that isn't in it can be anything. */
export interface TypeArguments {
  get(parameter: ts.Type): readonly ts.Type[] | undefined;
}

/**
 * How many arguments the rewrite of `recv.method(args)` passes: the receiver
 * plus the call's own. `undefined` when a spread argument makes the count
 * unknown, so no import is ruled out by it.
 */
export function rewrittenArgumentCount(call: ts.CallExpression): number | undefined {
  if (call.arguments.some(ts.isSpreadElement)) return undefined;
  return call.arguments.length + 1;
}

/**
 * Can `sig` be called with `count` arguments? Optional and defaulted
 * parameters may be left out; a rest parameter takes any number.
 */
export function acceptsArgumentCount(sig: ts.Signature, count: number): boolean {
  const params = sig.getParameters();
  // Whether one can be left out is in its declaration, which is only read if that matters (PEP-072).
  if (!hasRestParameter(sig) && count >= params.length) return count === params.length;
  let required = 0;
  let max = 0;
  for (const param of params) {
    const decl = param.valueDeclaration;
    if (decl && ts.isParameter(decl)) {
      if (decl.dotDotDotToken) return count >= required;
      if (!decl.questionToken && !decl.initializer) required++;
    } else {
      required++;
    }
    max++;
  }
  return count >= required && count <= max;
}

/**
 * Can `sig` be called as an extension of a value of type `receiver`, with `count` arguments in all, the
 * value included? Undefined: any number ({@link rewrittenArgumentCount}).
 */
export function takesExtensionCall(
  checker: ts.TypeChecker,
  sig: ts.Signature,
  receiver: ts.Type,
  count: number | undefined,
  standsFor?: TypeArguments,
  // remove-in 0.7.0: this, with TS9054
  isBefore?: boolean
): boolean {
  return (
    (count === undefined || acceptsArgumentCount(sig, count)) &&
    receiverMatchesFirstParam(checker, receiver, sig, standsFor, isBefore)
  );
}

/**
 * The return type of an uninstantiated generic signature, usable as the
 * receiver type of the next call in a chain. A type reference
 * (`Effect<B, E>`) is kept as it is: the next extension's first-parameter
 * match treats its type parameters as wildcards. A mapped type over a type
 * parameter (remeda's `ReorderedArray<T>`) or a conditional, indexed or
 * other deferred type over one (`Chunk<T, N>`) matches nothing as it stands,
 * so it is erased to what it is for the parameters' constraints: the mapped
 * type instantiated with them (its apparent type), the deferred type's base
 * constraint. That keeps the shape (an array, an object) and loses the
 * element types, so an extension that needs a specific element type is not
 * matched; the caller reports that call rather than leave it as written.
 * Undefined when there is nothing usable.
 */
export function eraseGenericReturnType(
  checker: ts.TypeChecker,
  type: ts.Type
): ts.Type | undefined {
  if (type.flags & ts.TypeFlags.TypeParameter) return type;
  const isMapped =
    type.flags & ts.TypeFlags.Object && (type as ts.ObjectType).objectFlags & ts.ObjectFlags.Mapped;
  if (!isMapped && !(type.flags & ts.TypeFlags.Instantiable)) return type;
  const erased = isMapped ? checker.getApparentType(type) : checker.getBaseConstraintOfType(type);
  if (!erased?.isUnion()) return erased;
  // `unknown[] | []` is an `unknown[]`. As a union, it has no method that takes a type parameter (`map`).
  const { types } = erased;
  return types.find((all) => types.every((t) => checker.isTypeAssignableTo(t, all))) ?? erased;
}

/**
 * What the type parameters of a signature stand for in a call that passes a
 * value of `arg` for a parameter of the type `param`, as far as the form of
 * `param` shows it: `[A, User]` for `readonly A[]`, given a `User[]`. The
 * public checker API can't be asked for that.
 */
export function inferredFrom(
  checker: ts.TypeChecker,
  param: ts.Type,
  arg: ts.Type,
  depth = 0,
  read = new Map<ts.Type, Map<ts.Type, number>>()
): Array<[parameter: ts.Type, type: ts.Type]> {
  if (depth > 8 || param === arg) return [];
  if (param.flags & ts.TypeFlags.TypeParameter) return [[param, arg]];
  // Each method of a `Query<T>` that returns one shows the same again.
  const depths = read.get(param) ?? new Map<ts.Type, number>();
  if ((depths.get(arg) ?? Infinity) <= depth) return [];
  read.set(param, depths.set(arg, depth));
  const next = (p: ts.Type | undefined, a: ts.Type | undefined) =>
    p && a ? inferredFrom(checker, p, a, depth + 1, read) : [];
  if (param.isUnion() && arg.isUnion()) {
    // `A | undefined`, given `User | undefined`: the `A` is a `User`.
    const others = arg.types.filter((part) => !param.types.includes(part));
    if (others.length < arg.types.length) return others.flatMap((part) => next(param, part));
  }
  // `T | ((before: T) => T)`: what a function takes can show another `T` than the rest does, and isn't read.
  const some = checker.getNonNullableType(param);
  const takes = ({ parameters }: ts.Signature): boolean => parameters.length > 0;
  if (some.isUnion() && some.types.some((part) => part.getCallSignatures().some(takes))) return [];
  if (param.isUnionOrIntersection()) return param.types.flatMap((part) => next(part, arg));
  // `readonly A[]`, given `User[] | Money[]`: each of them shows an `A`.
  if (arg.isUnion()) return arg.types.flatMap((part) => next(param, part));
  if (isReferenceType(param) && isReferenceType(arg) && param.target === arg.target) {
    const args = checker.getTypeArguments(arg);
    return checker.getTypeArguments(param).flatMap((p, i) => next(p, args[i]));
  }
  if (checker.isArrayType(param) || checker.isTupleType(param)) {
    return next(
      checker.getIndexTypeOfType(param, ts.IndexKind.Number),
      checker.getIndexTypeOfType(arg, ts.IndexKind.Number)
    );
  }
  if (!(param.flags & ts.TypeFlags.Object)) return [];
  // An overloaded function can return what any of its signatures says.
  const nextReturned = ([sig]: readonly ts.Signature[], given: readonly ts.Signature[]) =>
    given.flatMap((other) =>
      next(sig && checker.getReturnTypeOfSignature(sig), checker.getReturnTypeOfSignature(other))
    );
  return [
    ...checker
      .getIndexInfosOfType(param)
      .flatMap(({ keyType, type }) =>
        (typesByKey(checker, arg, keyType) ?? []).flatMap((own) => next(type, own))
      ),
    ...nextReturned(param.getCallSignatures(), arg.getCallSignatures()),
    // `make: new (n: number) => T`, given a class.
    ...nextReturned(param.getConstructSignatures(), arg.getConstructSignatures()),
    ...param.getProperties().flatMap((property) => {
      const own = propertyLike(checker, arg, property);
      return own ? next(checker.getTypeOfSymbol(property), checker.getTypeOfSymbol(own)) : [];
    }),
  ];
}

/** The property of `type` with the name of `property`. The checker doesn't find a `[Symbol.iterator]` by its name. */
function propertyLike(
  checker: ts.TypeChecker,
  type: ts.Type,
  property: ts.Symbol
): ts.Symbol | undefined {
  const { name, escapedName } = property;
  if (!name.startsWith("__")) return checker.getPropertyOfType(type, name);
  return checker.getPropertiesOfType(type).find((own) => own.escapedName === escapedName);
}

/**
 * What `type` has by the keys of an index signature for `keyType` (`Record<string, T>`, `ArrayLike<T>`).
 * Undefined if it has no such keys. As for TypeScript, a type that is written as a list of its fields
 * (an object literal's, for one) has them for its keys.
 */
function typesByKey(
  checker: ts.TypeChecker,
  type: ts.Type,
  keyType: ts.Type
): ts.Type[] | undefined {
  // A `Record<string, T>` has a `T` by every number too, and by every `id${number}`.
  const isKeyOf = (key: ts.Type, all: ts.Type): boolean =>
    checker.isTypeAssignableTo(key, all) ||
    ((all.flags & ts.TypeFlags.String) !== 0 && (key.flags & ts.TypeFlags.Number) !== 0);
  const infos = checker.getIndexInfosOfType(type);
  const own = infos.filter((info) => isKeyOf(keyType, info.keyType));
  if (own.length > 0) return own.map((info) => info.type);
  if (!isListOfFields(type)) return undefined;
  const isNumber = (keyType.flags & ts.TypeFlags.Number) !== 0;
  const fields = type.getProperties().filter(({ name }) => {
    // `[Symbol.iterator]`
    if (name.startsWith("__@")) return false;
    return isNumber
      ? String(Number(name)) === name
      : isKeyOf(checker.getStringLiteralType(name), keyType);
  });
  // An optional field that isn't there has no value by its key, except by a number: that asks like an array.
  const typesOf = (field: ts.Symbol): readonly ts.Type[] => {
    const type = checker.getTypeOfSymbol(field);
    if (isNumber || !(field.flags & ts.SymbolFlags.Optional) || !type.isUnion()) return [type];
    return type.types.filter((part) => !(part.flags & ts.TypeFlags.Undefined));
  };
  return [
    ...infos.filter((info) => isKeyOf(info.keyType, keyType)).map((info) => info.type),
    ...fields.flatMap(typesOf),
  ];
}

/** An interface or a class can get more fields elsewhere, and a function isn't a list of them. */
function isListOfFields(type: ts.Type): boolean {
  if (type.isIntersection()) return type.types.every(isListOfFields);
  const { TypeLiteral, ObjectLiteral, Enum, ValueModule, Class } = ts.SymbolFlags;
  const flags = type.symbol?.flags ?? 0;
  const isClosed = (flags & (TypeLiteral | ObjectLiteral | Enum | ValueModule)) !== 0;
  // An instance of a class with a namespace of its name has the symbol of both.
  if (!isClosed || flags & Class) return false;
  return type.getCallSignatures().length + type.getConstructSignatures().length === 0;
}

function isReferenceType(type: ts.Type): type is ts.TypeReference {
  return (
    (type.flags & ts.TypeFlags.Object) !== 0 &&
    ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0
  );
}

/** `unknown` is also what a deferred type is erased to (`eraseGenericReturnType`). */
const OPEN = ts.TypeFlags.InstantiableNonPrimitive | ts.TypeFlags.Unknown;

/** What stays the same while a receiver is matched against a parameter's type. */
interface Matching {
  checker: ts.TypeChecker;
  /** The wildcards: each stands for anything that its constraint allows. */
  typeParams: Pick<ReadonlySet<ts.Type>, "has">;
  /** Those in the receiver, where {@link matchesSignature} compares the other way around. */
  inReceiver?: Pick<ReadonlySet<ts.Type>, "has">;
  /** For the type parameters left in the receiver; without it, they are only what they extend. */
  standsFor: TypeArguments | undefined;
  /** Without {@link matchesMembers}. */
  isBefore: boolean;
  compared: ComparedTypes;
}

/** Could `recv` be passed as `param`, if the wildcards in it were known? */
function matchesErased(matching: Matching, recv: ts.Type, param: ts.Type, depth = 0): boolean {
  if (depth > 8) return false;
  const { checker, typeParams } = matching;
  // What can be passed as `A` can be as what `A` extends, which is asked below.
  const isAskedBelow = typeParams.has(param) && (recv.flags & OPEN) === 0;
  if (!isAskedBelow && checker.isTypeAssignableTo(recv, param)) return true;
  return matchesByParts(matching, recv, param, depth);
}

/** {@link matchesErased}, where `recv` can't be passed as `param` as they are. */
function matchesByParts(matching: Matching, recv: ts.Type, param: ts.Type, depth: number): boolean {
  if (depth > 8) return false;
  const { checker, typeParams, standsFor } = matching;
  const next = (r: ts.Type, p: ts.Type) => matchesErased(matching, r, p, depth + 1);
  if (standsFor && recv.flags & OPEN) {
    return standsFor.get(recv)?.some((type) => next(type, param)) ?? true;
  }

  if (param.flags & ts.TypeFlags.TypeParameter) {
    if (!typeParams.has(param)) return false;
    const constraint = checker.getBaseConstraintOfType(param);
    if (!constraint || constraint.flags & (ts.TypeFlags.Unknown | ts.TypeFlags.Any)) return true;
    // `{}` is the base constraint the checker reports for an unconstrained
    // parameter in some positions; it accepts every non-nullish receiver.
    return next(recv, constraint);
  }
  if (recv.isUnion()) return recv.types.every((t) => next(t, param));
  // A type that could be passed as one of them could be passed as `param`.
  if (param.isUnion()) {
    return param.types.some((t) => matchesByParts(matching, recv, t, depth + 1));
  }
  if (param.isIntersection()) return param.types.every((t) => next(recv, t));
  // `param` can take a part that it refuses the whole for: `{ a?: A }` takes `{}`, but not `{} & { b: B }`.
  // Nor for a type with an index signature: `{ brand: 1 }` fits a `Record<string, A>`, but the array beside
  // it in `readonly A[] & { brand: 1 }` doesn't. An array fits by one part, and is faster to compare so.
  const isByKeys = !checker.isArrayType(param) && checker.getIndexInfosOfType(param).length > 0;
  if (recv.isIntersection() && !isByKeys && recv.types.some((t) => next(t, param))) return true;

  if (checker.isArrayType(param)) {
    const recvIsArray = checker.isArrayType(recv);
    const recvIsTuple = checker.isTupleType(recv);
    // A class that extends `Array` has its members.
    if (!recvIsArray && !recvIsTuple) return matchesMembers(matching, recv, param);
    const paramReadonly = param.getSymbol()?.getName() === "ReadonlyArray";
    const recvReadonly = recvIsTuple
      ? ((recv as ts.TypeReference).target as ts.TupleType).readonly
      : recv.getSymbol()?.getName() === "ReadonlyArray";
    if (recvReadonly && !paramReadonly) return false;
    const [paramElem] = checker.getTypeArguments(param as ts.TypeReference);
    const recvElem = checker.getIndexTypeOfType(recv, ts.IndexKind.Number);
    if (!paramElem || !recvElem) return true;
    return next(recvElem, paramElem);
  }

  // Same generic interface/class (`Box<A>` vs `Box<number>`): match type arguments pairwise.
  if (isReferenceType(param) && isReferenceType(recv) && param.target === recv.target) {
    const pArgs = checker.getTypeArguments(param);
    const rArgs = checker.getTypeArguments(recv);
    if (pArgs.length !== rArgs.length) return false;
    return pArgs.every((p, i) => next(rArgs[i], p));
  }

  return matchesMembers(matching, recv, param);
}

/**
 * The pairs of types whose members were compared for one receiver, so that a comparison ends, and isn't made twice.
 * The wildcards aren't part of a pair: they are in `param`, or in `recv` where {@link matchesSignature} turns
 * a comparison around, so a pair that has one is met in one direction only.
 */
class ComparedTypes {
  private readonly fitting: Array<readonly [recv: ts.Type, param: ts.Type]> = [];
  private readonly others = new Map<ts.Type, Set<ts.Type>>();
  private readonly open: ts.Type[] = [];

  /** `compare()`, once for a pair. It is true for a pair that is being compared, as it is for TypeScript. */
  answer(recv: ts.Type, param: ts.Type, compare: () => boolean): boolean {
    if (this.fitting.some(([r, p]) => r === recv && p === param)) return true;
    if (this.others.get(param)?.has(recv)) return false;
    // `interface Nested<A> { inner: Nested<A[]> }` goes on with new types without end.
    if (this.open.filter((type) => type.symbol === param.symbol).length > 2) return true;
    const before = this.fitting.length;
    this.fitting.push([recv, param]);
    this.open.push(param);
    const fits = compare();
    this.open.pop();
    if (!fits) {
      // A no takes back each yes from inside, which can rest on this pair.
      this.fitting.length = before;
      this.others.set(param, (this.others.get(param) ?? new Set()).add(recv));
    }
    return fits;
  }
}

/**
 * Has `recv` the members of `param`, an object type of another declaration (`Iterable<A>`, given a class with a
 * `[Symbol.iterator]`)? Assignability would say it, but `param` can't be instantiated with what its type
 * parameters stand for, so its members are matched one by one.
 */
function matchesMembers(matching: Matching, recv: ts.Type, param: ts.Type): boolean {
  const { checker, compared, isBefore } = matching;
  if (isBefore || !(param.flags & ts.TypeFlags.Object)) return false;
  // A string has the members of `String`.
  const own = checker.getApparentType(recv);
  // The parts of `{ value: string } & { id: number }` can have the members between them.
  if (!(own.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) return false;
  const next = (r: ts.Type, p: ts.Type) => matchesErased(matching, r, p);

  const wanted = param.getProperties().map((property) => ({
    property,
    given: propertyLike(checker, own, property),
  }));
  const indexInfos = checker.getIndexInfosOfType(param);
  const kinds = [ts.SignatureKind.Call, ts.SignatureKind.Construct];
  const signatures = kinds.flatMap((kind) =>
    checker.getSignaturesOfType(param, kind).map((sig) => ({ sig, kind }))
  );
  // Of a type with optional members only, a value has to have one. One without members that show (`Record<K, A[]>`,
  // which a generic method returns) says nothing here, but what it is written with can.
  if (indexInfos.length + signatures.length === 0 && !wanted.some(({ given }) => given)) {
    const args = recv.aliasTypeArguments;
    if (wanted.length > 0 || !args || recv.aliasSymbol !== param.aliasSymbol) return false;
    return compared.answer(recv, param, () =>
      param.aliasTypeArguments!.every((p, i) => next(args[i], p))
    );
  }
  const isClass = [own, param].some((type) => (type.symbol?.flags ?? 0) & ts.SymbolFlags.Class);
  if (!wanted.every(({ property, given }) => canBeProperty(property, given, isClass))) return false;

  return compared.answer(own, param, () => {
    const hasProperties = wanted.every(
      ({ property, given }) =>
        !given || next(checker.getTypeOfSymbol(given), checker.getTypeOfSymbol(property))
    );
    if (!hasProperties) return false;
    const hasSignatures = signatures.every(({ sig, kind }) =>
      checker.getSignaturesOfType(own, kind).some((given) => matchesSignature(matching, given, sig))
    );
    if (!hasSignatures) return false;
    return indexInfos.every(({ keyType, type }) => {
      const held = typesByKey(checker, own, keyType);
      return held !== undefined && held.every((each) => next(each, type));
    });
  });
}

/** Can `given`, what a value has by the name of `property`, be that property, whatever its type? */
function canBeProperty(
  property: ts.Symbol,
  given: ts.Symbol | undefined,
  /** Is one of them a class's? Else no declaration has to be read (PEP-072). */
  isOfClass: boolean
): boolean {
  const isOptional = (symbol: ts.Symbol) => (symbol.flags & ts.SymbolFlags.Optional) !== 0;
  if (!given) return isOptional(property);
  if (isOptional(given) && !isOptional(property)) return false;
  if (!isOfClass) return true;
  // A private or protected member is only itself, in the class or one that extends it.
  const isHidden = (symbol: ts.Symbol) =>
    symbol.declarations?.some(
      (decl) =>
        ts.getCombinedModifierFlags(decl) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)
    ) ?? false;
  if (!isHidden(property) && !isHidden(given)) return true;
  return property.declarations?.[0] === given.declarations?.[0];
}

/** Could the function `given` be passed for one with the signature `sig`? Each can have type parameters of its own. */
function matchesSignature(matching: Matching, given: ts.Signature, sig: ts.Signature): boolean {
  const { checker, typeParams, standsFor } = matching;
  const wanted = sig.getParameters();
  const isRest = (of: ts.Signature, i: number) =>
    i === of.getParameters().length - 1 && hasRestParameter(of);
  const takesMore = given.getParameters().length > wanted.length && !hasRestParameter(sig);
  if (takesMore && !acceptsArgumentCount(given, wanted.length)) return false;
  const own = new Set<ts.Type>(sig.getTypeParameters());
  const isWildcard = (type: ts.Type) => own.has(type) || typeParams.has(type);
  const forBoth: Matching = {
    ...matching,
    typeParams: { has: isWildcard },
    standsFor: given.getTypeParameters() ? (standsFor ?? ANYTHING) : standsFor,
  };
  // The other way around, the wildcards are in what is passed.
  const turned: Matching = {
    ...matching,
    typeParams: matching.inReceiver ?? new Set(),
    inReceiver: { has: isWildcard },
    standsFor: {
      get: (type) => {
        if (!isWildcard(type)) return forBoth.standsFor?.get(type);
        const constraint = checker.getBaseConstraintOfType(type);
        return constraint && !(constraint.flags & ts.TypeFlags.Unknown) ? [constraint] : undefined;
      },
    },
  };
  const takesMatch = given.getParameters().every((param, i) => {
    // TypeScript compares the rest, a `...xs: number[]` with an `n: number` too, when it checks the call.
    if (!wanted[i] || isRest(given, i) !== isRest(sig, i)) return true;
    const [taken, passed] = [param, wanted[i]].map((p) => checker.getTypeOfSymbol(p));
    // Either way: TypeScript does so for methods, and what `A extends Id` stands for can be less than any `Id`.
    // For a function it goes one way only, which is an error at the call.
    return matchesErased(forBoth, taken, passed) || matchesErased(turned, passed, taken);
  });
  if (!takesMatch) return false;
  const returned = checker.getReturnTypeOfSignature(sig);
  if (returned.flags & ts.TypeFlags.Void) return true;
  return matchesErased(forBoth, checker.getReturnTypeOfSignature(given), returned);
}

const ANYTHING: TypeArguments = { get: () => undefined };
