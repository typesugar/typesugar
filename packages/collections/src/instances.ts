/**
 * Instances for JavaScript's own collections, `HashSet` and `HashMap`.
 *
 * A type has two, such as `nativeSetLike` and `nativeMutableSetLike`, because an instance
 * isn't found for the typeclass that its own one extends (PEP-073's Wave 5 changes that).
 */

import type { MapLike, MutableMapLike, MutableSetLike, Seq, SetLike } from "./typeclasses.js";
import { HashSet } from "./hash-set.js";
import { HashMap } from "./hash-map.js";

// ============================================================================
// Sequences
// ============================================================================

const indexed: Seq<ArrayLike<any>, any> = {
  length: (s) => s.length,
  // Not `s[index]` alone: an index such as -1 could be a property of the array.
  nth: (s, index) => (index >= 0 && index < s.length ? s[index] : undefined),
};

/** @impl */
export function arraySeqOf<A>(): Seq<A[], A> {
  return indexed;
}

/** @impl */
export function readonlyArraySeqOf<A>(): Seq<readonly A[], A> {
  return indexed;
}

/**
 * By UTF-16 code unit, as `s[index]` does.
 * @impl
 */
export const stringSeq: Seq<string, string> = indexed;

// ============================================================================
// Sets
// ============================================================================

/** What `Set` and `HashSet` have in common. */
interface AnySet {
  readonly size: number;
  has(k: any): boolean;
  add(k: any): unknown;
  delete(k: any): boolean;
  clear(): void;
}

const mutableSet = <S extends AnySet>(
  withItems: SetLike<S, any>["withItems"]
): MutableSetLike<S, any> => ({
  has: (s, k) => s.has(k),
  size: (s) => s.size,
  withItems,
  add: (s, k) => void s.add(k),
  delete: (s, k) => s.delete(k),
  clear: (s) => s.clear(),
});

const nativeSet = mutableSet<Set<any>>((_s, items) => new Set(items));
const hashSet = mutableSet<HashSet<any>>((s, items) => s.withItems(items));

/** @impl */
export function nativeSetLike<K>(): SetLike<Set<K>, K> {
  return nativeSet;
}

/** @impl */
export function nativeMutableSetLike<K>(): MutableSetLike<Set<K>, K> {
  return nativeSet;
}

/** @impl */
export function readonlySetLike<K>(): SetLike<ReadonlySet<K>, K> {
  return nativeSet;
}

/** @impl */
export function hashSetLike<K>(): SetLike<HashSet<K>, K> {
  return hashSet;
}

/** @impl */
export function hashMutableSetLike<K>(): MutableSetLike<HashSet<K>, K> {
  return hashSet;
}

// ============================================================================
// Maps
// ============================================================================

/** What `Map` and `HashMap` have in common. */
interface AnyMap {
  readonly size: number;
  get(k: any): any;
  has(k: any): boolean;
  set(k: any, v: any): unknown;
  delete(k: any): boolean;
  clear(): void;
}

const mutableMap = <M extends AnyMap>(
  withEntries: MapLike<M, any, any>["withEntries"]
): MutableMapLike<M, any, any> => ({
  get: (m, k) => m.get(k),
  has: (m, k) => m.has(k),
  size: (m) => m.size,
  withEntries,
  set: (m, k, v) => void m.set(k, v),
  delete: (m, k) => m.delete(k),
  clear: (m) => m.clear(),
});

const nativeMap = mutableMap<Map<any, any>>((_m, entries) => new Map(entries));
const hashMap = mutableMap<HashMap<any, any>>((m, entries) => m.withEntries(entries));

/** @impl */
export function nativeMapLike<K, V>(): MapLike<Map<K, V>, K, V> {
  return nativeMap;
}

/** @impl */
export function nativeMutableMapLike<K, V>(): MutableMapLike<Map<K, V>, K, V> {
  return nativeMap;
}

/** @impl */
export function readonlyMapLike<K, V>(): MapLike<ReadonlyMap<K, V>, K, V> {
  return nativeMap;
}

/** @impl */
export function hashMapLike<K, V>(): MapLike<HashMap<K, V>, K, V> {
  return hashMap;
}

/** @impl */
export function hashMutableMapLike<K, V>(): MutableMapLike<HashMap<K, V>, K, V> {
  return hashMap;
}
