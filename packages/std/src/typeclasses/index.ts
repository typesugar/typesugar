/**
 * Standard Typeclasses
 *
 * A comprehensive set of typeclasses drawing from the best of:
 * - Haskell (Bounded, Enum, Num, Integral, Fractional, Read, Show)
 * - Scala 3 (Ordering, Numeric, Conversion, CanEqual)
 * - Rust (Default, Clone, Copy, Display, FromStr, Into/From, Iterator)
 * - Kotlin (Comparable, ClosedRange, Iterable, Grouping)
 * - Swift (Codable, Hashable, Identifiable, CustomStringConvertible)
 *
 * All typeclasses follow the @typeclass pattern and support:
 * - Auto-derivation via @derive
 * - Extension methods via the typeclass system
 * - Zero-cost specialization via inlining
 * - Operator overloading via @op JSDoc tags
 */

import "@typesugar/core/required";

// ============================================================================
// Eq — Haskell Eq, Rust PartialEq/Eq, Scala CanEqual
// Types supporting equality comparison.
// ============================================================================

/**
 * Eq typeclass - equality comparison with operator support.
 *
 * Laws:
 * - Reflexivity: `equals(x, x) === true`
 * - Symmetry: `equals(x, y) === equals(y, x)`
 * - Transitivity: `equals(x, y) && equals(y, z) => equals(x, z)`
 *
 * Operators dispatch via @op JSDoc tags (each method carries both spellings):
 * - `a === b` and `a == b` → `Eq.equals(a, b)`
 * - `a !== b` and `a != b` → `Eq.notEquals(a, b)`
 *
 * Comparisons with `null`/`undefined` (`a == null`) stay native. For reference
 * identity in a file that activated Eq operators, use `Object.is(a, b)`.
 *
 * @typeclass
 */
export interface Eq<A> {
  /**
   * @op ===
   * @op ==
   */
  equals(a: A, b: A): boolean;
  /**
   * @op !==
   * @op !=
   */
  notEquals(a: A, b: A): boolean;
}

/**
 * Eq for numbers. Deliberately JS `===` semantics, because this instance backs
 * the `===` operator rewrite: `equals(NaN, NaN)` is false (so NaN breaks Eq's
 * reflexivity law) and `equals(-0, 0)` is true. Use `ordNumber.equals` for a
 * lawful equivalence in which NaN equals itself. `@typesugar/collections`
 * HashSet/HashMap treat NaN as one key regardless (like native Set/Map).
 *
 * @impl
 */
export const eqNumber: Eq<number> = {
  equals: (a, b) => a === b,
  notEquals: (a, b) => a !== b,
};

/** @impl */
export const eqBigInt: Eq<bigint> = {
  equals: (a, b) => a === b,
  notEquals: (a, b) => a !== b,
};

/** @impl */
export const eqString: Eq<string> = {
  equals: (a, b) => a === b,
  notEquals: (a, b) => a !== b,
};

/** @impl */
export const eqBoolean: Eq<boolean> = {
  equals: (a, b) => a === b,
  notEquals: (a, b) => a !== b,
};

/** @impl */
export const eqDate: Eq<Date> = {
  equals: (a, b) => a.getTime() === b.getTime(),
  notEquals: (a, b) => a.getTime() !== b.getTime(),
};

/**
 * Create an Eq instance from a custom equality function.
 */
export function makeEq<A>(eq: (a: A, b: A) => boolean): Eq<A> {
  return {
    equals: eq,
    notEquals: (a, b) => !eq(a, b),
  };
}

/**
 * Create an Eq instance by mapping to a comparable value.
 */
export function eqBy<A, B>(f: (a: A) => B, E: Eq<B> = eqStrict()): Eq<A> {
  return {
    equals: (a, b) => E.equals(f(a), f(b)),
    notEquals: (a, b) => E.notEquals(f(a), f(b)),
  };
}

/**
 * Eq using strict equality (===).
 */
export function eqStrict<A>(): Eq<A> {
  return {
    equals: (a, b) => a === b,
    notEquals: (a, b) => a !== b,
  };
}

/**
 * Eq for arrays (element-wise comparison).
 *
 * @impl
 */
export function eqArray<A>(E: Eq<A>): Eq<A[]> {
  return {
    equals: (xs, ys) => {
      if (xs.length !== ys.length) return false;
      // Not `every`, which skips holes: [, 1] would equal [0, 1].
      for (let i = 0; i < xs.length; i++) if (!E.equals(xs[i], ys[i])) return false;
      return true;
    },
    notEquals: (xs, ys) => {
      if (xs.length !== ys.length) return true;
      for (let i = 0; i < xs.length; i++) if (E.notEquals(xs[i], ys[i])) return true;
      return false;
    },
  };
}

/**
 * {@link eqArray} for a `readonly` array.
 *
 * @impl
 */
export function eqReadonlyArray<A>(E: Eq<A>): Eq<readonly A[]> {
  return eqArray(E);
}

/**
 * Can `xs` and `ys` be paired off, each item with one equal to it? `eq` must
 * be an equivalence, so any equal item will do as the partner.
 */
function samePairs<A>(xs: readonly A[], ys: readonly A[], eq: (x: A, y: A) => boolean): boolean {
  if (xs.length !== ys.length) return false;
  const left = ys.slice();
  return xs.every((x) => {
    const i = left.findIndex((y) => eq(x, y));
    if (i === -1) return false;
    left.splice(i, 1);
    return true;
  });
}

/**
 * Eq for sets: the same size, and each element paired with one that `E` says
 * is equal, in any order. The time is linear when equal elements are also the
 * same to `Set` (primitives, shared references), quadratic otherwise.
 *
 * @impl
 */
