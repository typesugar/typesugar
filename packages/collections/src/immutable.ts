/**
 * Instances for [Immutable.js](https://immutable-js.com)'s collections. Import
 * this module, `import "@typesugar/collections/immutable";`, to have them used.
 */

import { List, Map as ImmutableMap, OrderedMap, OrderedSet, Set as ImmutableSet } from "immutable";
import type { PersistentMapLike, PersistentSetLike, MapLike, Seq, SetLike } from "./typeclasses.js";

const listSeqOf: Seq<List<unknown>, unknown> = {
  length: (s) => s.size,
  // `List.get(-1)` counts from the end.
  nth: (s, index) => (index >= 0 ? s.get(index) : undefined),
};

/** @impl */
export function listSeq<A>(): Seq<List<A>, A> {
  return listSeqOf as Seq<List<A>, A>;
}

const set: PersistentSetLike<ImmutableSet<unknown>, unknown> = {
  has: (s, k) => s.has(k),
  size: (s) => s.size,
  withItems: (_s, items) => ImmutableSet(items),
  add: (s, k) => s.add(k),
  remove: (s, k) => s.remove(k),
};

/** @impl */
export function immutableSetLike<K>(): SetLike<ImmutableSet<K>, K> {
  return set as unknown as SetLike<ImmutableSet<K>, K>;
}

/** @impl */
export function immutablePersistentSetLike<K>(): PersistentSetLike<ImmutableSet<K>, K> {
  return set as unknown as PersistentSetLike<ImmutableSet<K>, K>;
}

const orderedSet: PersistentSetLike<OrderedSet<unknown>, unknown> = {
  has: (s, k) => s.has(k),
  size: (s) => s.size,
  withItems: (_s, items) => OrderedSet(items),
  add: (s, k) => s.add(k),
  remove: (s, k) => s.remove(k),
};

/** @impl */
export function orderedSetLike<K>(): SetLike<OrderedSet<K>, K> {
  return orderedSet as unknown as SetLike<OrderedSet<K>, K>;
}

/** @impl */
export function orderedPersistentSetLike<K>(): PersistentSetLike<OrderedSet<K>, K> {
  return orderedSet as unknown as PersistentSetLike<OrderedSet<K>, K>;
}

const map: PersistentMapLike<ImmutableMap<unknown, unknown>, unknown, unknown> = {
  get: (m, k) => m.get(k),
  has: (m, k) => m.has(k),
  size: (m) => m.size,
  withEntries: (_m, entries) => ImmutableMap(entries as Iterable<[unknown, unknown]>),
  set: (m, k, v) => m.set(k, v),
  remove: (m, k) => m.remove(k),
};

/** @impl */
export function immutableMapLike<K, V>(): MapLike<ImmutableMap<K, V>, K, V> {
  return map as unknown as MapLike<ImmutableMap<K, V>, K, V>;
}

/** @impl */
export function immutablePersistentMapLike<K, V>(): PersistentMapLike<ImmutableMap<K, V>, K, V> {
  return map as unknown as PersistentMapLike<ImmutableMap<K, V>, K, V>;
}

const orderedMap: PersistentMapLike<OrderedMap<unknown, unknown>, unknown, unknown> = {
  get: (m, k) => m.get(k),
  has: (m, k) => m.has(k),
  size: (m) => m.size,
  withEntries: (_m, entries) => OrderedMap(entries as Iterable<[unknown, unknown]>),
  set: (m, k, v) => m.set(k, v),
  remove: (m, k) => m.remove(k),
};

/** @impl */
export function orderedMapLike<K, V>(): MapLike<OrderedMap<K, V>, K, V> {
  return orderedMap as unknown as MapLike<OrderedMap<K, V>, K, V>;
}

/** @impl */
export function orderedPersistentMapLike<K, V>(): PersistentMapLike<OrderedMap<K, V>, K, V> {
  return orderedMap as unknown as PersistentMapLike<OrderedMap<K, V>, K, V>;
}
