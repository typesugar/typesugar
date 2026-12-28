/**
 * Range Type
 *
 * Inspired by:
 * - Scala (Range, NumericRange, inclusive/exclusive, by, contains, map, foreach)
 * - Kotlin (IntRange, LongRange, CharRange, step, reversed, contains, first, last)
 * - Rust (Range, RangeInclusive, Iterator trait on ranges)
 * - Haskell ([1..10], [1,3..10], enumFromTo, enumFromThenTo)
 * - Python (range, slice)
 * - Ruby (Range, each, step, include?, to_a)
 *
 * Build a Range with the `to`/`until` number extensions (`(1).to(10)`,
 * `(0).until(n)`); its methods (`step`, `toArray`, `map`, ...) are the
 * extensions in `extensions/range.ts`.
 */

declare global {
  /**
   * Empty, but for a ts-patched tsc: `globals.ts` declares the methods here. It can't add them to
   * `Range` itself: the package has that twice, for `import` and for `require`, and a module's
   * augmentation reaches one of them.
   *
   * An object literal lacks those methods, so where `globals.ts` is in the program, as it is in std's
   * own, one needs `as Range`.
   */
  interface TypesugarRangeMethods {}
}

export interface Range extends TypesugarRangeMethods {
  readonly start: number;
  readonly end: number;
  /** The distance between elements, set with the `step` extension (`(0).to(10).step(2)`). */
  readonly stride: number;
  readonly inclusive: boolean;
}

// ============================================================================
// Typeclass Instances
// ============================================================================

import type { Eq, Ord } from "../typeclasses/index.js";
import { EQ_ORD, GT, LT, makeOrd, ordNumber } from "../typeclasses/index.js";

/**
 * Eq instance for Range.
 * Two ranges are equal if they have the same start, end, stride and inclusive flag.
 *
 * @impl
 */
export const eqRange: Eq<Range> = {
  equals: (a, b) =>
    a.start === b.start && a.end === b.end && a.stride === b.stride && a.inclusive === b.inclusive,
  notEquals: (a, b) =>
    a.start !== b.start || a.end !== b.end || a.stride !== b.stride || a.inclusive !== b.inclusive,
};

/**
 * Ord instance for Range.
 * Compares lexicographically by: start, end, stride (each as `ordNumber` does), inclusive.
 *
 * @impl
 */
export const ordRange: Ord<Range> = makeOrd(
  (a, b) =>
    ordNumber.compare(a.start, b.start) ||
    ordNumber.compare(a.end, b.end) ||
    ordNumber.compare(a.stride, b.stride) ||
    (a.inclusive === b.inclusive ? EQ_ORD : a.inclusive ? GT : LT)
);