export function eqSet<A>(E: Eq<A>): Eq<Set<A>> {
  return makeEq((xs, ys) => {
    if (xs.size !== ys.size) return false;
    // An element in both sets pairs with itself; only the others need a search.
    let left: A[] | undefined;
    for (const x of xs) if (!ys.has(x) || !E.equals(x, x)) (left ??= []).push(x);
    if (!left) return true;
    const others: A[] = [];
    for (const y of ys) if (!xs.has(y) || !E.equals(y, y)) others.push(y);
    return samePairs(left, others, (x, y) => E.equals(x, y));
  });
}

/**
 * {@link eqSet} for a `ReadonlySet`.
 *
 * @impl
 */
export function eqReadonlySet<A>(E: Eq<A>): Eq<ReadonlySet<A>> {
  return eqSet(E);
}

/**
 * Eq for maps: the same size, and each entry paired with one whose key is
 * equal by `K` and whose value is equal by `V`, in any order. Linear when
 * equal keys are also the same to `Map`, quadratic otherwise.
 *
 * @impl
 */
export function eqMap<K, V>(EK: Eq<K>, EV: Eq<V>): Eq<Map<K, V>> {
  return makeEq((xs, ys) => {
    if (xs.size !== ys.size) return false;
    // An entry in both maps pairs with itself; only the others need a search.
    const isPaired = (k: K): boolean =>
      xs.has(k) && ys.has(k) && EK.equals(k, k) && EV.equals(xs.get(k)!, ys.get(k)!);
    let left: [K, V][] | undefined;
    for (const k of xs.keys()) if (!isPaired(k)) (left ??= []).push([k, xs.get(k)!]);
    if (!left) return true;
    const others: [K, V][] = [];
    for (const k of ys.keys()) if (!isPaired(k)) others.push([k, ys.get(k)!]);
    return samePairs(left, others, ([k1, v1], [k2, v2]) => EK.equals(k1, k2) && EV.equals(v1, v2));
  });
}

/**
 * {@link eqMap} for a `ReadonlyMap`.
 *
 * @impl
 */
export function eqReadonlyMap<K, V>(EK: Eq<K>, EV: Eq<V>): Eq<ReadonlyMap<K, V>> {
  return eqMap(EK, EV);
}

/**
 * Eq for records: the same own enumerable string keys, in any order, with
 * equal values. A key set to `undefined` is a key. The prototype is ignored,
 * so a prototype-less record equals an object literal with the same entries.
 *
 * @impl
 */
export function eqRecord<V, K extends string | number = string>(E: Eq<V>): Eq<Record<K, V>> {
  return makeEq((a, b) => {
    const keys = Object.keys(a) as K[];
    return (
      keys.length === Object.keys(b).length &&
      keys.every((k) => Object.prototype.propertyIsEnumerable.call(b, k) && E.equals(a[k], b[k]))
    );
  });
}

/**
 * Eq for byte arrays: the same length and the same bytes.
 *
 * @impl
 */
export const eqUint8Array: Eq<Uint8Array> = makeEq(
  (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i])
);

// ============================================================================
// Hash — Haskell Hashable, Rust Hash, Scala hashCode, Swift Hashable
// Types that can produce a hash value for use in hash-based collections.
// ============================================================================

/**
 * Hash typeclass - types that can be hashed for use in HashMap/HashSet.
 *
 * Law:
 * - Consistency with Eq: `Eq.equals(a, b) => Hash.hash(a) === Hash.hash(b)`
 *   (equal values MUST have equal hashes; unequal values MAY collide)
 *
 * @typeclass
 */
export interface Hash<A> {
  hash(a: A): number;
}

/**
 * Hash for numbers. Consistent with both `eqNumber` and `ordNumber`: `0` and
 * `-0` hash alike, and every NaN hashes to one value. Small integers hash to
 * themselves; other values (fractions, large integers, ±Infinity) hash their
 * decimal string, so they don't all collapse to one bucket.
 *
 * @impl
 */
export const hashNumber: Hash<number> = {
  hash: (a) => {
    if (a !== a) return 0x7fc00000; // NaN
    if (Number.isInteger(a) && a >= -(2 ** 31) && a < 2 ** 31) return a | 0; // -0 -> 0
    return hashString.hash(String(a));
  },
};

/** @impl */
export const hashString: Hash<string> = {
  hash: (a) => {
    let h = 5381;
    for (let i = 0; i < a.length; i++) h = ((h << 5) + h + a.charCodeAt(i)) | 0;
    return h;
  },
};

/** @impl */
export const hashBoolean: Hash<boolean> = {
  hash: (a) => (a ? 1 : 0),
};

/** @impl */
export const hashBigInt: Hash<bigint> = {
  hash: (a) => Number(a & 0x7fffffffn) | 0,
};

/** @impl */
export const hashDate: Hash<Date> = {
  hash: (a) => a.getTime() | 0,
};

/**
 * Create a Hash instance from a custom hash function.
 */
export function makeHash<A>(hash: (a: A) => number): Hash<A> {
  return { hash };
}

/**
 * Create a Hash instance by mapping to a hashable value.
 */
export function hashBy<A, B>(f: (a: A) => B, H: Hash<B>): Hash<A> {
  return { hash: (a) => H.hash(f(a)) };
}

/**
 * Hash for arrays (combines element hashes).
 *
 * @impl
 */
export function hashArray<A>(H: Hash<A>): Hash<A[]> {
  return {
    hash: (arr) => {
      let h = 0x811c9dc5;
      for (let i = 0; i < arr.length; i++) {
        h ^= H.hash(arr[i]);
        h = (h * 0x01000193) | 0;
      }
      return h;
    },
  };
}

