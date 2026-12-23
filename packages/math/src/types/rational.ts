/**
 * Rational Numbers
 *
 * Exact rational arithmetic using bigint numerator and denominator.
 * All operations return normalized (reduced) form with positive denominator.
 *
 * @example
 * ```typescript
 * const half = rational(1n, 2n);
 * const third = rational(1n, 3n);
 * const sum = numericRational.add(half, third); // 5/6
 * ```
 */

import type { Numeric, Fractional, Ord } from "@typesugar/std";
import { roundDiv } from "./rounding.js";

/**
 * Exact rational number represented as num/den.
 * Invariants:
 * - den > 0 (denominator always positive)
 * - gcd(|num|, den) = 1 (always in reduced form)
 */
export interface Rational {
  readonly num: bigint;
  readonly den: bigint;
}

/**
 * Compute GCD of two bigints using Euclidean algorithm.
 */
function gcd(a: bigint, b: bigint): bigint {
  a = a < 0n ? -a : a;
  b = b < 0n ? -b : b;
  while (b !== 0n) {
    const t = b;
    b = a % b;
    a = t;
  }
  return a;
}

/**
 * Normalize a rational: reduce to lowest terms, ensure positive denominator.
 */
function normalize(num: bigint, den: bigint): Rational {
  if (den === 0n) {
    throw new RangeError("Rational: denominator cannot be zero");
  }

  if (num === 0n) {
    return { num: 0n, den: 1n };
  }

  // Ensure positive denominator
  if (den < 0n) {
    num = -num;
    den = -den;
  }

  // Reduce to lowest terms
  const g = gcd(num, den);
  return {
    num: num / g,
    den: den / g,
  };
}

/**
 * Create a rational number from bigint numerator and denominator.
 * Auto-reduces and normalizes sign.
 *
 * @param num - Numerator (bigint or number)
 * @param den - Denominator (bigint or number), defaults to 1
 * @returns Normalized rational in lowest terms
 * @throws RangeError if denominator is zero
 */
export function rational(num: bigint | number, den: bigint | number = 1n): Rational {
  return normalize(integerArg(num, "numerator"), integerArg(den, "denominator"));
}

/**
 * Number arguments must be integers: truncating them silently turned
 * `rat(0.5)` into 0 and `rational(1.5, 2)` into 1/2 (MU-19).
 */
function integerArg(x: bigint | number, what: string): bigint {
  if (typeof x === "bigint") return x;
  if (!Number.isInteger(x)) {
    throw new RangeError(
      `Rational: ${what} must be an integer, got ${x} (use rationalFromNumber for non-integers)`
    );
  }
  return BigInt(x);
}

/**
 * Convenience constructor for rationals from numbers.
 * Equivalent to rational(num, den) with number arguments.
 */
export function rat(num: number, den: number = 1): Rational {
  return rational(num, den);
}

/**
 * Convert a number to a short rational that converts back to exactly the same
 * number (0.1 is 1/10), or, if that needs a denominator above `maxDenominator`,
 * to the closest rational within the bound.
 *
 * @param n - Number to convert
 * @param maxDenominator - Maximum denominator allowed (default: 1000000)
 * @returns Rational approximation of n
 */
export function fromNumber(n: number, maxDenominator: bigint = 1000000n): Rational {
  if (maxDenominator < 1n && !Number.isInteger(n)) {
    throw new RangeError(`fromNumber: maxDenominator must be at least 1, got ${maxDenominator}`);
  }
  return approximate(n, maxDenominator < 1n ? 1n : maxDenominator);
}

/** The exact value of a finite double as a fraction with a positive denominator. */
function exactFraction(n: number): [bigint, bigint] {
  let den = 1n;
  while (!Number.isInteger(n)) {
    n *= 2; // exact: only the exponent changes
    den *= 2n;
  }
  return [BigInt(n), den];
}

