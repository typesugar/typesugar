/**
 * The second and later types of a generic instance: does `SetLike<Set<A>, A>`, with `A` known from
 * the first type, fit where a `SetLike<Set<number>, unknown>` is asked for?
 *
 * Only a type that exists can be compared, and none can be made: the checker layer for TypeScript 7
 * has no call for that. So of a type that has `A` in it, such as `A[]`, this tells what it surely
 * isn't, to choose between several instances. The one that is chosen goes into the call, and there
 * TypeScript says whether it fits.
 */

import * as ts from "typescript";
import { hasUnknownKeys } from "@typesugar/core";
import type { GenericInstance } from "./generic-instance.js";
import { isOptional } from "./one-type.js";
import {
  otherFit,
  typeParameterUses,
  type TypeParameterUses,
  type WantedArgument,
} from "./type-arguments.js";
import {
  COVERS,
  EXACT,
  hasParameter,
  hasWorkedOutPart,
  isComparable,
  matchHead,
  type Bindings,
  type Fit,
} from "./type-matching.js";
import type { TypeclassRef } from "./typeclass-identity.js";

/**
 * `own`, one of the later types of a generic instance, where nothing has to be made for it: a type
 * parameter is what it stands for, and a type without any is itself.
 */
export function knownType(
  checker: ts.TypeChecker,
  own: ts.Type,
  params: readonly ts.Type[],
  bound: Bindings
): ts.Type | undefined {
  const isFixed = () =>
    isComparable(checker, own, params) && !params.some((p) => hasParameter(checker, own, p));
  return bound.get(own) ?? (isFixed() ? own : undefined);
}

/**
 * How well a generic instance fits `others`, the second and later types that are asked for: `K` of
 * `SetLike<Set<K>, K>`, which is `bound` by the first. Undefined if one doesn't fit.
 */
export function genericOtherFits(
  checker: ts.TypeChecker,
  tc: TypeclassRef,
  { head: { rest }, params }: GenericInstance,
  bound: Bindings,
  others: readonly WantedArgument[]
): readonly Fit[] | undefined {
  let allUses: readonly TypeParameterUses[] | undefined;
  const usesOf = (i: number) => () =>
    (allUses ??= typeParameterUses(checker, tc, undefined, undefined))[i + 1];
  const fits = others.map((asked, i): Fit | undefined => {
    const own = rest[i];
    if (!own) return COVERS;
    const known = knownType(checker, own, params, bound);
    const { type, unchecked, fromEmpty } = asked;
    if (known) {
      const fit = otherFit(checker, [known], usesOf(i), asked);
      const uses = usesOf(i)();
      // Of a `Partial<B>`, `seen` doesn't say whether the instance goes with the call.
      const isUnclear = !!uses?.isPart && uses.seen.length === 0;
      if (fit || unchecked || !isUnclear) return fit;
    }
    if (!type) return COVERS;
    if (matchHead(checker, own, type, params, new Map(bound))) return EXACT;
    // Of what is worked out from the first type, such as `keyof R`, the writer has to know what it is.
    if (unchecked && !hasWorkedOutPart(checker, own, params)) return undefined;
    // A `null` that is passed says nothing of the type that it may stand for.
    const said = fromEmpty ? checker.getNonNullableType(type) : type;
    return mayGoWith(checker, own, said, bound, true) ? COVERS : undefined;
  });
  return fits.every((fit) => fit !== undefined) ? fits : undefined;
}

/** Could one of `a` and `b` serve as the other? Which way isn't known: a member gives it or takes it. */
function mayGoWith(
  checker: ts.TypeChecker,
  a: ts.Type,
  b: ts.Type,
  bound: Bindings,
  withTypes: boolean
): boolean {
  return mayBe(checker, a, b, bound, withTypes) || mayBe(checker, b, a, bound, withTypes);
}

/**
 * Could a value of the type `given` be one of `needed`? `bound` says what a type parameter stands
 * for, and anything can stand for `void`. `withTypes` as for {@link hasMembers}.
 */
function mayBe(
  checker: ts.TypeChecker,
  a: ts.Type,
  b: ts.Type,
  bound: Bindings,
  withTypes: boolean
): boolean {
  const known = (t: ts.Type): ts.Type => bound.get(t) ?? t;
  const [given, needed] = [known(a), known(b)];
  const again = (g: ts.Type, n: ts.Type): boolean => mayBe(checker, g, n, bound, withTypes);
  const { Any, Unknown, Never, Void, Instantiable } = ts.TypeFlags;
  const isOpen = (t: ts.Type): boolean =>
    (t.flags & (Any | Unknown | Never | Void | Instantiable)) !== 0 || hasUnknownKeys(checker, t);
  // `A & { id: string }` has the members of what `A` stands for too.
  const partsOf = (t: ts.Type): ts.Type[] =>
    t.isIntersection() ? t.types.flatMap((part) => partsOf(known(part))) : [t];
  const parts = partsOf(given);
  if (parts.some(isOpen) || isOpen(needed)) return true;
  if (given.isUnion()) return given.types.some((t) => again(t, needed));
  if (needed.isUnion()) return needed.types.some((t) => again(given, t));
  if (parts.length > 1 && parts.some((t) => again(t, needed))) return true;
  // `string` or `object`: it has no type parameter in it.
  if (!isObject(needed)) return checker.isTypeAssignableTo(given, needed);
  if (isFunction(needed) && !parts.some(isFunction)) return false;
  return hasMembers(checker, given, parts, needed, bound, withTypes);
}

/**
 * Has `given`, an intersection of `parts` or the one that there is, the members of `needed`? With
 * `withTypes`, they have to go together by their types too, as far as those show it without the types
 * of their own members: a type can go on without end, and one level tells an `A[]` from an `A`.
 */
function hasMembers(
  checker: ts.TypeChecker,
  given: ts.Type,
  parts: readonly ts.Type[],
  needed: ts.Type,
  bound: Bindings,
  withTypes: boolean
): boolean {
  // By its escaped name, a member can be `[Symbol.iterator]` too.
  const own = new Map(
    parts.flatMap((part) => part.getApparentProperties().map((p) => [p.escapedName, p]))
  );
  // A member that several parts have is of all their types, and `own` has one of them. What a
  // function takes and gives only TypeScript can say.
  const mayMatch = (g: ts.Type | undefined, n: ts.Type | undefined): boolean =>
    !withTypes ||
    parts.length > 1 ||
    !g ||
    !n ||
    isFunction(g) ||
    isFunction(n) ||
    mayGoWith(checker, g, n, bound, false);
  return (
    mayMatch(given.getNumberIndexType(), needed.getNumberIndexType()) &&
    needed.getProperties().every((n) => {
      // `getPropertyOfType` has what every object has too, such as `toString`.
      const g = own.get(n.escapedName) ?? checker.getPropertyOfType(given, n.name);
      return g ? mayMatch(checker.getTypeOfSymbol(g), checker.getTypeOfSymbol(n)) : isOptional(n);
    })
  );
}

const isObject = (t: ts.Type): boolean =>
  (t.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) !== 0;
const isFunction = (t: ts.Type): boolean => t.getCallSignatures().length > 0;