/**
 * {@link hashArray} for a `readonly` array.
 *
 * @impl
 */
export function hashReadonlyArray<A>(H: Hash<A>): Hash<readonly A[]> {
  return hashArray(H);
}

/** Spread the bits of a hash, so that adding hashes together loses little (murmur3's finalizer). */
function mixHash(h: number): number {
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) | 0;
}

/** One hash for items in any order. */
function hashUnordered(hashes: readonly number[]): number {
  return hashes.reduce((sum, h) => (sum + mixHash(h)) | 0, hashes.length);
}

const hashEntry = (key: number, value: number): number => (Math.imul(mixHash(key), 31) + value) | 0;

/**
 * Hash for sets, whatever the insertion order. Goes with `eqSet`.
 *
 * @impl
 */
export function hashSet<A>(H: Hash<A>): Hash<Set<A>> {
  return { hash: (s) => hashUnordered([...s].map((x) => H.hash(x))) };
}

/**
 * {@link hashSet} for a `ReadonlySet`.
 *
 * @impl
 */
export function hashReadonlySet<A>(H: Hash<A>): Hash<ReadonlySet<A>> {
  return hashSet(H);
}

/**
 * Hash for maps, whatever the insertion order. Goes with `eqMap`.
 *
 * @impl
 */
export function hashMap<K, V>(HK: Hash<K>, HV: Hash<V>): Hash<Map<K, V>> {
  return {
    hash: (m) => hashUnordered([...m].map(([k, v]) => hashEntry(HK.hash(k), HV.hash(v)))),
  };
}

/**
 * {@link hashMap} for a `ReadonlyMap`.
 *
 * @impl
 */
export function hashReadonlyMap<K, V>(HK: Hash<K>, HV: Hash<V>): Hash<ReadonlyMap<K, V>> {
  return hashMap(HK, HV);
}

/**
 * Hash for records (own enumerable string keys), whatever the key order. Goes with `eqRecord`.
 *
 * @impl
 */
export function hashRecord<V, K extends string | number = string>(H: Hash<V>): Hash<Record<K, V>> {
  return {
    hash: (r) =>
      hashUnordered(Object.entries<V>(r).map(([k, v]) => hashEntry(hashString.hash(k), H.hash(v)))),
  };
}

/**
 * Hash for byte arrays. Goes with `eqUint8Array`.
 *
 * @impl
 */
export const hashUint8Array: Hash<Uint8Array> = {
  hash: (a) => {
    let h = 0x811c9dc5 | 0;
    for (const byte of a) h = Math.imul(h ^ byte, 0x01000193);
    return h;
  },
};

// ============================================================================
// Ord — Haskell Ord, Rust Ord, Scala Ordering
// Types supporting total ordering.
// ============================================================================

/**
 * Ordering result type.
 */
export type Ordering = -1 | 0 | 1;
export const LT: Ordering = -1;
export const EQ_ORD: Ordering = 0;
export const GT: Ordering = 1;

/**
 * Ord typeclass - total ordering with operator support.
 *
 * Laws (in addition to Eq laws):
 * - Antisymmetry: `compare(x, y) <= 0 && compare(y, x) <= 0 => equals(x, y)`
 * - Transitivity: `compare(x, y) <= 0 && compare(y, z) <= 0 => compare(x, z) <= 0`
 * - Totality: `compare(x, y) <= 0 || compare(y, x) <= 0`
 *
 * Operators dispatch via @op JSDoc tags:
 * - `a < b`  → `Ord.lessThan(a, b)`
 * - `a <= b` → `Ord.lessThanOrEqual(a, b)`
 * - `a > b`  → `Ord.greaterThan(a, b)`
 * - `a >= b` → `Ord.greaterThanOrEqual(a, b)`
 *
 * @typeclass
 */
export interface Ord<A> extends Eq<A> {
  compare(a: A, b: A): Ordering;
  /** @op < */
  lessThan(a: A, b: A): boolean;
  /** @op <= */
  lessThanOrEqual(a: A, b: A): boolean;
  /** @op > */
  greaterThan(a: A, b: A): boolean;
  /** @op >= */
  greaterThanOrEqual(a: A, b: A): boolean;
}

/**
 * Total order on numbers: `-0` and `0` compare equal, and NaN sorts after every
 * other number and is equal to itself, so `compare`, `equals` and the comparison
 * methods always agree (JS `<` / `===` do not for NaN). For non-NaN inputs this
 * is exactly `<`, `<=`, `>`, `>=`, `===`. Same semantics as `@typesugar/fp`'s
 * `ordNumber`. (`eqNumber` keeps plain `===` semantics; see there.)
 */
const compareNumber = (a: number, b: number): Ordering => {
  if (a < b) return LT;
  if (a > b) return GT;
  if (a === b) return EQ_ORD;
  // At least one is NaN.
  const an = a !== a;
  const bn = b !== b;
  return an && bn ? EQ_ORD : an ? GT : LT;
};
/** @impl */
export const ordNumber: Ord<number> = {
  equals: (a, b) => compareNumber(a, b) === EQ_ORD,
  notEquals: (a, b) => compareNumber(a, b) !== EQ_ORD,
  compare: compareNumber,
  lessThan: (a, b) => compareNumber(a, b) === LT,
  lessThanOrEqual: (a, b) => compareNumber(a, b) !== GT,
  greaterThan: (a, b) => compareNumber(a, b) === GT,
  greaterThanOrEqual: (a, b) => compareNumber(a, b) !== LT,
};