function approximate(n: number, maxDenominator: bigint): Rational {
  if (!Number.isFinite(n)) {
    throw new RangeError("fromNumber: cannot convert non-finite number");
  }
  if (n < 0) {
    const r = approximate(-n, maxDenominator);
    return { num: -r.num, den: r.den };
  }

  // Continued fraction expansion in bigint: a floating-point remainder loses
  // the later terms, and an absolute tolerance would call small numbers zero.
  const [num, den] = exactFraction(n);
  let [p0, q0, p1, q1] = [0n, 1n, 1n, 0n];
  let [a, b] = [num, den];
  while (b !== 0n) {
    const term = a / b;
    const q2 = q0 + term * q1;
    if (q2 > maxDenominator) {
      // Closest within the bound: the last convergent or this semiconvergent.
      const k = (maxDenominator - q0) / q1;
      const ps = p0 + k * p1;
      const qs = q0 + k * q1;
      const errLast = abs(p1 * den - num * q1) * qs;
      const errSemi = abs(ps * den - num * qs) * q1;
      return errSemi < errLast ? { num: ps, den: qs } : { num: p1, den: q1 };
    }
    [p0, q0, p1, q1] = [p1, q1, p0 + term * p1, q2];
    [a, b] = [b, a - term * b];
    if (toNumber({ num: p1, den: q1 }) === n) break;
  }
  return { num: p1, den: q1 };
}

function abs(x: bigint): bigint {
  return x < 0n ? -x : x;
}

/**
 * Convert a rational to the nearest floating-point number, whatever the size
 * of its numerator and denominator.
 */
export function toNumber(r: Rational): number {
  const num = Number(r.num);
  const den = Number(r.den);
  if (Number.isSafeInteger(num) && Number.isSafeInteger(den)) return num / den;

  // Scale so that the integer quotient keeps at least 60 significant bits.
  const bits = (x: bigint): number => x.toString(16).length * 4;
  let n = abs(r.num);
  let d = r.den;
  const shift = 68 - (bits(n) - bits(d));
  if (shift > 0) n <<= BigInt(shift);
  else d <<= BigInt(-shift);
  let q = n / d;
  if (n % d !== 0n) q |= 1n; // keep a tie from hiding a non-zero remainder
  // A subnormal has fewer than 53 bits, so round once to its last place, 2^-1074.
  const drop = shift - 1074;
  if (drop > 0 && q < 1n << BigInt(53 + drop)) {
    const units = Number(roundDiv(q, 1n << BigInt(drop))) * Number.MIN_VALUE;
    return r.num < 0n ? -units : units;
  }
  let result = Number(q);
  // 2 ** -shift can itself overflow or underflow, so apply it in steps.
  let e = -shift;
  for (; e < -1000 && result !== 0; e += 1000) result *= 2 ** -1000;
  for (; e > 1000 && result !== Infinity; e -= 1000) result *= 2 ** 1000;
  if (result !== 0 && result !== Infinity) result *= 2 ** e;
  return r.num < 0n ? -result : result;
}

/**
 * Check if a rational represents an integer (denominator is 1).
 */
export function isInteger(r: Rational): boolean {
  return r.den === 1n;
}

/**
 * Format a rational as a string "num/den" or just "num" if integer.
 */
export function toString(r: Rational): string {
  if (r.den === 1n) {
    return r.num.toString();
  }
  return `${r.num}/${r.den}`;
}

/**
 * Numeric instance for Rational numbers.
 * Supports add, sub, mul with exact arithmetic.
 */
/** @impl Numeric<Rational> */
export const numericRational: Numeric<Rational> = {
  add: (a, b) => normalize(a.num * b.den + b.num * a.den, a.den * b.den),

  sub: (a, b) => normalize(a.num * b.den - b.num * a.den, a.den * b.den),

  mul: (a, b) => normalize(a.num * b.num, a.den * b.den),

  div: (a, b) => {
    if (b.num === 0n) throw new RangeError("Rational division by zero");
    return normalize(a.num * b.den, a.den * b.num);
  },

  pow: (a, b) => {
    if (b.den !== 1n) {
      throw new RangeError(`Rational pow: exponent must be an integer, got ${b.num}/${b.den}`);
    }
    const n = b.num;
    if (n >= 0n) {
      return normalize(a.num ** n, a.den ** n);
    }
    const posN = -n;
    return normalize(a.den ** posN, a.num ** posN);
  },

  negate: (a) => ({ num: -a.num, den: a.den }),

  abs: (a) => ({ num: a.num < 0n ? -a.num : a.num, den: a.den }),

  signum: (a) =>
    a.num < 0n ? { num: -1n, den: 1n } : a.num > 0n ? { num: 1n, den: 1n } : { num: 0n, den: 1n },

  fromNumber: (n) => fromNumber(n),

  toNumber,

  zero: () => ({ num: 0n, den: 1n }),

  one: () => ({ num: 1n, den: 1n }),
};
/**
 * Fractional instance for Rational numbers.
 * Supports exact division.
 */
