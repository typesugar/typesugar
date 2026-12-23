import type { Eq, Hash } from "@typesugar/std";
import { HashMap } from "./hash-map.js";

/**
 * A set whose elements are the same when `Eq` says they are equal. It keeps the
 * first of two equal elements. See `HashMap` for iteration and NaN.
 */
export class HashSet<K> {
  private readonly _map: HashMap<K, true>;

  constructor(eq: Eq<K>, hash: Hash<K>) {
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

  toArray(): K[] {
    return [...this];
  }
}
