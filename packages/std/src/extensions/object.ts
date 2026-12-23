"use extension";
/**
 * Object/Record Extension Methods
 *
 * All exported functions take an object as their first argument,
 * enabling method-call syntax: `obj.pick(['a', 'b'])`, `obj.omit(['c'])`, etc.
 *
 * Inspired by:
 * - Lodash (pick, omit, mapValues, mapKeys, merge, defaults, invert, toPairs, fromPairs)
 * - Ramda (assoc, dissoc, evolve, mergeDeepRight, path, pathOr, lens)
 * - Kotlin (toList, toMap, filterKeys, filterValues, mapKeys, mapValues)
 * - Ruby (slice, except, transform_keys, transform_values, deep_merge)
 * - Most-requested JS/TS: deep clone, deep merge, deep equal, get/set path, diff
 */

import { getOwn, setOwn } from "./own-property";

/**
 * A fresh prototype-less record. The helpers that build a record from
 * caller-supplied keys (pickBy, mapValues, mapKeys, mapEntries, invert,
 * fromPairs, fromMap) use it, so a key like "constructor" or "__proto__" is
 * stored as plain data instead of hitting `Object.prototype`. Such results have
 * no inherited methods: use `Object.hasOwn(r, k)`, not `r.hasOwnProperty(k)`.
 */
function dict<V>(): Record<string, V> {
  return Object.create(null) as Record<string, V>;
}

// ============================================================================
// Selection (Lodash pick/omit, Ruby slice/except)
// ============================================================================

export function pick<T extends object, K extends keyof T>(obj: T, keys: readonly K[]): Pick<T, K> {
  const result = {} as Pick<T, K>;
  for (const key of keys) {
    if (key === "__proto__" ? Object.prototype.hasOwnProperty.call(obj, key) : key in obj) {
      setOwn(result, key, obj[key]);
    }
  }
  return result;
}

export function omit<T extends object, K extends keyof T>(obj: T, keys: readonly K[]): Omit<T, K> {
  const result = { ...obj };
  for (const key of keys) delete (result as Record<string, unknown>)[key as string];
  return result as Omit<T, K>;
}

export function pickBy<V>(
  obj: Record<string, V>,
  pred: (value: V, key: string) => boolean
): Record<string, V> {
  const result = dict<V>();
  for (const [k, v] of Object.entries(obj)) {
    if (pred(v, k)) result[k] = v;
  }
  return result;
}

export function omitBy<V>(
  obj: Record<string, V>,
  pred: (value: V, key: string) => boolean
): Record<string, V> {
  return pickBy(obj, (v, k) => !pred(v, k));
}

// ============================================================================
// Transformation (Lodash mapValues/mapKeys, Ruby transform_keys/transform_values)
// ============================================================================

export function mapValues<V, U>(
  obj: Record<string, V>,
  fn: (value: V, key: string) => U
): Record<string, U> {
  const result = dict<U>();
  for (const [k, v] of Object.entries(obj)) result[k] = fn(v, k);
  return result;
}

export function mapKeys<V>(
  obj: Record<string, V>,
  fn: (key: string, value: V) => string
): Record<string, V> {
  const result = dict<V>();
  for (const [k, v] of Object.entries(obj)) result[fn(k, v)] = v;
  return result;
}

export function mapEntries<V, U>(
  obj: Record<string, V>,
  fn: (key: string, value: V) => [string, U]
): Record<string, U> {
  const result = dict<U>();
  for (const [k, v] of Object.entries(obj)) {
    const [newK, newV] = fn(k, v);
    result[newK] = newV;
  }
  return result;
}

export function filterKeys<V>(
  obj: Record<string, V>,
  pred: (key: string) => boolean
): Record<string, V> {
  return pickBy(obj, (_, k) => pred(k));
}

export function filterValues<V>(
  obj: Record<string, V>,
  pred: (value: V) => boolean
): Record<string, V> {
  return pickBy(obj, (v) => pred(v));
}

// ============================================================================
// Merging (Lodash merge/defaults, Ruby deep_merge)
// ============================================================================

export function defaults<T extends object>(obj: T, ...sources: Partial<T>[]): T {
  const result = { ...obj };
  for (const source of sources) {
    for (const key of Object.keys(source) as (keyof T)[]) {
      if (getOwn(result, key) === undefined) {
        setOwn(result, key, source[key] as T[keyof T]);
      }
    }
  }
  return result;
}

