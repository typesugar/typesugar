/**
 * FlatMap Typeclass — runtime instances (PEP-050 Case-1).
 *
 * This entry is **runtime-only** and does NOT import `typescript`. It holds
 * the `FlatMap` interface and the built-in runtime instances (Array, Promise,
 * Iterable, AsyncIterable), split out of `flatmap.ts` so the
 * `@typesugar/std/syntax/do` activation marker can re-export them without
 * dragging the compile-time registry (which imports `typescript`) into user
 * runtime bundles.
 *
 * The bare `@impl` tag reads the annotation: `flatMapArray: FlatMap<_ArrayTag>`
 * serves the inferred brand `Array`, by the `_BTag` convention (`do-tags.ts`).
 *
 * @internal
 */

import type { _ArrayTag, _AsyncIterableTag, _IterableTag, _PromiseTag } from "./do-tags.js";

// ============================================================================
// FlatMap Typeclass
// ============================================================================

/**
 * FlatMap typeclass — sequencing for type constructors.
 *
 * **@macro-only** — This interface is designed for macro-only use and is not
 * intended for direct consumption by end users. The `F` type parameter is
 * phantom (unused in the interface body) and all values are typed as `unknown`
 * because the seq:/yield: macro handles type safety at the call site through
 * compile-time code generation.
 *
 * This is the minimal typeclass required for do-notation (`seq:/yield:`).
 * It uses a simplified interface without HKT to avoid TypeScript's
 * type instantiation depth limits.
 *
 * Laws:
 * - Associativity: flatMap(flatMap(fa, f), g) = flatMap(fa, a => flatMap(f(a), g))
 * - Consistency: map(fa, f) = flatMap(fa, a => pure(f(a))) [when pure exists]
 *
 * @internal
 */
export interface FlatMap<F> {
  /**
   * Transform the wrapped value.
   * @param fa The wrapped value
   * @param f The transformation function
   */
  map<A, B>(fa: unknown, f: (a: A) => B): unknown;

  /**
   * Sequence operations, flattening the result.
   * @param fa The wrapped value
   * @param f A function returning a new wrapped value
   */
  flatMap<A, B>(fa: unknown, f: (a: A) => unknown): unknown;
}

// ============================================================================
// Built-in Instances
// ============================================================================

/**
 * FlatMap instance for Array.
 *
 * Uses the native Array.prototype.map and Array.prototype.flatMap.
 * This compiles to direct method calls — zero overhead.
 *
 * @impl
 */
export const flatMapArray: FlatMap<_ArrayTag> = {
  // `(a) => f(a)`: Array.prototype.map also passes the index, which `parseInt` would take as its radix.
  map: <A, B>(fa: unknown, f: (a: A) => B): unknown => (fa as A[]).map((a) => f(a)),
  flatMap: <A, B>(fa: unknown, f: (a: A) => unknown): unknown =>
    (fa as A[]).flatMap((a) => f(a) as B[]),
};

/**
 * FlatMap instance for Promise.
 *
 * Uses Promise.prototype.then for both map and flatMap.
 * Promise automatically flattens nested promises, so
 * map and flatMap have the same implementation.
 *
 * @impl
 * @do-methods bind=then map=then orElse=catch
 */
export const flatMapPromise: FlatMap<_PromiseTag> = {
  map: <A, B>(fa: unknown, f: (a: A) => B): unknown => (fa as Promise<A>).then(f),
  flatMap: <A, B>(fa: unknown, f: (a: A) => unknown): unknown =>
    (fa as Promise<A>).then(f as (a: A) => Promise<B>),
};

// `seq:` calls the next two by name, so TypeScript reads the types of the
// bound names off their methods: `unknown`, if they were `FlatMap`'s own.
// A guard's `[]`, and a bind of an array, are iterables but not async ones.

interface IterableFlatMap extends FlatMap<_IterableTag> {
  map<A, B>(fa: Iterable<A>, f: (a: A) => B): Iterable<B>;
  flatMap<A, B>(fa: Iterable<A>, f: (a: A) => Iterable<B>): Iterable<B>;
}

type SyncOrAsync<A> = AsyncIterable<A> | Iterable<A>;

interface AsyncIterableFlatMap extends FlatMap<_AsyncIterableTag> {
  map<A, B>(fa: SyncOrAsync<A>, f: (a: A) => B): AsyncIterable<B>;
  flatMap<A, B>(fa: SyncOrAsync<A>, f: (a: A) => SyncOrAsync<B>): AsyncIterable<B>;
}

/**
 * FlatMap instance for Iterable.
 *
 * Uses generator functions for lazy evaluation.
 * Elements are produced on demand, not eagerly.
 *
 * An iterable has no `.flatMap`/`.map` methods, so do-notation calls this
 * instance statically (it imports it itself). It is for a bind typed
 * `Iterable`: a `Set`, a `Map` or a generator has to be declared as one.
 *
 * @impl FlatMap<_IterableTag>
 * @do-methods bind=flatMap map=map style=static receiver=flatMapIterable
 * @do-instance-module @typesugar/std/syntax/do
 */
export const flatMapIterable: IterableFlatMap = {
  map: (fa, f) => iterableMap(fa, f),
  flatMap: (fa, f) => iterableFlatMap(fa, f),
};

/**
 * FlatMap instance for AsyncIterable.
 *
 * Uses async generator functions for lazy async evaluation.
 * Useful for streaming data processing.
 *
 * AsyncIterables have no `.flatMap`/`.map` methods, so do-notation calls
 * this instance statically (it imports it itself).
 *
 * @impl FlatMap<_AsyncIterableTag>
 * @do-methods bind=flatMap map=map style=static receiver=flatMapAsyncIterable
 * @do-instance-module @typesugar/std/syntax/do
 */
export const flatMapAsyncIterable: AsyncIterableFlatMap = {
  map: (fa, f) => asyncIterableMap(fa, f),
  flatMap: (fa, f) => asyncIterableFlatMap(fa, f),
};

// ============================================================================
// Helper Functions for Iterable/AsyncIterable
// ============================================================================

/**
 * Lazy map for Iterable.
 */
function* iterableMap<A, B>(fa: Iterable<A>, f: (a: A) => B): Iterable<B> {
  for (const a of fa) {
    yield f(a);
  }
}

/**
 * Lazy flatMap for Iterable.
 */
function* iterableFlatMap<A, B>(fa: Iterable<A>, f: (a: A) => Iterable<B>): Iterable<B> {
  for (const a of fa) {
    yield* f(a);
  }
}

/**
 * Lazy map for AsyncIterable.
 */
async function* asyncIterableMap<A, B>(fa: SyncOrAsync<A>, f: (a: A) => B): AsyncIterable<B> {
  for await (const a of fa) {
    yield f(a);
  }
}

/**
 * Lazy flatMap for AsyncIterable.
 */
async function* asyncIterableFlatMap<A, B>(
  fa: SyncOrAsync<A>,
  f: (a: A) => SyncOrAsync<B>
): AsyncIterable<B> {
  for await (const a of fa) {
    yield* f(a);
  }
}
