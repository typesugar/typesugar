import type { Eq, Hash } from "@typesugar/std";
import { implicit, type Implicit } from "@typesugar/typeclass";
import { HashMap } from "./hash-map.js";

/**
 * A set whose elements are the same when `Eq` says they are equal. It keeps the
 * first of two equal elements. See `HashMap` for iteration,
 * NaN and an `Eq` of your own.
 */
export class HashSet<K> {
  private readonly _eq: Eq<K>;
  private readonly _hash: Hash<K>;
  private readonly _map: HashMap<K, true>;

  constructor(eq: Implicit<Eq<K>> = implicit(), hash: Implicit<Hash<K>> = implicit()) {
    this._eq = eq;
    this._hash = hash;
    this._map = new HashMap(eq, hash);
  }

  get size(): number {
    return this._map.size;
  }

  has(k: K): boolean {
    return this._map.has(k);
  }

  add(k: K): this {
    this._map.set(k, true);
    return this;
  }

  delete(k: K): boolean {
    return this._map.delete(k);
  }

  clear(): void {
    this._map.clear();
  }

  [Symbol.iterator](): IterableIterator<K> {
    return this._map.keys();
  }

  values(): IterableIterator<K> {
    return this._map.keys();
  }

  forEach(fn: (value: K) => void): void {
    for (const k of this) fn(k);
  }

  /** A set with this one's `Eq` and `Hash` that holds `items` instead. */
  withItems(items: Iterable<K>): HashSet<K> {
    const result = new HashSet<K>(this._eq, this._hash);
    for (const k of items) result.add(k);
    return result;
  }

  // remove-in 0.7.0: this
  /** @deprecated Write `[...set]`. */
  toArray(): K[] {
    return [...this];
  }
}