/** @impl */
export const ordBigInt: Ord<bigint> = {
  equals: (a, b) => a === b,
  notEquals: (a, b) => a !== b,
  compare: (a, b) => (a < b ? LT : a > b ? GT : EQ_ORD),
  lessThan: (a, b) => a < b,
  lessThanOrEqual: (a, b) => a <= b,
  greaterThan: (a, b) => a > b,
  greaterThanOrEqual: (a, b) => a >= b,
};

/** @impl */
export const ordString: Ord<string> = {
  equals: (a, b) => a === b,
  notEquals: (a, b) => a !== b,
  compare: (a, b) => (a < b ? LT : a > b ? GT : EQ_ORD),
  lessThan: (a, b) => a < b,
  lessThanOrEqual: (a, b) => a <= b,
  greaterThan: (a, b) => a > b,
  greaterThanOrEqual: (a, b) => a >= b,
};

/** @impl */
export const ordBoolean: Ord<boolean> = {
  equals: (a, b) => a === b,
  notEquals: (a, b) => a !== b,
  compare: (a, b) => (a === b ? EQ_ORD : a ? GT : LT),
  lessThan: (a, b) => !a && b,
  lessThanOrEqual: (a, b) => !a || b,
  greaterThan: (a, b) => a && !b,
  greaterThanOrEqual: (a, b) => a || !b,
};

/**
 * Ord by time. An invalid date sorts after every other, and equals another invalid one, as NaN does in `ordNumber`.
 *
 * @impl
 */
export const ordDate: Ord<Date> = makeOrd((a, b) => compareNumber(a.getTime(), b.getTime()));

/**
 * Create an Ord instance from a compare function.
 */
export function makeOrd<A>(compare: (a: A, b: A) => Ordering): Ord<A> {
  return {
    equals: (a, b) => compare(a, b) === EQ_ORD,
    notEquals: (a, b) => compare(a, b) !== EQ_ORD,
    compare,
    lessThan: (a, b) => compare(a, b) === LT,
    lessThanOrEqual: (a, b) => compare(a, b) !== GT,
    greaterThan: (a, b) => compare(a, b) === GT,
    greaterThanOrEqual: (a, b) => compare(a, b) !== LT,
  };
}

/**
 * Create an Ord instance by mapping to a comparable value.
 */
export function ordBy<A, B>(f: (a: A) => B, O: Ord<B>): Ord<A> {
  return {
    equals: (a, b) => O.equals(f(a), f(b)),
    notEquals: (a, b) => O.notEquals(f(a), f(b)),
    compare: (a, b) => O.compare(f(a), f(b)),
    lessThan: (a, b) => O.lessThan(f(a), f(b)),
    lessThanOrEqual: (a, b) => O.lessThanOrEqual(f(a), f(b)),
    greaterThan: (a, b) => O.greaterThan(f(a), f(b)),
    greaterThanOrEqual: (a, b) => O.greaterThanOrEqual(f(a), f(b)),
  };
}

/**
 * Reverse an Ord instance.
 */
export function reverseOrd<A>(O: Ord<A>): Ord<A> {
  return {
    equals: O.equals,
    notEquals: O.notEquals,
    compare: (a, b) => O.compare(b, a),
    lessThan: O.greaterThan,
    lessThanOrEqual: O.greaterThanOrEqual,
    greaterThan: O.lessThan,
    greaterThanOrEqual: O.lessThanOrEqual,
  };
}

/**
 * Ord for arrays (lexicographic comparison).
 *
 * @impl
 */
export function ordArray<A>(O: Ord<A>): Ord<A[]> {
  const E = eqArray({ equals: O.equals, notEquals: O.notEquals });
  const compare = (xs: A[], ys: A[]): Ordering => {
    const len = Math.min(xs.length, ys.length);
    for (let i = 0; i < len; i++) {
      const cmp = O.compare(xs[i], ys[i]);
      if (cmp !== EQ_ORD) return cmp;
    }
    return xs.length < ys.length ? LT : xs.length > ys.length ? GT : EQ_ORD;
  };
  return {
    equals: E.equals,
    notEquals: E.notEquals,
    compare,
    lessThan: (xs, ys) => compare(xs, ys) === LT,
    lessThanOrEqual: (xs, ys) => compare(xs, ys) !== GT,
    greaterThan: (xs, ys) => compare(xs, ys) === GT,
    greaterThanOrEqual: (xs, ys) => compare(xs, ys) !== LT,
  };
}

/**
 * {@link ordArray} for a `readonly` array.
 *
 * @impl
 */
export function ordReadonlyArray<A>(O: Ord<A>): Ord<readonly A[]> {
  return ordArray(O);
}

// ============================================================================
// Semigroup — Haskell Semigroup, Scala cats Semigroup
// Types with an associative binary operation.
// ============================================================================

/**
 * Semigroup typeclass - types with an associative combine operation.
 *
 * Law:
 * - Associativity: `combine(combine(a, b), c) === combine(a, combine(b, c))`
 *
 * Operators dispatch via @op JSDoc tags:
 * - `a + b` → `Semigroup.combine(a, b)` (for additive semigroups)
 *
 * @typeclass
 */
export interface Semigroup<A> {
  /** @op + */
  combine(a: A, b: A): A;
}

/** @impl */
export const semigroupString: Semigroup<string> = {
  combine: (a, b) => a + b,
};

/** @impl */
export const semigroupNumber: Semigroup<number> = {
  combine: (a, b) => a + b,
};

/** @impl */
export const semigroupBigInt: Semigroup<bigint> = {
  combine: (a, b) => a + b,
};

/**
 * Semigroup for arrays (concatenation).
 *
 * @impl
 */
export function semigroupArray<A>(): Semigroup<A[]> {
  return {
    combine: (a, b) => [...a, ...b],
  };
}

/**
 * {@link semigroupArray} for a `readonly` array.
 *
 * @impl
 */
