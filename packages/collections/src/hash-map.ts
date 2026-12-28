import type { Eq, Hash } from "@typesugar/std";
import { implicit, type Implicit } from "@typesugar/typeclass";

interface Entry<K, V> {
  readonly key: K;
  value: V;
}

/**
 * A map whose keys are the same when `Eq` says they are equal.
 *
 * Like native `Map`, it iterates in insertion order, may be changed while it
 * is iterated, and finds the key it was given even when `Eq` calls that key
 * unequal to itself, as `eqNumber` does for NaN. A key's hash must not change
 * while the key is in the map, and `Hash` must give NaN a single hash (std's
 * `hashNumber` does).
 *
 * To compare in another way, pass both an `Eq` and its `Hash`: keys that `Eq` calls
 * equal have to have the same hash, or they are two keys.
 */
export class HashMap<K, V> {
  private readonly _eq: Eq<K>;
  private readonly _hash: Hash<K>;
  private readonly _buckets = new Map<number, Entry<K, V>[]>();
  /** Every entry in insertion order. Iterating a native Set stays valid while it changes. */
  private readonly _entries = new Set<Entry<K, V>>();

  constructor(eq: Implicit<Eq<K>> = implicit(), hash: Implicit<Hash<K>> = implicit()) {
    this._eq = eq;
    this._hash = hash;
  }

  get size(): number {
    return this._entries.size;
  }

  private _findIn(bucket: Entry<K, V>[] | undefined, k: K): Entry<K, V> | undefined {
    // `x !== x` holds only for NaN.
    return bucket?.find(
      ({ key }) => k === key || this._eq.equals(k, key) || (k !== k && key !== key)
    );
  }

  private _find(k: K): Entry<K, V> | undefined {
    return this._findIn(this._buckets.get(this._hash.hash(k)), k);
  }

  get(k: K): V | undefined {
    return this._find(k)?.value;
  }

  has(k: K): boolean {
    return this._find(k) !== undefined;
  }

  set(k: K, v: V): this {
    const h = this._hash.hash(k);
    const bucket = this._buckets.get(h);
    const existing = this._findIn(bucket, k);
    if (existing) {
      existing.value = v;
      return this;
    }
    const entry = { key: k, value: v };
    if (bucket) bucket.push(entry);
    else this._buckets.set(h, [entry]);
    this._entries.add(entry);
    return this;
  }

  delete(k: K): boolean {
    const h = this._hash.hash(k);
    const bucket = this._buckets.get(h);
    const entry = this._findIn(bucket, k);
    if (!bucket || !entry) return false;
    if (bucket.length === 1) this._buckets.delete(h);
    else bucket.splice(bucket.indexOf(entry), 1);
    return this._entries.delete(entry);
  }

  clear(): void {
    this._buckets.clear();
    this._entries.clear();
  }

  *entries(): IterableIterator<[K, V]> {
    for (const { key, value } of this._entries) yield [key, value];
  }

  *keys(): IterableIterator<K> {
    for (const { key } of this._entries) yield key;
  }

  *values(): IterableIterator<V> {
    for (const { value } of this._entries) yield value;
  }

  [Symbol.iterator](): IterableIterator<[K, V]> {
    return this.entries();
  }

  forEach(fn: (value: V, key: K) => void): void {
    for (const { key, value } of this._entries) fn(value, key);
  }

  /** A map with this one's `Eq` and `Hash` that holds `entries` instead. */
  withEntries(entries: Iterable<readonly [K, V]>): HashMap<K, V> {
    const result = new HashMap<K, V>(this._eq, this._hash);
    for (const [k, v] of entries) result.set(k, v);
    return result;
  }

  // remove-in 0.7.0: this
  /** @deprecated Write `getOrElse(map, k, fallback)`, or `map.get(k) ?? fallback` if no value is `undefined` or `null`. */
  getOrElse(k: K, fallback: V): V {
    const entry = this._find(k);
    return entry ? entry.value : fallback;
  }
}
