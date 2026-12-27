/**
 * Instances for JavaScript's own collections, `HashSet` and `HashMap`.
 */

import type { MapLike, MutableMapLike, MutableSetLike, Seq, SetLike } from "./typeclasses.js";
import { HashSet } from "./hash-set.js";
import { HashMap } from "./hash-map.js";

// ============================================================================
// Sequences
// ============================================================================

const indexed: Seq<ArrayLike<unknown>, unknown> = {
  length: (s) => s.length,
  // Not `s[index]` alone: an index such as -1 could be a property of the array.
  nth: (s, index) => (index >= 0 && index < s.length ? s[index] : undefined),
};

/** @impl */
export function arraySeqOf<A>(): Seq<A[], A> {
  return indexed as Seq<A[], A>;
}

/** @impl */
export function readonlyArraySeqOf<A>(): Seq<readonly A[], A> {
  return indexed as Seq<readonly A[], A>;
}

/** By UTF-16 code unit, as `s[index]` does. @impl */
export const stringSeq: Seq<string, string> = indexed as Seq<ArrayLike<string>, string>;

// ============================================================================
// Sets
// ============================================================================

const nativeSet: MutableSetLike<Set<unknown>, unknown> = {
  has: (s, k) => s.has(k),
  size: (s) => s.size,
  withItems: (_s, items) => new Set(items),
  add: (s, k) => void s.add(k),
  delete: (s, k) => s.delete(k),
  clear: (s) => s.clear(),
};

/** @impl */
export function nativeSetLike<K>(): SetLike<Set<K>, K> {
  return nativeSet as SetLike<Set<K>, K>;
}

/** @impl */
export function nativeMutableSetLike<K>(): MutableSetLike<Set<K>, K> {
  return nativeSet as MutableSetLike<Set<K>, K>;
}

/** @impl */
export function readonlySetLike<K>(): SetLike<ReadonlySet<K>, K> {
  return nativeSet as SetLike<ReadonlySet<K>, K>;
}

const hashSet: MutableSetLike<HashSet<unknown>, unknown> = {
  has: (s, k) => s.has(k),
  size: (s) => s.size,
  withItems: (s, items) => s.withItems(items),
  add: (s, k) => void s.add(k),
  delete: (s, k) => s.delete(k),
  clear: (s) => s.clear(),
};

/** @impl */
export function hashSetLike<K>(): SetLike<HashSet<K>, K> {
  return hashSet as unknown as SetLike<HashSet<K>, K>;
}

/** @impl */
export function hashMutableSetLike<K>(): MutableSetLike<HashSet<K>, K> {
  return hashSet as unknown as MutableSetLike<HashSet<K>, K>;
}

// ============================================================================
// Maps
// ============================================================================

const nativeMap: MutableMapLike<Map<unknown, unknown>, unknown, unknown> = {
  get: (m, k) => m.get(k),
  has: (m, k) => m.has(k),
  size: (m) => m.size,
  withEntries: (_m, entries) => new Map(entries),
  set: (m, k, v) => void m.set(k, v),
  delete: (m, k) => m.delete(k),
  clear: (m) => m.clear(),
};

/** @impl */
export function nativeMapLike<K, V>(): MapLike<Map<K, V>, K, V> {
  return nativeMap as MapLike<Map<K, V>, K, V>;
}

/** @impl */
export function nativeMutableMapLike<K, V>(): MutableMapLike<Map<K, V>, K, V> {
  return nativeMap as MutableMapLike<Map<K, V>, K, V>;
}

/** @impl */
export function readonlyMapLike<K, V>(): MapLike<ReadonlyMap<K, V>, K, V> {
  return nativeMap as MapLike<ReadonlyMap<K, V>, K, V>;
}

const hashMap: MutableMapLike<HashMap<unknown, unknown>, unknown, unknown> = {
  get: (m, k) => m.get(k),
  has: (m, k) => m.has(k),
  size: (m) => m.size,
  withEntries: (m, entries) => m.withEntries(entries),
  set: (m, k, v) => void m.set(k, v),
  delete: (m, k) => m.delete(k),
  clear: (m) => m.clear(),
};

/** @impl */
export function hashMapLike<K, V>(): MapLike<HashMap<K, V>, K, V> {
  return hashMap as unknown as MapLike<HashMap<K, V>, K, V>;
}

/** @impl */
export function hashMutableMapLike<K, V>(): MutableMapLike<HashMap<K, V>, K, V> {
  return hashMap as unknown as MutableMapLike<HashMap<K, V>, K, V>;
}