export function semigroupReadonlyArray<A>(): Semigroup<readonly A[]> {
  return semigroupArray();
}

// ============================================================================
// Monoid — Haskell Monoid, Scala cats Monoid
// Semigroup with an identity element.
// ============================================================================

/**
 * Monoid typeclass - Semigroup with an identity element.
 *
 * Laws (in addition to Semigroup laws):
 * - Left identity: `combine(empty(), a) === a`
 * - Right identity: `combine(a, empty()) === a`
 *
 * Operators dispatch via @op JSDoc tags:
 * - `a + b` → `Monoid.combine(a, b)` (`@op` tags are not inherited, so the
 *   inherited `combine` is restated here for the monoid/ops marker)
 *
 * @typeclass
 */
export interface Monoid<A> extends Semigroup<A> {
  /** @op + */
  combine(a: A, b: A): A;
  empty(): A;
}

/** @impl */
export const monoidString: Monoid<string> = {
  combine: (a, b) => a + b,
  empty: () => "",
};

/** @impl */
export const monoidNumber: Monoid<number> = {
  combine: (a, b) => a + b,
  empty: () => 0,
};

/** @impl */
export const monoidBigInt: Monoid<bigint> = {
  combine: (a, b) => a + b,
  empty: () => 0n,
};

/**
 * Monoid for arrays (concatenation with empty array).
 *
 * @impl
 */
export function monoidArray<A>(): Monoid<A[]> {
  return {
    combine: (a, b) => [...a, ...b],
    empty: () => [],
  };
}

/**
 * {@link monoidArray} for a `readonly` array.
 *
 * @impl
 */
export function monoidReadonlyArray<A>(): Monoid<readonly A[]> {
  return monoidArray();
}

// Re-export FlatMap typeclass (HKT-based, for seq:/yield: macro)
export * from "./flatmap.js";

// Re-export ParCombine typeclass + runtime instances (for par:/yield: macro).
// Only the `typescript`-free runtime surface is re-exported here so the runtime
// `.` entry stays typescript-free (PEP-050 Case-1). The compile-time builders +
// registry live in `./par-combine.js`, loaded by the transformer via `./macros`.
export * from "./par-combine-instances.js";

// Re-export generic numeric operations
export * from "./numeric-ops.js";

// Re-export Destructure typeclass (for pattern matching, PEP-008)
export * from "./destructure.js";

// ============================================================================
// Bounded — Haskell Bounded, Rust: implicit via type, Scala: not built-in
// Types with a minimum and maximum value.
// ============================================================================

/**
 * Bounded typeclass - types with minimum and maximum values.
 * Instances are resolved from scope (PEP-052) for summon<Bounded<T>>().
 */
export interface Bounded<A> {
  minBound(): A;
  maxBound(): A;
}

/**
 * Bounds by convention: the safe-integer range, not the true extremes of
 * `number` (which are -Infinity/Infinity; `Number.MAX_VALUE` is the largest
 * finite value). Values outside these bounds exist.
 *
 * @impl
 */
export const boundedNumber: Bounded<number> = {
  minBound: () => Number.MIN_SAFE_INTEGER,
  maxBound: () => Number.MAX_SAFE_INTEGER,
};

/**
 * `bigint` is unbounded: there is no true min or max. This instance is a
 * convention that mirrors `boundedNumber` (±`Number.MAX_SAFE_INTEGER`) so code
 * that needs *some* Bounded<bigint> has one; bigints beyond these "bounds" are
 * valid values and `x <= maxBound()` does not hold for them.
 *
 * @impl
 */
export const boundedBigInt: Bounded<bigint> = {
  minBound: () => BigInt("-9007199254740991"),
  maxBound: () => BigInt("9007199254740991"),
};

/** @impl */
export const boundedBoolean: Bounded<boolean> = {
  minBound: () => false,
  maxBound: () => true,
};

/**
 * Strings have a least element (`""`) but no greatest one: any string can be
 * extended to a larger one. `maxBound` is a convention — 256 copies of U+FFFF,
 * which is greater than every string of up to 256 code units but less than
 * longer strings that start with it.
 *
 * @impl
 */
export const boundedString: Bounded<string> = {
  minBound: () => "",
  maxBound: () => "\uFFFF".repeat(256),
};

// ============================================================================
// Enum — Haskell Enum, Rust: not built-in, Scala: Enumeration
// Types with successors and predecessors, convertible to/from integers.
// ============================================================================

/**
 * Enum typeclass - types with successors/predecessors, convertible to/from integers.
 * Instances are resolved from scope (PEP-052) for summon<Enum<T>>().
 */
export interface Enum<A> {
  succ(a: A): A;
  pred(a: A): A;
  toEnum(n: number): A;
  fromEnum(a: A): number;
}

/** @impl */
export const enumNumber: Enum<number> = {
  succ: (a) => a + 1,
  pred: (a) => a - 1,
  toEnum: (n) => n,
  fromEnum: (a) => a,
};

/** @impl */
export const enumBoolean: Enum<boolean> = {
  succ: (a) => !a,
  pred: (a) => !a,
  toEnum: (n) => n !== 0,
  fromEnum: (a) => (a ? 1 : 0),
};

/** @impl */
export const enumString: Enum<string> = {
  succ: (a) =>
    a.length === 0 ? "a" : a.slice(0, -1) + String.fromCharCode(a.charCodeAt(a.length - 1) + 1),
  pred: (a) =>
    a.length === 0 ? "" : a.slice(0, -1) + String.fromCharCode(a.charCodeAt(a.length - 1) - 1),
  toEnum: (n) => String.fromCharCode(n),
  fromEnum: (a) => (a.length > 0 ? a.charCodeAt(0) : 0),
};