/** An object literal or a prototype-less record: not an array, a class instance, a Date or a Map. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

/**
 * Merge `sources` into a copy of `target`, later ones winning. A plain object
 * is merged with the fields of the object already under its key; the result is
 * a plain object, also when that was a class instance. Any other value (an
 * array, a Date, a Map, a class instance) replaces what was there, and is not
 * copied.
 */
export function deepMerge<T extends Record<string, unknown>>(
  target: T,
  ...sources: Partial<T>[]
): T {
  const result = { ...target } as Record<string, unknown>;
  for (const source of sources) {
    for (const [key, value] of Object.entries(source as Record<string, unknown>)) {
      const current = getOwn(result, key);
      const merged =
        isPlainObject(value) &&
        typeof current === "object" &&
        current !== null &&
        !Array.isArray(current)
          ? deepMerge(current as Record<string, unknown>, value)
          : value;
      setOwn(result, key, merged);
    }
  }
  return result as T;
}

// ============================================================================
// Path Access (Lodash get/set, Ramda path/pathOr)
// ============================================================================

export function getPath(obj: unknown, path: string | readonly string[]): unknown {
  const keys = typeof path === "string" ? path.split(".") : path;
  let current: unknown = obj;
  for (const key of keys) {
    if (current == null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

export function getPathOr<T>(obj: unknown, path: string | readonly string[], defaultValue: T): T {
  const result = getPath(obj, path);
  return (result === undefined ? defaultValue : result) as T;
}

/** A copy of `obj` with `value` at `path`. Plain objects and arrays on the way are copied, not changed. */
export function setPath<T extends Record<string, unknown>>(
  obj: T,
  path: string | readonly string[],
  value: unknown
): T {
  const keys = typeof path === "string" ? path.split(".") : [...path];
  if (keys.length === 0) return obj;

  const shallowCopy = (o: object): Record<string, unknown> =>
    (Array.isArray(o) ? o.slice() : { ...o }) as Record<string, unknown>;
  const result = shallowCopy(obj);
  let current = result;

  for (let i = 0; i < keys.length - 1; i++) {
    const old = getOwn(current, keys[i]);
    const next = typeof old === "object" && old !== null ? shallowCopy(old) : {};
    setOwn(current, keys[i], next);
    current = next;
  }

  setOwn(current, keys[keys.length - 1], value);
  return result as T;
}

// ============================================================================
// Inversion & Conversion (Lodash invert/toPairs/fromPairs)
// ============================================================================

export function invert(obj: Record<string, string>): Record<string, string> {
  const result = dict<string>();
  for (const [k, v] of Object.entries(obj)) result[v] = k;
  return result;
}

export function toPairs<V>(obj: Record<string, V>): [string, V][] {
  return Object.entries(obj);
}

export function fromPairs<V>(pairs: readonly [string, V][]): Record<string, V> {
  const result = dict<V>();
  for (const [k, v] of pairs) result[k] = v;
  return result;
}

export function toMap<V>(obj: Record<string, V>): Map<string, V> {
  return new Map(Object.entries(obj));
}

export function fromMap<V>(map: Map<string, V>): Record<string, V> {
  const result = dict<V>();
  for (const [k, v] of map) result[k] = v;
  return result;
}

// ============================================================================
// Deep Operations
// ============================================================================

export function deepClone<T>(obj: T): T {
  if (typeof structuredClone !== "undefined") return structuredClone(obj);
  return JSON.parse(JSON.stringify(obj));
}

/**
 * Structural equality.
 *
 * - Primitives: `Object.is`, except `0` equals `-0` (so NaN equals NaN).
 * - Objects must share a prototype: `[1]` is not equal to `{ 0: 1 }`, and a
 *   class instance is not equal to a plain object with the same fields. A
 *   prototype-less record counts as a plain object.
 * - Date (by time), RegExp (source + flags), boxed primitives (by value),
 *   Map (same keys by SameValueZero, deep-equal values), Set (same members by
 *   SameValueZero — members are not compared deeply), typed arrays / DataView
 *   (bytewise), URL (by href), arrays (element-wise), other objects (own
 *   enumerable string keys, deep-equal values; for an Error also its name,
 *   message and cause).
 * - Cycles are handled.
 */
export function deepEqual(a: unknown, b: unknown): boolean {
  return deepEqualImpl(a, b, new Map());
}

const prototypeOf = (o: object): unknown => Object.getPrototypeOf(o) ?? Object.prototype;

function deepEqualImpl(a: unknown, b: unknown, seen: Map<object, Set<object>>): boolean {
  if (a === b || (a !== a && b !== b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (prototypeOf(a) !== prototypeOf(b)) return false;

  // Assume a pair already being compared is equal (cycle); a real difference
  // is found elsewhere in the walk.
  let partners = seen.get(a);
  if (partners?.has(b)) return true;
  if (!partners) seen.set(a, (partners = new Set()));
  partners.add(b);

  if (a instanceof Date) return Object.is(a.getTime(), (b as Date).getTime());
  if (typeof URL !== "undefined" && a instanceof URL) return a.href === (b as URL).href;
  if (a instanceof Error) {
    const eb = b as Error;
    if (a.name !== eb.name || a.message !== eb.message) return false;
    if (!deepEqualImpl(a.cause, eb.cause, seen)) return false;
  }
  if (a instanceof RegExp) {
    const rb = b as RegExp;
    return a.source === rb.source && a.flags === rb.flags;
  }
  if (a instanceof Number || a instanceof String || a instanceof Boolean) {
    const va = a.valueOf();
    const vb = (b as Number | String | Boolean).valueOf();
    if (!(va === vb || (va !== va && vb !== vb))) return false;
  }
  if (a instanceof Map) {
    const mb = b as Map<unknown, unknown>;
    if (a.size !== mb.size) return false;
    for (const [k, v] of a) {
      if (!mb.has(k) || !deepEqualImpl(v, mb.get(k), seen)) return false;
    }
    return true;
  }
  if (a instanceof Set) {
    const sb = b as Set<unknown>;
    if (a.size !== sb.size) return false;
    for (const v of a) if (!sb.has(v)) return false;
    return true;
  }
  if (ArrayBuffer.isView(a)) {
    const vb = b as ArrayBufferView;
    if (a.byteLength !== vb.byteLength) return false;
    const x = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
    const y = new Uint8Array(vb.buffer, vb.byteOffset, vb.byteLength);
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
    return true;
  }
  if (a instanceof ArrayBuffer) {
    const x = new Uint8Array(a);
    const y = new Uint8Array(b as ArrayBuffer);
    if (x.length !== y.length) return false;
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
    return true;
  }
  if (Array.isArray(a)) {
    const ab = b as unknown[];
    if (a.length !== ab.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqualImpl(a[i], ab[i], seen)) return false;
    return true;
  }

  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!deepEqualImpl((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], seen))
      return false;
  }
  return true;
}

/**
 * Freeze `obj` and every object reachable through its enumerable properties.
 * Typed arrays are left as they are: JavaScript can't freeze their elements.
 */
export function deepFreeze<T extends object>(obj: T): Readonly<T> {
  const seen = new Set<unknown>();
  const freeze = (value: unknown): void => {
    if (typeof value !== "object" || value === null) return;
    if (seen.has(value) || ArrayBuffer.isView(value)) return;
    seen.add(value);
    Object.freeze(value);
    Object.values(value).forEach(freeze);
  };
  freeze(obj);
  return obj;
}

export function diff(
  a: Record<string, unknown>,
  b: Record<string, unknown>
): Record<string, { from: unknown; to: unknown }> {
  const result: Record<string, { from: unknown; to: unknown }> = {};
  const allKeys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of allKeys) {
    const from = getOwn(a, key);
    const to = getOwn(b, key);
    if (!deepEqual(from, to)) setOwn(result, key, { from, to });
  }
  return result;
}

// ============================================================================
// Predicates
// ============================================================================

export function isEmpty(obj: object): boolean {
  return size(obj) === 0;
}

export function isNotEmpty(obj: object): boolean {
  return size(obj) > 0;
}

export function hasKey(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/** The number of entries of a Map or Set, and of own enumerable keys otherwise. */
export function size(obj: object): number {
  return obj instanceof Map || obj instanceof Set ? obj.size : Object.keys(obj).length;
}

// ============================================================================
// Aggregate
// ============================================================================

export const ObjectExt = {
  pick,
  omit,
  pickBy,
  omitBy,
  mapValues,
  mapKeys,
  mapEntries,
  filterKeys,
  filterValues,
  defaults,
  deepMerge,
  getPath,
  getPathOr,
  setPath,
  invert,
  toPairs,
  fromPairs,
  toMap,
  fromMap,
  deepClone,
  deepEqual,
  deepFreeze,
  diff,
  isEmpty,
  isNotEmpty,
  hasKey,
  size,
} as const;
