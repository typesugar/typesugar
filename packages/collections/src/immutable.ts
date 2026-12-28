/**
 * Instances for [Immutable.js](https://immutable-js.com)'s collections.
 *
 * A type has two, such as `immutableSetLike` and `immutablePersistentSetLike`, because an
 * instance isn't found for the typeclass that its own one extends (PEP-073's Wave 5 changes that).
 */

import { List, Map as ImmutableMap, OrderedMap, OrderedSet, Set as ImmutableSet } from "immutable";
import type { MapOf } from "immutable";
import type { PersistentMapLike, PersistentSetLike, MapLike, Seq, SetLike } from "./typeclasses.js";

const list: Seq<List<any>, any> = {
  length: (s) => s.size,
  // `List.get` counts -1 from the end, and cuts off a fraction.
  nth: (s, index) => (index >= 0 && Number.isInteger(index) ? s.get(index) : undefined),
};

/** @impl */
export function listSeqOf<A>(): Seq<List<A>, A> {
  return list;
}

// The constructors are given an array: they take a string, and anything with a
// `length`, by its indexes.

const persistentSet = <S extends ImmutableSet<any>>(
  of: (items: any[]) => S
): PersistentSetLike<S, any> => ({
  has: (s, k) => s.has(k),
  size: (s) => s.size,
  withItems: (_s, items) => of([...items]),
  add: (s, k) => s.add(k),
  remove: (s, k) => s.remove(k),
});

const set = persistentSet<ImmutableSet<any>>(ImmutableSet);
const orderedSet = persistentSet<OrderedSet<any>>(OrderedSet);

/** @impl */
export function immutableSetLike<K>(): SetLike<ImmutableSet<K>, K> {
  return set;
}

/** @impl */
export function immutablePersistentSetLike<K>(): PersistentSetLike<ImmutableSet<K>, K> {
  return set;
}

/** @impl */
export function orderedSetLike<K>(): SetLike<OrderedSet<K>, K> {
  return orderedSet;
}

/** @impl */
export function orderedPersistentSetLike<K>(): PersistentSetLike<OrderedSet<K>, K> {
  return orderedSet;
}

const persistentMap = <M extends ImmutableMap<any, any>>(
  of: (entries: [any, any][]) => M
): PersistentMapLike<M, any, any> => ({
  get: (m, k) => m.get(k),
  has: (m, k) => m.has(k),
  size: (m) => m.size,
  withEntries: (_m, entries) => of([...entries] as [any, any][]),
  set: (m, k, v) => m.set(k, v),
  remove: (m, k) => m.remove(k),
});

const map = persistentMap<ImmutableMap<any, any>>(ImmutableMap);
const orderedMap = persistentMap<OrderedMap<any, any>>(OrderedMap);

/** @impl */
export function immutableMapLike<K, V>(): MapLike<ImmutableMap<K, V>, K, V> {
  return map;
}

/** @impl */
export function immutablePersistentMapLike<K, V>(): PersistentMapLike<ImmutableMap<K, V>, K, V> {
  return map;
}

/**
 * For the type of `Map({ ann: 3 })`, a map made from an object. That type says which keys the
 * map has, so there is no `PersistentMapLike` for it: `remove` would give a map whose type still
 * has the key. `filterEntries` can do that too, and `mapValues` can give a key a value of another
 * key's type: give the map the type `Map<K, V>` before using them.
 *
 * @impl
 */
export function immutableMapOfLike<R extends { [key in PropertyKey]: unknown }>(): MapLike<
  MapOf<R>,
  keyof R,
  R[keyof R]
> {
  return map as unknown as MapLike<MapOf<R>, keyof R, R[keyof R]>;
}

/** @impl */
export function orderedMapLike<K, V>(): MapLike<OrderedMap<K, V>, K, V> {
  return orderedMap;
}

/** @impl */
export function orderedPersistentMapLike<K, V>(): PersistentMapLike<OrderedMap<K, V>, K, V> {
  return orderedMap;
}