// ============================================================================
// Numeric — Haskell Num, Scala Numeric, Kotlin: Number
// Types supporting basic arithmetic.
// ============================================================================

/**
 * Numeric typeclass - types supporting basic arithmetic operations.
 *
 * This is the Ring abstraction: add, sub, mul with identity elements.
 * Instances are resolved from scope (PEP-052) for summon<Numeric<T>>().
 *
 * Operators dispatch via @op JSDoc tags:
 * - `a + b` → `Numeric.add(a, b)`
 * - `a - b` → `Numeric.sub(a, b)`
 * - `a * b` → `Numeric.mul(a, b)`
 *
 * `/` is deliberately NOT tagged here: it belongs to `Fractional` (true
 * division) and `Integral` (floor division), and a type with both a Numeric
 * and a Fractional instance would otherwise be an ambiguous-operator error.
 *
 * @typeclass
 */
export interface Numeric<A> {
  /** @op + */
  add(a: A, b: A): A;
  /** @op - */
  sub(a: A, b: A): A;
  /** @op * */
  mul(a: A, b: A): A;
  div(a: A, b: A): A;
  pow(a: A, b: A): A;
  negate(a: A): A;
  abs(a: A): A;
  signum(a: A): A;
  fromNumber(n: number): A;
  toNumber(a: A): number;
  zero(): A;
  one(): A;
}

/** @impl */
export const numericNumber: Numeric<number> = {
  add: (a, b) => a + b,
  sub: (a, b) => a - b,
  mul: (a, b) => a * b,
  div: (a, b) => a / b,
  pow: (a, b) => a ** b,
  negate: (a) => -a,
  abs: (a) => Math.abs(a),
  signum: (a) => Math.sign(a) as number,
  fromNumber: (n) => n,
  toNumber: (a) => a,
  zero: () => 0,
  one: () => 1,
};

/** @impl */
export const numericBigInt: Numeric<bigint> = {
  add: (a, b) => a + b,
  sub: (a, b) => a - b,
  mul: (a, b) => a * b,
  div: (a, b) => a / b,
  pow: (a, b) => a ** b,
  negate: (a) => -a,
  abs: (a) => (a < 0n ? -a : a),
  signum: (a) => (a < 0n ? -1n : a > 0n ? 1n : 0n),
  fromNumber: (n) => BigInt(Math.trunc(n)),
  toNumber: (a) => Number(a),
  zero: () => 0n,
  one: () => 1n,
};

// ============================================================================
// Integral — Haskell Integral
// Integer-like types supporting division and modulo.
// ============================================================================

/**
 * Integral typeclass - integer-like types supporting division and modulo.
 *
 * This is the Euclidean Ring abstraction.
 *
 * Operators dispatch via @op JSDoc tags (for integer types):
 * - `a / b` → `Integral.div(a, b)` (floor division)
 * - `a % b` → `Integral.mod(a, b)` (modulo)
 *
 * @typeclass
 */
export interface Integral<A> {
  /** @op / */
  div(a: A, b: A): A;
  /** @op % */
  mod(a: A, b: A): A;
  divMod(a: A, b: A): [A, A];
  quot(a: A, b: A): A;
  rem(a: A, b: A): A;
  toInteger(a: A): bigint;
}

/** @impl */
export const integralNumber: Integral<number> = {
  div: (a, b) => Math.floor(a / b),
  mod: (a, b) => {
    const r = a % b;
    // Adding `b` only when the signs differ keeps the rest exact. `+ 0` turns -0 into 0.
    return r !== 0 && r < 0 !== b < 0 ? r + b : r + 0;
  },
  divMod: (a, b) => {
    const m = integralNumber.mod(a, b);
    const q = (a - m) / b;
    return [Number.isFinite(q) ? Math.round(q) + 0 : Math.floor(a / b), m];
  },
  quot: (a, b) => Math.trunc(a / b),
  rem: (a, b) => a % b,
  toInteger: (a) => BigInt(Math.trunc(a)),
};

/** @impl */
export const integralBigInt: Integral<bigint> = {
  div: (a, b) => {
    const d = a / b;
    return a < 0n !== b < 0n && a % b !== 0n ? d - 1n : d;
  },
  mod: (a, b) => ((a % b) + b) % b,
  divMod: (a, b) => {
    const d = integralBigInt.div(a, b);
    return [d, a - d * b];
  },
  quot: (a, b) => a / b,
  rem: (a, b) => a % b,
  toInteger: (a) => a,
};

// ============================================================================
// Fractional — Haskell Fractional
// Types supporting real division.
// ============================================================================

/**
 * Fractional typeclass - types supporting real division.
 *
 * This is the Field abstraction (for fractional/floating types).
 *
 * Operators dispatch via @op JSDoc tags (for fractional types):
 * - `a / b` → `Fractional.div(a, b)` (true division)
 *
 * @typeclass
 */
export interface Fractional<A> {
  /** @op / */
  div(a: A, b: A): A;
  recip(a: A): A;
  fromRational(num: number, den: number): A;
}

/** @impl */
export const fractionalNumber: Fractional<number> = {
  div: (a, b) => a / b,
  recip: (a) => 1 / a,
  fromRational: (num, den) => num / den,
};

// ============================================================================
// Floating — Haskell Floating
// Types supporting transcendental functions.
// ============================================================================

export interface Floating<A> {
  pi(): A;
  exp(a: A): A;
  log(a: A): A;
  sqrt(a: A): A;
  pow(a: A, b: A): A;
  sin(a: A): A;
  cos(a: A): A;
  tan(a: A): A;
  asin(a: A): A;
  acos(a: A): A;
  atan(a: A): A;
  atan2(a: A, b: A): A;
  sinh(a: A): A;
  cosh(a: A): A;
  tanh(a: A): A;
}

