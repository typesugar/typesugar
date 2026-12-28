/**
 * Typeclasses for collections: what a set, a map or a sequence can do, whatever
 * library its type comes from.
 *
 * None of them says how to walk a collection. TypeScript's own `Iterable<A>`
 * does, and native collections, Immutable.js's and Effect's all have it.
 *
 *   SetLike<S, K>     → PersistentSetLike / MutableSetLike
 *   MapLike<M, K, V>  → PersistentMapLike / MutableMapLike
 *   Seq<S, A>
 *
 * In a generic function, write the iterable into the parameter's type,
 * `s: S & Iterable<K>` or `m: M & Iterable<readonly [K, V]>`. TypeScript then
 * takes `K` and `V` from the argument, before any instance is looked for.
 */

// ============================================================================
// Sets
// ============================================================================

/**
 * A set `S` of `K`s.
 *
 * Laws, for every set `s` and iterable `items`:
 * - `has(withItems(s, items), k)` is true exactly for the `k`s in `items`.
 * - `size(s)` is the number of items that iterating `s` gives.
 * - `withItems` leaves `s` as it was.
 */
export interface SetLike<S, K> {
  has(s: S, k: K): boolean;
  size(s: S): number;
  /**
   * A set of the same kind as `s` that holds `items` instead. The kind includes
   * how `s` compares: for a `HashSet` its `Eq` and `Hash`.
   */
  withItems(s: S, items: Iterable<K>): S;
}

/** A set whose operations give a new set and leave the old one as it was. */
export interface PersistentSetLike<S, K> extends SetLike<S, K> {
  add(s: S, k: K): S;
  remove(s: S, k: K): S;
}

/** A set that is changed in place. */
export interface MutableSetLike<S, K> extends SetLike<S, K> {
  add(s: S, k: K): void;
  /** Whether `k` was in the set. */
  delete(s: S, k: K): boolean;
  clear(s: S): void;
}

// ============================================================================
// Maps
// ============================================================================

/**
 * A map `M` from `K`s to `V`s.
 *
 * Laws, for every map `m` and iterable `entries`:
 * - `has(withEntries(m, entries), k)` is true exactly for the keys in `entries`,
 *   and `get` gives the value of the last entry for that key.
 * - `size(m)` is the number of entries that iterating `m` gives.
 * - `withEntries` leaves `m` as it was.
 */
export interface MapLike<M, K, V> {
  get(m: M, k: K): V | undefined;
  has(m: M, k: K): boolean;
  size(m: M): number;
  /** A map of the same kind as `m` that holds `entries` instead. See {@link SetLike.withItems}. */
  withEntries(m: M, entries: Iterable<readonly [K, V]>): M;
}

/** A map whose operations give a new map and leave the old one as it was. */
export interface PersistentMapLike<M, K, V> extends MapLike<M, K, V> {
  set(m: M, k: K, v: V): M;
  remove(m: M, k: K): M;
}

/** A map that is changed in place. */
export interface MutableMapLike<M, K, V> extends MapLike<M, K, V> {
  set(m: M, k: K, v: V): void;
  /** Whether `k` was in the map. */
  delete(m: M, k: K): boolean;
  clear(m: M): void;
}

// ============================================================================
// Sequences
// ============================================================================

/** A sequence that gives its length, and an element by its index, without a walk. */
export interface Seq<S, A> {
  length(s: S): number;
  /** The element at `index`, or `undefined` if that isn't a whole number from `0` to `length - 1`. */
  nth(s: S, index: number): A | undefined;
}
