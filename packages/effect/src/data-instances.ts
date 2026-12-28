/**
 * std's typeclasses for Effect's `BigDecimal`, `Duration` and `DateTime`.
 *
 * Each instance calls Effect's own function, so `a === b` with `Eq`'s operators
 * is `BigDecimal.Equivalence(a, b)`, and `price * qty` is
 * `BigDecimal.multiply(price, qty)`.
 *
 * `Eq` and `Ord` follow Effect's `Equivalence` and `Order`, which compare what a
 * value means. `Equal.equals` also looks at how it is stored: it tells
 * `Duration.millis(1)` from `Duration.nanos(1000000n)`, and one instant in UTC
 * from the same instant in a time zone. `Hash` must agree with `Eq`, so for
 * those two types it doesn't use Effect's `Hash.hash`.
 *
 * @module
 */

import { BigDecimal, DateTime, Duration, Hash as EffectHash, Option } from "effect";
import {
  hashBigInt,
  hashBy,
  hashNumber,
  makeEq,
  makeHash,
  makeOrd,
  powFrac,
  type Eq,
  type Fractional,
  type Hash,
  type Monoid,
  type Numeric,
  type Ord,
  type Semigroup,
} from "@typesugar/std";

// ============================================================================
// BigDecimal
// ============================================================================

/** @impl */
export const eqEffectBigDecimal: Eq<BigDecimal.BigDecimal> = makeEq(BigDecimal.Equivalence);

/** @impl */
export const ordEffectBigDecimal: Ord<BigDecimal.BigDecimal> = makeOrd(BigDecimal.Order);

/** @impl */
export const hashEffectBigDecimal: Hash<BigDecimal.BigDecimal> = makeHash(EffectHash.hash);

const one = BigDecimal.fromBigInt(1n);
const zero = BigDecimal.fromBigInt(0n);

/** Effect has no power function. The exponent has to be a whole number; a negative one divides. */
function power(base: BigDecimal.BigDecimal, exponent: BigDecimal.BigDecimal) {
  const n = BigDecimal.unsafeToNumber(exponent);
  // `n` is rounded, so ask the exponent itself for digits after the point.
  if (!Number.isSafeInteger(n) || BigDecimal.normalize(exponent).scale > 0) {
    throw new RangeError(
      `BigDecimal pow: the exponent must be a whole number, got ${BigDecimal.format(exponent)}`
    );
  }
  return powFrac(base, n, numericEffectBigDecimal, fractionalEffectBigDecimal);
}

/**
 * `+`, `-` and `*` on `BigDecimal`. `div` and a negative `pow` throw a
 * `RangeError` for a zero divisor, and `fromNumber` for a number that isn't
 * finite, as Effect's `unsafe` functions do.
 *
 * @impl
 */
export const numericEffectBigDecimal: Numeric<BigDecimal.BigDecimal> = {
  add: (a, b) => BigDecimal.sum(a, b),
  sub: (a, b) => BigDecimal.subtract(a, b),
  mul: (a, b) => BigDecimal.multiply(a, b),
  div: (a, b) => BigDecimal.unsafeDivide(a, b),
  pow: power,
  negate: (a) => BigDecimal.negate(a),
  abs: (a) => BigDecimal.abs(a),
  signum: (a) => BigDecimal.fromBigInt(BigInt(BigDecimal.sign(a))),
  fromNumber: (n) => BigDecimal.unsafeFromNumber(n),
  toNumber: (a) => BigDecimal.unsafeToNumber(a),
  zero: () => zero,
  one: () => one,
};

/**
 * `/` on `BigDecimal`, which throws a `RangeError` for a zero divisor. Effect
 * cuts a quotient that never ends, such as 1 / 3, after 100 digits. Call
 * `BigDecimal.divide` to get an `Option` instead.
 *
 * @impl
 */
export const fractionalEffectBigDecimal: Fractional<BigDecimal.BigDecimal> = {
  div: (a, b) => BigDecimal.unsafeDivide(a, b),
  recip: (a) => BigDecimal.unsafeDivide(one, a),
  fromRational: (num, den) =>
    BigDecimal.unsafeDivide(BigDecimal.unsafeFromNumber(num), BigDecimal.unsafeFromNumber(den)),
};

// ============================================================================
// Duration
// ============================================================================

/** @impl */
export const eqEffectDuration: Eq<Duration.Duration> = makeEq(Duration.Equivalence);

/** @impl */
export const ordEffectDuration: Ord<Duration.Duration> = makeOrd(Duration.Order);

/**
 * Durations of one length hash alike, whether Effect stores them in milliseconds or nanoseconds.
 *
 * @impl
 */
export const hashEffectDuration: Hash<Duration.Duration> = makeHash((a) =>
  Option.match(Duration.toNanos(a), { onNone: () => -1, onSome: (n) => hashBigInt.hash(n) })
);

/** @impl */
export const semigroupEffectDuration: Semigroup<Duration.Duration> = {
  combine: (a, b) => Duration.sum(a, b),
};

/** @impl */
export const monoidEffectDuration: Monoid<Duration.Duration> = {
  combine: (a, b) => Duration.sum(a, b),
  empty: () => Duration.zero,
};

// ============================================================================
// DateTime: `Utc | Zoned`, and each of the two, which `DateTime.unsafeMake` and
// `DateTime.unsafeMakeZoned` return
// ============================================================================

/** @impl */
export const eqEffectDateTime: Eq<DateTime.DateTime> = makeEq(DateTime.Equivalence);
/** @impl */
export const eqEffectUtc: Eq<DateTime.Utc> = eqEffectDateTime;
/** @impl */
export const eqEffectZoned: Eq<DateTime.Zoned> = eqEffectDateTime;

/** @impl */
export const ordEffectDateTime: Ord<DateTime.DateTime> = makeOrd(DateTime.Order);
/** @impl */
export const ordEffectUtc: Ord<DateTime.Utc> = ordEffectDateTime;
/** @impl */
export const ordEffectZoned: Ord<DateTime.Zoned> = ordEffectDateTime;

/** @impl */
export const hashEffectDateTime: Hash<DateTime.DateTime> = hashBy(
  DateTime.toEpochMillis,
  hashNumber
);
/** @impl */
export const hashEffectUtc: Hash<DateTime.Utc> = hashEffectDateTime;
/** @impl */
export const hashEffectZoned: Hash<DateTime.Zoned> = hashEffectDateTime;
