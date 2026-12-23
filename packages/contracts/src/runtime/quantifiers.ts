/**
 * `forall`, `exists` and `range`: conditions about every element (PEP-069 Wave 5).
 *
 * Ordinary functions, not macros: what they do here is all that they mean, with
 * the transformer and without it. The prover knows them by the declarations in
 * this file (`prover/quantifiers.ts`) and relies on exactly this:
 *
 * - every index from 0 to `length` is read, so a hole counts as `undefined`, as
 *   it does in `for…of` (`every` and `some` skip it);
 * - no method of the array is called, since a subclass may have its own;
 * - the first element that settles the answer is the last one read.
 *
 * Runtime code: must not import `typescript` (PEP-050).
 */

/** What only {@link range} gives a value. */
declare const madeByRange: unique symbol;

/** The integers from `from` up to but not including `to`. */
export interface Range {
  readonly from: number;
  readonly to: number;
  readonly [madeByRange]: true;
}

/**
 * The integers from `from` up to but not including `to`, for {@link forall} and
 * {@link exists}: `forall(range(1, xs.length), (i) => xs[i - 1] <= xs[i])`.
 *
 * `range(0.5, 3)` is 1 and 2. A range whose `from` is not less than its `to`
 * has no integers, and neither has one with a `NaN` bound. One that no loop
 * could finish (`range(0, Infinity)`) throws a `RangeError`.
 *
 * @pure
 */
export function range(from: number, to: number): Range {
  if (!(from < to)) return { from: 0, to: 0 } as Range;
  const first = Math.ceil(from) + 0; // -0 is 0
  const end = Math.ceil(to);
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(end)) {
    throw new RangeError(`range(${from}, ${to}): both bounds must be finite, and exact integers`);
  }
  return { from: first, to: end } as Range;
}

/**
 * Is `predicate` true of every element of an array, or every integer in a
 * {@link range}? True of an empty one. Reads each element once: O(n).
 *
 * `T` is `any` where there is nothing to infer it from: `result` in a
 * postcondition has no type until the macro gives it one.
 *
 * @pure
 */
export function forall<T = any>(
  over: ArrayLike<T>,
  predicate: (value: T, index: number) => unknown
): boolean;
export function forall(over: Range, predicate: (value: number) => unknown): boolean;
export function forall(
  over: ArrayLike<unknown> | Range,
  predicate: (value: never, index: number) => unknown
): boolean {
  return !isAny(over, predicate, false);
}

/**
 * Is `predicate` true of some element of an array, or some integer in a
 * {@link range}? False of an empty one. O(n).
 *
 * @pure
 */
export function exists<T = any>(
  over: ArrayLike<T>,
  predicate: (value: T, index: number) => unknown
): boolean;
export function exists(over: Range, predicate: (value: number) => unknown): boolean;
export function exists(
  over: ArrayLike<unknown> | Range,
  predicate: (value: never, index: number) => unknown
): boolean {
  return isAny(over, predicate, true);
}

/** Is there an element that `predicate` is `wanted` of? */
function isAny(
  over: ArrayLike<unknown> | Range,
  predicate: (value: never, index: number) => unknown,
  wanted: boolean
): boolean {
  if (!isArrayLike(over)) {
    const { from, to } = over;
    // `result` has no type in a postcondition, so it may be a `Map`.
    if (typeof from !== "number") throw new TypeError("forall and exists take an array or a range");
    for (let i = from; i < to; i++) {
      if (Boolean((predicate as (value: number) => unknown)(i)) === wanted) return true;
    }
    return false;
  }
  const { length } = over;
  for (let i = 0; i < length; i++) {
    if (Boolean(predicate(over[i] as never, i)) === wanted) return true;
  }
  return false;
}

const isArrayLike = (over: ArrayLike<unknown> | Range): over is ArrayLike<unknown> =>
  typeof (over as ArrayLike<unknown>).length === "number";
