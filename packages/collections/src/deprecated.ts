// remove-in 0.7.0: this file, deprecated.test.ts, the exports from index.ts, HashSet.toArray and HashMap.getOrElse

/**
 * Names from before PEP-079. The functions take any JavaScript iterable now, and
 * ignore the instance that an old call passes last.
 */

import type { Eq } from "@typesugar/std";
import type { Seq } from "./typeclasses.js";
import { contains } from "./derived.js";
import { arraySeqOf } from "./instances.js";

// remove-in 0.7.0: this
/** @deprecated Leave it out: every function that took it takes an iterable. */
export const arrayIterableOnce: unknown = undefined;
// remove-in 0.7.0: this
/** @deprecated Leave it out: every function that took it takes an iterable. */
export const arrayIterable: unknown = undefined;
// remove-in 0.7.0: this
/** @deprecated Leave it out: every function that took it takes an iterable. */
export const stringIterable: unknown = undefined;
// remove-in 0.7.0: this
/** @deprecated Write `arraySeqOf()`. */
export const arraySeq: Seq<unknown[], unknown> = arraySeqOf<unknown>();

// remove-in 0.7.0: this
/** @deprecated Write `for (const x of xs)`. */
export function forEach<A>(xs: Iterable<A>, f: (a: A) => void, _instance?: unknown): void {
  for (const x of xs) f(x);
}

// remove-in 0.7.0: this
/** @deprecated Write `[...xs]`. */
export function toArray<A>(xs: Iterable<A>, _instance?: unknown): A[] {
  return [...xs];
}

// remove-in 0.7.0: this
/** @deprecated Write `[...xs].find(p)`. */
export function find<A>(xs: Iterable<A>, p: (a: A) => boolean, _instance?: unknown): A | undefined {
  for (const x of xs) if (p(x)) return x;
  return undefined;
}

// remove-in 0.7.0: this
/** @deprecated Write `[...xs].some(p)`. */
export function exists<A>(xs: Iterable<A>, p: (a: A) => boolean, _instance?: unknown): boolean {
  for (const x of xs) if (p(x)) return true;
  return false;
}

// remove-in 0.7.0: this
/** @deprecated Write `[...xs].every(p)`. */
export function forAll<A>(xs: Iterable<A>, p: (a: A) => boolean, _instance?: unknown): boolean {
  return !exists(xs, (x) => !p(x));
}

// remove-in 0.7.0: this
/** @deprecated Write `[...xs].length`, or the collection's `size`. */
export function count(xs: Iterable<unknown>, _instance?: unknown): number {
  return [...xs].length;
}

// remove-in 0.7.0: this
/** @deprecated Write `[...xs].reduce((a, b) => a + b, 0)`. */
export function sum(xs: Iterable<number>, _instance?: unknown): number {
  let total = 0;
  for (const x of xs) total += x;
  return total;
}

// remove-in 0.7.0: this
/** @deprecated Write `[...m]`. */
export function mapEntries<K, V>(m: Iterable<readonly [K, V]>, _instance?: unknown): [K, V][] {
  return [...m] as [K, V][];
}

// remove-in 0.7.0: this
/** @deprecated Write `contains(xs, a, eq)`. */
export function seqContains<A>(xs: Iterable<A>, a: A, _instance: unknown, eq: Eq<A>): boolean {
  return contains(xs, a, eq);
}