/** @impl */
export const floatingNumber: Floating<number> = {
  pi: () => Math.PI,
  exp: Math.exp,
  log: Math.log,
  sqrt: Math.sqrt,
  pow: Math.pow,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  atan2: Math.atan2,
  sinh: Math.sinh,
  cosh: Math.cosh,
  tanh: Math.tanh,
};

// ============================================================================
// Group — Haskell Group, Scala cats-kernel Group
// Monoid with an inverse operation. Completes the algebraic chain:
// Semigroup → Monoid → Group
// ============================================================================

/**
 * Group typeclass - a Monoid with an inverse operation.
 *
 * Laws:
 * - All Monoid laws (associativity, identity)
 * - Left inverse: `combine(invert(a), a) === empty()`
 * - Right inverse: `combine(a, invert(a)) === empty()`
 *
 * `combine` is restated for the group/ops marker, as in {@link Monoid}.
 *
 * @example
 * ```typescript
 * const additiveGroup: Group<number> = {
 *   empty: () => 0,
 *   combine: (a, b) => a + b,
 *   invert: (a) => -a,
 * };
 * ```
 *
 * @typeclass
 */
export interface Group<A> extends Monoid<A> {
  /** @op + */
  combine(a: A, b: A): A;
  /** Inverse operation: combine(invert(a), a) === empty() */
  invert(a: A): A;
}

/**
 * Additive group for numbers (identity: 0, operation: +, inverse: negation)
 *
 * @impl
 */
export const groupNumber: Group<number> = {
  empty: () => 0,
  combine: (a, b) => a + b,
  invert: (a) => -a,
};

/**
 * Additive group for bigint
 *
 * @impl
 */
export const groupBigInt: Group<bigint> = {
  empty: () => 0n,
  combine: (a, b) => a + b,
  invert: (a) => -a,
};

// ============================================================================
// Clone — Rust Clone, Haskell: not built-in (pure values), Scala: not built-in
// Types that can produce a deep copy of themselves.
// ============================================================================

/**
 * Clone typeclass - deep copy of a value.
 *
 * Law:
 * - Identity: `Eq.equals(clone(a), a) === true` (when Eq is available)
 * - Independence: mutating `clone(a)` does not affect `a`
 *
 * @typeclass
 */
export interface Clone<A> {
  clone(a: A): A;
}

/** @impl */
export const cloneNumber: Clone<number> = {
  clone: (a) => a,
};

/** @impl */
export const cloneString: Clone<string> = {
  clone: (a) => a,
};

/** @impl */
export const cloneBoolean: Clone<boolean> = {
  clone: (a) => a,
};

/** @impl */
export const cloneBigInt: Clone<bigint> = {
  clone: (a) => a,
};

/** @impl */
export const cloneDate: Clone<Date> = {
  clone: (a) => new Date(a.getTime()),
};

/**
 * Create a Clone instance from a custom clone function.
 */
export function makeClone<A>(cloneFn: (a: A) => A): Clone<A> {
  return { clone: cloneFn };
}

/**
 * Clone for arrays (element-wise deep clone).
 *
 * @impl
 */
export function cloneArray<A>(C: Clone<A>): Clone<A[]> {
  return { clone: (arr) => arr.map((x) => C.clone(x)) };
}

/**
 * Clone for sets: each element cloned, in the same order.
 *
 * @impl
 */
export function cloneSet<A>(C: Clone<A>): Clone<Set<A>> {
  return { clone: (s) => new Set([...s].map((x) => C.clone(x))) };
}

/**
 * {@link cloneSet} for a `ReadonlySet`.
 *
 * @impl
 */
export function cloneReadonlySet<A>(C: Clone<A>): Clone<ReadonlySet<A>> {
  return cloneSet(C);
}

/**
 * Clone for maps: each value cloned, in the same order. The keys are kept, as a
 * derived `Clone` keeps them: a `Map` finds an entry by the key itself.
 *
 * @impl
 */
export function cloneMap<K, V>(C: Clone<V>): Clone<Map<K, V>> {
  return { clone: (m) => new Map([...m].map(([k, v]) => [k, C.clone(v)])) };
}

/**
 * {@link cloneMap} for a `ReadonlyMap`.
 *
 * @impl
 */
export function cloneReadonlyMap<K, V>(C: Clone<V>): Clone<ReadonlyMap<K, V>> {
  return cloneMap(C);
}

/**
 * Clone for records: the own enumerable string keys, with each value cloned.
 *
 * @impl
 */
export function cloneRecord<V, K extends string | number = string>(
  C: Clone<V>
): Clone<Record<K, V>> {
  return {
    clone: (r) =>
      Object.fromEntries(Object.entries<V>(r).map(([k, v]) => [k, C.clone(v)] as const)) as Record<
        K,
        V
      >,
  };
}

/**
 * {@link cloneArray} for a `readonly` array.
 *
 * @impl
 */
export function cloneReadonlyArray<A>(C: Clone<A>): Clone<readonly A[]> {
  return cloneArray(C);
}

// ============================================================================
// Debug — Rust Debug, Haskell Show (developer-facing), Swift debugDescription
// Developer-facing string representation for debugging/logging.
// ============================================================================

/**
 * Debug typeclass - developer-facing string representation.
 *
 * Unlike a human-readable display string, Debug produces unambiguous output
 * suitable for logging and debugging. Strings are quoted, types are
 * annotated, etc.
 *
 * @typeclass
 */
export interface Debug<A> {
  debug(a: A): string;
}

