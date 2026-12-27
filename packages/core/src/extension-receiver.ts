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
 * `isTypeAssignableTo(number[], readonly A[])` is always false — which is why
 * every generic extension (`arr.head()`, `arr.chunk(2)`) was silently left
 * un-rewritten. For a generic signature, fall back to matching against the
 * parameter type with its type parameters erased to their constraints.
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
  standsFor?: TypeArguments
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
  depth = 0
): Array<[parameter: ts.Type, type: ts.Type]> {
  if (depth > 8 || param === arg) return [];
  if (param.flags & ts.TypeFlags.TypeParameter) return [[param, arg]];
  const next = (p: ts.Type | undefined, a: ts.Type | undefined) =>
    p && a ? inferredFrom(checker, p, a, depth + 1) : [];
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
 * Undefined if it has no such keys. The fields of an object literal count, as they do for TypeScript.
 */
function typesByKey(
  checker: ts.TypeChecker,
  type: ts.Type,
  keyType: ts.Type
): ts.Type[] | undefined {
  const literal = ts.SymbolFlags.TypeLiteral | ts.SymbolFlags.ObjectLiteral;
  const isLiteral = ((type.symbol?.flags ?? 0) & literal) !== 0;
  const fields = isLiteral ? type.getProperties() : [];
  const held = [
    ...checker.getIndexInfosOfType(type),
    ...fields.map((field) => ({
      keyType: checker.getStringLiteralType(field.name),
      type: checker.getTypeOfSymbol(field),
    })),
  ];
  const isString = ({ flags }: ts.Type): boolean => (flags & ts.TypeFlags.String) !== 0;
  // A `Record<string, T>` has a `T` by every number too, and by every `id${number}`.
  const isKey = (key: ts.Type): boolean =>
    isString(keyType) ||
    isString(key) ||
    checker.isTypeAssignableTo(key, keyType) ||
    checker.isTypeAssignableTo(keyType, key);
  const types = held.filter((own) => isKey(own.keyType)).map((own) => own.type);
  return types.length > 0 || isLiteral ? types : undefined;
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
  /** For the type parameters left in the receiver; without it, they are only what they extend. */
  standsFor: TypeArguments | undefined;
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
  if (recv.isIntersection() && recv.types.some((t) => next(t, param))) return true;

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

/** The pairs of types whose members are compared for one receiver, which end a comparison that goes round. */
class ComparedTypes {
  private readonly answers = new Map<ts.Type, Map<ts.Type, boolean>>();
  private readonly open: ts.Type[] = [];

  /** `compare()`, once for a pair. It is true for a pair that is being compared, as it is for TypeScript. */
  answer(recv: ts.Type, param: ts.Type, compare: () => boolean): boolean {
    const forParam = this.answers.get(param) ?? new Map<ts.Type, boolean>();
    this.answers.set(param, forParam);
    const known = forParam.get(recv);
    if (known !== undefined) return known;
    // `interface Nested<A> { inner: Nested<A[]> }` goes on with new types without end.
    if (this.open.filter((type) => type.symbol === param.symbol).length > 2) return true;
    forParam.set(recv, true);
    this.open.push(param);
    const fits = compare();
    this.open.pop();
    forParam.set(recv, fits);
    return fits;
  }
}

/**
 * Has `recv` the members of `param`, an object type of another declaration (`Iterable<A>`, given a class with a
 * `[Symbol.iterator]`)? Assignability would say it, but `param` can't be instantiated with what its type
 * parameters stand for, so its members are matched one by one.
 */
function matchesMembers(matching: Matching, recv: ts.Type, param: ts.Type): boolean {
  const { checker, compared } = matching;
  if (!(param.flags & ts.TypeFlags.Object)) return false;
  // A string has the members of `String`.
  const own = checker.getApparentType(recv);
  if (!(own.flags & ts.TypeFlags.Object)) return false;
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
  // Of a type with optional members only, a value has to have one. One without members that show (`Partial<T>`)
  // says nothing here.
  if (indexInfos.length + signatures.length === 0 && !wanted.some(({ given }) => given))
    return false;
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
    typeParams: new Set(),
    standsFor: {
      get: (type) => {
        if (!isWildcard(type)) return forBoth.standsFor?.get(type);
        const constraint = checker.getBaseConstraintOfType(type);
        return constraint && !(constraint.flags & ts.TypeFlags.Unknown) ? [constraint] : undefined;
      },
    },
  };
  const takesMatch = given.getParameters().every((param, i) => {
    if (!wanted[i] || isRest(given, i) !== isRest(sig, i)) return true;
    const [taken, passed] = [param, wanted[i]].map((p) => checker.getTypeOfSymbol(p));
    // TypeScript compares the parameters of methods both ways.
    return matchesErased(forBoth, taken, passed) || matchesErased(turned, passed, taken);
  });
  if (!takesMatch) return false;
  const returned = checker.getReturnTypeOfSignature(sig);
  if (returned.flags & ts.TypeFlags.Void) return true;
  return matchesErased(forBoth, checker.getReturnTypeOfSignature(given), returned);
}

const ANYTHING: TypeArguments = { get: () => undefined };
