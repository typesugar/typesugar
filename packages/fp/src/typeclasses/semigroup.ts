/**
 * Semigroup and Monoid Typeclasses
 *
 * Semigroup: A type with an associative binary operation.
 * Monoid: A Semigroup with an identity element.
 *
 * `Semigroup` and `Monoid` are `@typesugar/std`'s own typeclasses,
 * re-exported, so an fp instance is a std instance and std's operator and
 * method syntax works on it. `Monoid.empty` is a method: `M.empty()`. The
 * combinators and the product, all and any instances below are fp's.
 *
 * Laws:
 *   - Semigroup Associativity: combine(combine(x, y), z) === combine(x, combine(y, z))
 *   - Monoid Left Identity: combine(empty(), x) === x
 *   - Monoid Right Identity: combine(x, empty()) === x
 */

import type { Semigroup, Monoid } from "@typesugar/std/typeclasses";
import {
  semigroupNumber,
  monoidNumber,
  semigroupString,
  monoidString,
} from "@typesugar/std/typeclasses";

import { combineMany, concatArrays } from "../internal/combine-many.js";

export type { Semigroup, Monoid };

// ============================================================================
// Derived Operations
// ============================================================================

/**
 * Combine all elements using the Semigroup
 */
export function combineAll<A>(S: Semigroup<A>): (as: A[]) => A | undefined {
  return (as) => {
    if (as.length === 0) return undefined;
    return combineMany(S, as);
  };
}

/**
 * Combine all elements using the Monoid (returns empty for empty array)
 */
export function combineAllMonoid<A>(M: Monoid<A>): (as: A[]) => A {
  return (as) => combineMany(M, [M.empty()].concat(as));
}

/**
 * Repeat a value n times and combine
 */
export function combineN<A>(S: Semigroup<A>): (a: A, n: number) => A {
  return (a, n) => {
    if (n <= 0) throw new Error("n must be positive");
    if (n === 1) return a;
    let result = a;
    for (let i = 1; i < n; i++) {
      result = S.combine(result, a);
    }
    return result;
  };
}

/**
 * Intercalate - combine with a separator between elements
 */
export function intercalate<A>(S: Semigroup<A>): (sep: A, as: A[]) => A | undefined {
  return (sep, as) => {
    if (as.length === 0) return undefined;
    if (as.length === 1) return as[0];
    return as.slice(1).reduce((acc, a) => S.combine(S.combine(acc, sep), a), as[0]);
  };
}

/**
 * Returns true if the value equals the monoid's empty
 */
export function isEmpty<A>(M: Monoid<A>, eq: (x: A, y: A) => boolean): (a: A) => boolean {
  return (a) => eq(a, M.empty());
}

// ============================================================================
// Semigroup Combinators
// ============================================================================

/**
 * Reverse the order of combination
 */
export function reverse<A>(S: Semigroup<A>): Semigroup<A> {
  return {
    combine: (x, y) => S.combine(y, x),
  };
}

/**
 * Always return the first argument
 */
export function first<A>(): Semigroup<A> {
  return {
    combine: (x, _) => x,
  };
}

/**
 * Always return the last argument
 */
export function last<A>(): Semigroup<A> {
  return {
    combine: (_, y) => y,
  };
}

/**
 * Return the minimum of two values
 */
export function min<A>(compare: (x: A, y: A) => number): Semigroup<A> {
  return {
    combine: (x, y) => (compare(x, y) <= 0 ? x : y),
  };
}

/**
 * Return the maximum of two values
 */
export function max<A>(compare: (x: A, y: A) => number): Semigroup<A> {
  return {
    combine: (x, y) => (compare(x, y) >= 0 ? x : y),
  };
}

// ============================================================================
// Common Instances
// ============================================================================

/**
 * Semigroup and Monoid for string concatenation, and for number addition
 * (`semigroupSum`, `monoidSum`): std's instances, re-exported, so a program
 * that sees both packages has one instance of each, not two.
 */
export { semigroupString, monoidString };
export { semigroupNumber as semigroupSum, monoidNumber as monoidSum };

/**
 * Semigroup for number multiplication. This and the other alternatives below
 * (product, boolean AND and OR) are dictionaries, not instances: they are
 * checked with `satisfies`, not annotated, so `summon<Semigroup<number>>()`
 * finds only the sum (std's) and `Monoid<boolean>` has no instance to be
 * ambiguous between. Pass the one you mean.
 */
export const semigroupProduct = {
  combine: (x: number, y: number): number => x * y,
} satisfies Semigroup<number>;
/**
 * Monoid for number multiplication.
 */
