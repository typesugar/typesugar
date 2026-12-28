/**
 * Functions for any collection that has the instance they ask for.
 */

import type { Eq, Ord } from "@typesugar/std";
import { implicit, type Implicit } from "@typesugar/typeclass";
import type { MapLike, Seq, SetLike } from "./typeclasses.js";

// ============================================================================
// Anything iterable
// ============================================================================

/**
 * The elements in `ord`'s order, as an array. Equal ones keep their order.
 * `undefined` comes last and `ord` isn't asked about it, as in JavaScript's `sort`.
 */
export function sorted<A>(xs: Iterable<A>, ord: Implicit<Ord<A>> = implicit()): A[] {
  return [...xs].sort((a, b) => ord.compare(a, b));
}

/** Whether an element equals `a`, by `eq`. */
export function contains<A>(xs: Iterable<A>, a: A, eq: Implicit<Eq<A>> = implicit()): boolean {
  for (const x of xs) if (eq.equals(x, a)) return true;
  return false;
}

// ============================================================================
// Sequences
// ============================================================================

export function head<S, A>(
  s: S & Iterable<A>,
  SQ: Implicit<Seq<S, A>> = implicit()
): A | undefined {
  return SQ.nth(s, 0);
}

export function last<S, A>(
  s: S & Iterable<A>,
  SQ: Implicit<Seq<S, A>> = implicit()
): A | undefined {
  return SQ.nth(s, SQ.length(s) - 1);
}

/** The first `n` elements, or all if there are fewer. */
export function take<S, A>(
  s: S & Iterable<A>,
  n: number,
  SQ: Implicit<Seq<S, A>> = implicit()
): A[] {
  return slice(s, 0, Math.min(n, SQ.length(s)), SQ);
}

/** All but the first `n` elements. */
export function drop<S, A>(
  s: S & Iterable<A>,
  n: number,
  SQ: Implicit<Seq<S, A>> = implicit()
): A[] {
  return slice(s, Math.max(n, 0), SQ.length(s), SQ);
}

function slice<S, A>(s: S, from: number, to: number, SQ: Seq<S, A>): A[] {
  const result: A[] = [];
  for (let i = Math.trunc(from); i < Math.trunc(to); i++) result.push(SQ.nth(s, i) as A);
  return result;
}

// ============================================================================
// Sets
// ============================================================================

// The results are of `a`'s kind: a `HashSet` with `a`'s `Eq` and `Hash`. Whether an
// element is in `b` is `b`'s answer, by its own.

/** What is in `a`, in `b` or in both. */
export function union<S, K>(
  a: S & Iterable<K>,
  b: NoInfer<S> & Iterable<K>,
  SL: Implicit<SetLike<S, K>> = implicit()
): S {
  return SL.withItems(a, [...a, ...b]);
}

/** What is in both `a` and `b`. */
export function intersection<S, K>(
  a: S & Iterable<K>,
  b: NoInfer<S> & Iterable<K>,
  SL: Implicit<SetLike<S, K>> = implicit()
): S {
  return SL.withItems(
    a,
    filter(a, (k) => SL.has(b, k))
  );
}

/** What is in `a` and not in `b`. */
export function difference<S, K>(
  a: S & Iterable<K>,
  b: NoInfer<S> & Iterable<K>,
  SL: Implicit<SetLike<S, K>> = implicit()
): S {
  return SL.withItems(
    a,
    filter(a, (k) => !SL.has(b, k))
  );
}

// An array and not a generator, which takes more than twice as long.
function filter<A>(xs: Iterable<A>, p: (a: A) => boolean): A[] {
  const result: A[] = [];
  for (const x of xs) if (p(x)) result.push(x);
  return result;
}

/** Whether all of `a` is in `b`. */
export function isSubsetOf<S, K>(
  a: S & Iterable<K>,
  b: NoInfer<S> & Iterable<K>,
  SL: Implicit<SetLike<S, K>> = implicit()
): boolean {
  for (const k of a) if (!SL.has(b, k)) return false;
  return true;
}

// ============================================================================
// Maps
// ============================================================================

/** The value for `k`, or `fallback` if `m` has no such key. */
export function getOrElse<M, K, V>(
  m: M & Iterable<readonly [K, V]>,
  k: NoInfer<K>,
  fallback: NoInfer<V>,
  ML: Implicit<MapLike<M, K, V>> = implicit()
): V {
  const v = ML.get(m, k);
  return v !== undefined || ML.has(m, k) ? (v as V) : fallback;
}

/** `m` with `f` applied to each value. */
export function mapValues<M, K, V>(
  m: M & Iterable<readonly [K, V]>,
  f: (v: V, k: K) => NoInfer<V>,
  ML: Implicit<MapLike<M, K, V>> = implicit()
): M {
  const entries: [K, V][] = [];
  for (const [k, v] of m) entries.push([k, f(v, k)]);
  return ML.withEntries(m, entries);
}

/** The entries of `m` that `p` accepts. */
export function filterEntries<M, K, V>(
  m: M & Iterable<readonly [K, V]>,
  p: (k: K, v: V) => boolean,
  ML: Implicit<MapLike<M, K, V>> = implicit()
): M {
  return ML.withEntries(
    m,
    filter(m, ([k, v]) => p(k, v))
  );
}