/** @impl Fractional<Rational> */
export const fractionalRational: Fractional<Rational> = {
  div: (a, b) => {
    if (b.num === 0n) {
      throw new RangeError("Rational division by zero");
    }
    return normalize(a.num * b.den, a.den * b.num);
  },

  recip: (a) => {
    if (a.num === 0n) {
      throw new RangeError("Rational reciprocal of zero");
    }
    return normalize(a.den, a.num);
  },

  fromRational: (num, den) => rational(num, den),
};
/**
 * Ord instance for Rational numbers.
 * Compares by cross-multiplication to avoid floating-point.
 */
/** @impl Ord<Rational> */
export const ordRational: Ord<Rational> = {
  equals: (a, b) => a.num === b.num && a.den === b.den,
  notEquals: (a, b) => a.num !== b.num || a.den !== b.den,
  compare: (a, b) => {
    // a/b vs c/d => compare a*d vs c*b
    const lhs = a.num * b.den;
    const rhs = b.num * a.den;
    return lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
  },
  lessThan: (a, b) => a.num * b.den < b.num * a.den,
  lessThanOrEqual: (a, b) => a.num * b.den <= b.num * a.den,
  greaterThan: (a, b) => a.num * b.den > b.num * a.den,
  greaterThanOrEqual: (a, b) => a.num * b.den >= b.num * a.den,
};
/**
 * Check equality of two rationals.
 */
export function equals(a: Rational, b: Rational): boolean {
  return a.num === b.num && a.den === b.den;
}

/**
 * Check if a rational is zero.
 */
export function isZero(r: Rational): boolean {
  return r.num === 0n;
}

/**
 * Check if a rational is positive.
 */
export function isPositive(r: Rational): boolean {
  return r.num > 0n;
}

/**
 * Check if a rational is negative.
 */
export function isNegative(r: Rational): boolean {
  return r.num < 0n;
}

/**
 * Floor of a rational (largest integer <= r).
 */
export function floor(r: Rational): bigint {
  if (r.num >= 0n) {
    return r.num / r.den;
  }
  return (r.num - r.den + 1n) / r.den;
}

/**
 * Ceiling of a rational (smallest integer >= r).
 */
export function ceil(r: Rational): bigint {
  if (r.num >= 0n) {
    return (r.num + r.den - 1n) / r.den;
  }
  return r.num / r.den;
}

/**
 * Truncate a rational toward zero.
 */
export function trunc(r: Rational): bigint {
  return r.num / r.den;
}

/**
 * Compute the power of a rational to an integer exponent.
 */
export function pow(r: Rational, exp: number): Rational {
  if (!Number.isSafeInteger(exp)) {
    throw new RangeError(`Rational pow: exponent must be an integer, got ${exp}`);
  }
  if (exp === 0) return { num: 1n, den: 1n };

  const absExp = Math.abs(exp);
  let resultNum = 1n;
  let resultDen = 1n;
  let baseNum = r.num;
  let baseDen = r.den;
  let e = absExp;

  while (e > 0) {
    if (e % 2 === 1) {
      resultNum *= baseNum;
      resultDen *= baseDen;
    }
    e = Math.floor(e / 2); // not `>>>= 1`, which truncates exponents >= 2^32
    if (e > 0) {
      baseNum *= baseNum;
      baseDen *= baseDen;
    }
  }

  if (exp < 0) {
    if (resultNum === 0n) {
      throw new RangeError("Rational: negative power of zero");
    }
    return normalize(resultDen, resultNum);
  }

  return normalize(resultNum, resultDen);
}
