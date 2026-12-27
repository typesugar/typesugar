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
import { hasParameter, isComparable, matchHead, type Bindings, type Fit } from "./type-matching.js";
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
    if (!own) return 1;
    const known = knownType(checker, own, params, bound);
    if (known) return otherFit(checker, [known], usesOf(i), asked);
    const { type, by } = asked;
    if (!type) return 1;
    if (matchHead(checker, own, type, params, new Map(bound))) return 3;
    if (by === "written" && isComparable(checker, own, params)) return undefined;
    return mayBe(checker, own, type) || mayBe(checker, type, own) ? 1 : undefined;
  });
  return fits.every((fit) => fit !== undefined) ? fits : undefined;
}

/**
 * Could a value of the type `given` be one of `needed`? By which members the two have: what is in
 * them only TypeScript can say.
 */
function mayBe(checker: ts.TypeChecker, given: ts.Type, needed: ts.Type): boolean {
  const { Any, Unknown, Never, Void, Instantiable, NonPrimitive } = ts.TypeFlags;
  const isOpen = (t: ts.Type): boolean =>
    (t.flags & (Any | Unknown | Never | Void | Instantiable)) !== 0 || hasUnknownKeys(checker, t);
  if (isOpen(given) || isOpen(needed)) return true;
  if (given.isUnion()) return given.types.some((t) => mayBe(checker, t, needed));
  if (needed.isUnion()) return needed.types.some((t) => mayBe(checker, given, t));
  if (!isObject(given)) return checker.isTypeAssignableTo(given, needed);
  if (needed.flags & NonPrimitive) return true;
  const calls = (t: ts.Type): number => t.getCallSignatures().length;
  // By its escaped name, a member can be `[Symbol.iterator]` too.
  const names = new Set(given.getApparentProperties().map((p) => p.escapedName));
  return (
    isObject(needed) &&
    (calls(needed) === 0 || calls(given) > 0) &&
    needed.getProperties().every((n) => isOptional(n) || names.has(n.escapedName))
  );
}

const isObject = (t: ts.Type): boolean =>
  (t.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) !== 0;