/** @impl */
export const debugNumber: Debug<number> = {
  debug: (a) => String(a),
};

/** @impl */
export const debugString: Debug<string> = {
  debug: (a) => JSON.stringify(a),
};

/** @impl */
export const debugBoolean: Debug<boolean> = {
  debug: (a) => String(a),
};

/** @impl */
export const debugBigInt: Debug<bigint> = {
  debug: (a) => `${a}n`,
};

/** toISOString throws for an invalid date. */
const isoDate = (d: Date): string => (Number.isNaN(d.getTime()) ? "Invalid Date" : d.toISOString());

/** @impl */
export const debugDate: Debug<Date> = {
  debug: (a) => `Date(${JSON.stringify(isoDate(a))})`,
};

/**
 * Create a Debug instance from a custom debug function.
 */
export function makeDebug<A>(debugFn: (a: A) => string): Debug<A> {
  return { debug: debugFn };
}

/**
 * Debug for arrays.
 *
 * @impl
 */
export function debugArray<A>(D: Debug<A>): Debug<A[]> {
  return { debug: (arr) => `[${arr.map((x) => D.debug(x)).join(", ")}]` };
}

/**
 * {@link debugArray} for a `readonly` array.
 *
 * @impl
 */
export function debugReadonlyArray<A>(D: Debug<A>): Debug<readonly A[]> {
  return debugArray(D);
}

// ============================================================================
// Show — Haskell Show, Scala cats Show
// A programmer-facing string for a value, often valid code that recreates it.
// ============================================================================

/**
 * Show typeclass - a programmer-facing string representation.
 *
 * Unlike `toString()`, `show` is meant for programmers: strings are quoted
 * and values are written as code that could recreate them where that is
 * practical (`Some(1)`, `[1, 2]`). `@typesugar/fp` re-exports this typeclass
 * and adds combinators and instances for its data types.
 *
 * @typeclass
 */
export interface Show<A> {
  show(a: A): string;
}

/** @impl */
export const showString: Show<string> = {
  show: (s) => JSON.stringify(s),
};

/** @impl */
export const showNumber: Show<number> = {
  show: (n) => String(n),
};

/** @impl */
export const showBoolean: Show<boolean> = {
  show: (b) => String(b),
};

/** @impl */
export const showBigInt: Show<bigint> = {
  show: (n) => `${n}n`,
};

/** @impl */
export const showUndefined: Show<undefined> = {
  show: () => "undefined",
};

/** @impl */
export const showNull: Show<null> = {
  show: () => "null",
};

/** @impl */
export const showDate: Show<Date> = {
  show: (d) => `Date(${isoDate(d)})`,
};

/** @impl */
export const showSymbol: Show<symbol> = {
  show: (s) => s.toString(),
};

/**
 * Create a Show instance from a function.
 */
export function makeShow<A>(show: (a: A) => string): Show<A> {
  return { show };
}

/**
 * Show for arrays.
 *
 * @impl
 */
export function showArray<A>(S: Show<A>): Show<A[]> {
  return { show: (arr) => `[${arr.map((a) => S.show(a)).join(", ")}]` };
}

/**
 * {@link showArray} for a `readonly` array.
 *
 * @impl
 */
export function showReadonlyArray<A>(S: Show<A>): Show<readonly A[]> {
  return showArray(S);
}

// ============================================================================
// Json — Scala circe Codec, Rust serde, Haskell aeson ToJSON/FromJSON
// Types that can be serialized to/from JSON.
// ============================================================================

/**
 * Default - a default value for a type.
 *
 * `@derive(Default)` builds one from each field's default.
 *
 * @typeclass
 */
export interface Default<A> {
  default(): A;
}

/**
 * TypeGuard - a runtime check that an unknown value is an `A`.
 *
 * `@derive(TypeGuard)` builds one from the type's fields.
 *
 * @typeclass
 */
export interface TypeGuard<A> {
  is(value: unknown): boolean;
}

/**
 * Json typeclass - bidirectional JSON serialization.
 *
 * Laws:
 * - Round-trip: `fromJson(toJson(a))` deeply equals `a`
 *
 * @typeclass
 */
export interface Json<A> {
  toJson(a: A): unknown;
  fromJson(json: unknown): A;
}

/** @impl */
export const jsonNumber: Json<number> = {
  toJson: (a) => a,
  fromJson: (json) => json as number,
};

/** @impl */
export const jsonString: Json<string> = {
  toJson: (a) => a,
  fromJson: (json) => json as string,
};

/** @impl */
export const jsonBoolean: Json<boolean> = {
  toJson: (a) => a,
  fromJson: (json) => json as boolean,
};

/** @impl */
export const jsonBigInt: Json<bigint> = {
  toJson: (a) => String(a),
  fromJson: (json) => BigInt(json as string),
};

/** @impl */
export const jsonDate: Json<Date> = {
  toJson: (a) => a.toISOString(),
  fromJson: (json) => new Date(json as string),
};

/**
 * Create a Json instance from custom serialization functions.
 */
export function makeJson<A>(toJson: (a: A) => unknown, fromJson: (json: unknown) => A): Json<A> {
  return { toJson, fromJson };
}

/**
 * Json for arrays (element-wise serialization).
 *
 * @impl
 */
export function jsonArray<A>(J: Json<A>): Json<A[]> {
  return {
    toJson: (arr) => arr.map((x) => J.toJson(x)),
    fromJson: (json) => (json as unknown[]).map((x) => J.fromJson(x)),
  };
}

/**
 * {@link jsonArray} for a `readonly` array.
 *
 * @impl
 */
export function jsonReadonlyArray<A>(J: Json<A>): Json<readonly A[]> {
  return jsonArray(J);
}