export const monoidProduct = {
  ...semigroupProduct,
  empty: (): number => 1,
} satisfies Monoid<number>;
/**
 * Semigroup for boolean AND.
 */
export const semigroupAll = {
  combine: (x: boolean, y: boolean): boolean => x && y,
} satisfies Semigroup<boolean>;
/**
 * Monoid for boolean AND.
 */
export const monoidAll = {
  ...semigroupAll,
  empty: (): boolean => true,
} satisfies Monoid<boolean>;
/**
 * Semigroup for boolean OR.
 */
export const semigroupAny = {
  combine: (x: boolean, y: boolean): boolean => x || y,
} satisfies Semigroup<boolean>;
/**
 * Monoid for boolean OR.
 */
export const monoidAny = {
  ...semigroupAny,
  empty: (): boolean => false,
} satisfies Monoid<boolean>;
/**
 * Semigroup for arrays (concatenation)
 */
export function semigroupArray<A>(): Semigroup<A[]> {
  return {
    combine: concatArrays as Semigroup<A[]>["combine"],
  };
}

/**
 * Monoid for arrays (concatenation with empty)
 */
export function monoidArray<A>(): Monoid<A[]> {
  return {
    ...semigroupArray<A>(),
    empty: () => [],
  };
}

/**
 * Semigroup for functions (composition)
 */
export function semigroupFunction<A>(): Semigroup<(a: A) => A> {
  return {
    combine: (f, g) => (a) => f(g(a)),
  };
}

/**
 * Monoid for functions (composition with identity)
 */
export function monoidFunction<A>(): Monoid<(a: A) => A> {
  return {
    ...semigroupFunction<A>(),
    empty: () => (a) => a,
  };
}

/**
 * Semigroup for tuples (combines component-wise)
 */
export function semigroupTuple<A, B>(SA: Semigroup<A>, SB: Semigroup<B>): Semigroup<[A, B]> {
  return {
    combine: ([a1, b1], [a2, b2]) => [SA.combine(a1, a2), SB.combine(b1, b2)],
  };
}

/**
 * Monoid for tuples
 */
export function monoidTuple<A, B>(MA: Monoid<A>, MB: Monoid<B>): Monoid<[A, B]> {
  return {
    ...semigroupTuple(MA, MB),
    empty: () => [MA.empty(), MB.empty()],
  };
}

/**
 * Semigroup for records (combines values with the same key)
 */
export function semigroupRecord<K extends string, V>(S: Semigroup<V>): Semigroup<Record<K, V>> {
  return {
    combine: (x, y) => {
      // Own enumerable keys only (`key in obj` would see inherited members
      // like `constructor`), and keys are defined, not assigned, so a
      // "__proto__" key is stored as data rather than replacing the prototype.
      const result = {} as Record<K, V>;
      const hasOwn = Object.prototype.hasOwnProperty;
      const put = (key: K, value: V) =>
        Object.defineProperty(result, key, {
          value,
          writable: true,
          enumerable: true,
          configurable: true,
        });
      for (const key of Object.keys(x) as K[]) put(key, x[key]);
      for (const key of Object.keys(y) as K[]) {
        put(key, hasOwn.call(result, key) ? S.combine(result[key], y[key]) : y[key]);
      }
      return result;
    },
  };
}

// ============================================================================
// Instance Creators
// ============================================================================

/**
 * Create a Semigroup from a combine function
 */
export function makeSemigroup<A>(combine: (x: A, y: A) => A): Semigroup<A> {
  return { combine };
}

/**
 * Create a Monoid from an empty value and a combine function. `empty` is
 * returned by every `empty()` call, so it should not be mutated.
 */
export function makeMonoid<A>(empty: A, combine: (x: A, y: A) => A): Monoid<A> {
  return { empty: () => empty, combine };
}

// ============================================================================
// Dual
// ============================================================================

/**
 * The dual of a Semigroup (reverses the combine order)
 */
export function getDual<A>(S: Semigroup<A>): Semigroup<A> {
  return reverse(S);
}

/**
 * The dual of a Monoid
 */
export function getDualMonoid<A>(M: Monoid<A>): Monoid<A> {
  return {
    ...getDual(M),
    empty: () => M.empty(),
  };
}

// ============================================================================
// Endo
// ============================================================================

/**
 * Endomorphism - a function from A to A
 */
export type Endo<A> = (a: A) => A;

/**
 * Monoid for endomorphisms (function composition)
 */
export function monoidEndo<A>(): Monoid<Endo<A>> {
  return {
    combine: (f, g) => (a) => f(g(a)),
    empty: () => (a) => a,
  };
}
