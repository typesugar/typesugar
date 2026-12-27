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
  return matchesErased(
    checker,
    receiverType,
    paramType,
    new Set<ts.Type>(typeParams),
    standsFor,
    0
  );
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
  // `Record<string, T>` or `ArrayLike<T>`: what `arg` has by such a key shows a `T`. The fields of an object
  // literal count, as they do for TypeScript.
  const literal = ts.SymbolFlags.TypeLiteral | ts.SymbolFlags.ObjectLiteral;
  const fields = (arg.symbol?.flags ?? 0) & literal ? arg.getProperties() : [];
  const held = [
    ...checker.getIndexInfosOfType(arg).map(({ keyType, type }) => ({ keyType, type })),
    ...fields.map((field) => ({
      keyType: checker.getStringLiteralType(field.name),
      type: checker.getTypeOfSymbol(field),
    })),
  ];
  const isKeyOf = (key: ts.Type, all: ts.Type): boolean =>
    checker.isTypeAssignableTo(key, all) || (all.flags & ts.TypeFlags.String) !== 0;
  return [
    ...checker
      .getIndexInfosOfType(param)
      .flatMap(({ keyType, type }) =>
        held.flatMap((own) => (isKeyOf(own.keyType, keyType) ? next(type, own.type) : []))
      ),
    ...nextReturned(param.getCallSignatures(), arg.getCallSignatures()),
    // `make: new (n: number) => T`, given a class.
    ...nextReturned(param.getConstructSignatures(), arg.getConstructSignatures()),
    ...param.getProperties().flatMap((property) => {
      const own = checker.getPropertyOfType(arg, property.name);
      return own ? next(checker.getTypeOfSymbol(property), checker.getTypeOfSymbol(own)) : [];
    }),
  ];
}

function isReferenceType(type: ts.Type): type is ts.TypeReference {
  return (
    (type.flags & ts.TypeFlags.Object) !== 0 &&
    ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0
  );
}

/** `unknown` is also what a deferred type is erased to (`eraseGenericReturnType`). */
const OPEN = ts.TypeFlags.InstantiableNonPrimitive | ts.TypeFlags.Unknown;

/** Structural match of `recv` against `param`, treating `typeParams` as wildcards bounded by their constraints. */
function matchesErased(
  checker: ts.TypeChecker,
  recv: ts.Type,
  param: ts.Type,
  typeParams: Pick<ReadonlySet<ts.Type>, "has">,
  /** For the ones left in `recv`; without it, they are only what they extend. */
  standsFor: TypeArguments | undefined,
  depth: number
): boolean {
  if (depth > 8) return false;
  // What can be passed as `A` can be as what `A` extends, which is asked below.
  const isAskedBelow = typeParams.has(param) && (recv.flags & OPEN) === 0;
  if (!isAskedBelow && checker.isTypeAssignableTo(recv, param)) return true;
  return matchesByParts(checker, recv, param, typeParams, standsFor, depth);
}

/** {@link matchesErased}, where `recv` can't be passed as `param` as they are. */
function matchesByParts(
  ...[checker, recv, param, typeParams, standsFor, depth]: Parameters<typeof matchesErased>
): boolean {
  if (depth > 8) return false;
  const next = (r: ts.Type, p: ts.Type) =>
    matchesErased(checker, r, p, typeParams, standsFor, depth + 1);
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
    return param.types.some((t) =>
      matchesByParts(checker, recv, t, typeParams, standsFor, depth + 1)
    );
  }
  if (param.isIntersection()) return param.types.every((t) => next(recv, t));
  // `param` can take a part that it refuses the whole for: `{ a?: A }` takes `{}`, but not `{} & { b: B }`.
  if (recv.isIntersection()) return recv.types.some((t) => next(t, param));

  if (checker.isArrayType(param)) {
    const recvIsArray = checker.isArrayType(recv);
    const recvIsTuple = checker.isTupleType(recv);
    if (!recvIsArray && !recvIsTuple) return false;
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

  return false;
}
