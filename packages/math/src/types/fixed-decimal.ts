/**
 * FixedDecimal - Fixed-Point Decimal with Compile-Time Scale
 *
 * A branded bigint representing a decimal with N decimal places.
 * All arithmetic operations automatically round to maintain the fixed scale.
 *
 * @example
 * ```typescript
 * import { fixed, fixedNumeric } from "@typesugar/math";
 *
 * // Create fixed decimals with 2 decimal places
 * const price = fixed(12.34, 2);    // 1234n internally
 * const taxRate = fixed(0.08, 2);   // 8n internally
 *
 * // Arithmetic auto-rounds to 2 decimals
 * const tax = fixedNumeric(2).mul(price, taxRate);  // 0.99 (rounded from 0.9872)
 * const total = fixedNumeric(2).add(price, tax);    // 13.33
 * ```
 *
 * @packageDocumentation
 */

import type { Numeric, Integral, Ord, Eq } from "@typesugar/std";
import { integralBigInt, makeOrd } from "@typesugar/std";
import { roundBigInt, roundDiv, type RoundingMode, DEFAULT_ROUNDING_MODE } from "./rounding.js";
import { decimalOfNumber, formattable, parseDecimalString } from "./decimal-string.js";

/**
 * A fixed-point decimal with N decimal places.
 *
 * Internally stored as a bigint scaled by 10^N.
 * The __scale brand tracks the number of places in the type only: nothing records
 * it at run time. So every parameter that must have the same scale is
 * `NoInfer<N>`; otherwise TypeScript infers `2 | 4` and accepts a mix.
 *
 * @typeParam N - Number of decimal places (compile-time constant)
 *
 * @example
 * ```typescript
 * type Price = FixedDecimal<2>;  // 2 decimal places for money
 * type Rate = FixedDecimal<4>;   // 4 decimal places for interest rates
 * ```
 */
export type FixedDecimal<N extends number> = bigint & { readonly __scale: N };

/**
 * Internal scale factor cache to avoid repeated computation.
 */
const scaleFactors: Map<number, bigint> = new Map();

function getScaleFactor(scale: number): bigint {
  let factor = scaleFactors.get(scale);
  if (factor === undefined) {
    factor = 10n ** BigInt(scale);
    scaleFactors.set(scale, factor);
  }
  return factor;
}

/**
 * Create a FixedDecimal from a number, string, or bigint. A number is read as
 * the decimal it prints as, then rounded once.
 *
 * @param value - Input value to convert
 * @param scale - Number of decimal places
 * @param mode - Rounding mode for conversion (default: HALF_EVEN)
 * @returns FixedDecimal with the specified scale
 *
 * @example
 * ```typescript
 * fixed(12.34, 2);     // 1234n as FixedDecimal<2>
 * fixed("12.345", 2);  // 1234n as FixedDecimal<2> (a tie, rounded to even)
 * fixed(1234n, 2);     // 1234n as FixedDecimal<2> (assumes already scaled)
 * ```
 */
export function fixed<N extends number>(
  value: number | string | bigint,
  scale: N,
  mode: RoundingMode = DEFAULT_ROUNDING_MODE
): FixedDecimal<N> {
  getScaleFactor(scale); // throws for a negative or fractional scale
  if (typeof value === "bigint") {
    // Assume already at correct scale
    return value as FixedDecimal<N>;
  }

  const { unscaled, scale: inputScale } =
    typeof value === "number"
      ? decimalOfNumber(value, "FixedDecimal")
      : parseDecimalString(value, "FixedDecimal");
  return roundBigInt(unscaled, scale, inputScale, mode) as FixedDecimal<N>;
}

/**
 * Create a FixedDecimal representing zero.
 */
export function fixedZero<N extends number>(scale: N): FixedDecimal<N> {
  return 0n as FixedDecimal<N>;
}

/**
 * Create a FixedDecimal representing one.
 */
export function fixedOne<N extends number>(scale: N): FixedDecimal<N> {
  return getScaleFactor(scale) as FixedDecimal<N>;
}

/**
 * Convert a FixedDecimal to a JavaScript number.
 */
export function fixedToNumber<N extends number>(fd: FixedDecimal<N>, scale: NoInfer<N>): number {
  return Number(fd) / Number(getScaleFactor(scale));
}

/**
 * Convert a FixedDecimal to a string representation.
 */
export function fixedToString<N extends number>(fd: FixedDecimal<N>, scale: NoInfer<N>): string {
  const scaleFactor = getScaleFactor(scale);

  if (scale === 0) {
    return fd.toString();
  }

  const negative = fd < 0n;
  const abs = negative ? -fd : fd;
  const absStr = abs.toString().padStart(scale + 1, "0");

  const intPart = absStr.slice(0, absStr.length - scale) || "0";
  const fracPart = absStr.slice(absStr.length - scale);

  return (negative ? "-" : "") + intPart + "." + fracPart;
}

/**
 * Format a FixedDecimal with locale-specific formatting.
 */
export function fixedFormat<N extends number>(
  fd: FixedDecimal<N>,
  scale: NoInfer<N>,
  locale?: string,
  options?: Intl.NumberFormatOptions
): string {
  const opts: Intl.NumberFormatOptions = {
    minimumFractionDigits: scale,
    maximumFractionDigits: scale,
    ...options,
  };
  return new Intl.NumberFormat(locale, opts).format(formattable(fixedToString(fd, scale)));
}

/**
 * Change the number of decimal places of a FixedDecimal, rounding if it shrinks.
 */
export function fixedRound<N extends number, M extends number>(
  fd: FixedDecimal<N>,
  fromScale: NoInfer<N>,
  toScale: M,
  mode: RoundingMode = DEFAULT_ROUNDING_MODE
): FixedDecimal<M> {
  const result = roundBigInt(fd as bigint, toScale, fromScale, mode);
  return result as FixedDecimal<M>;
}

/**
 * Compare two FixedDecimals of the same scale.
 */
export function fixedCompare<N extends number>(
  a: FixedDecimal<N>,
  b: FixedDecimal<NoInfer<N>>
): -1 | 0 | 1 {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Check if two FixedDecimals are equal.
 */
export function fixedEquals<N extends number>(
  a: FixedDecimal<N>,
  b: FixedDecimal<NoInfer<N>>
): boolean {
  return a === b;
}

/**
 * Get the absolute value of a FixedDecimal.
 */
export function fixedAbs<N extends number>(fd: FixedDecimal<N>): FixedDecimal<N> {
  return (fd < 0n ? -fd : fd) as FixedDecimal<N>;
}

/**
 * Negate a FixedDecimal.
 */
export function fixedNegate<N extends number>(fd: FixedDecimal<N>): FixedDecimal<N> {
  return -fd as FixedDecimal<N>;
}

/**
 * Get the sign of a FixedDecimal (-1, 0, or 1).
 */
export function fixedSignum<N extends number>(fd: FixedDecimal<N>): -1 | 0 | 1 {
  return fd < 0n ? -1 : fd > 0n ? 1 : 0;
}

/**
 * Check if a FixedDecimal is zero.
 */
export function fixedIsZero<N extends number>(fd: FixedDecimal<N>): boolean {
  return fd === 0n;
}

/**
 * Check if a FixedDecimal is positive.
 */
export function fixedIsPositive<N extends number>(fd: FixedDecimal<N>): boolean {
  return fd > 0n;
}

/**
 * Check if a FixedDecimal is negative.
 */
export function fixedIsNegative<N extends number>(fd: FixedDecimal<N>): boolean {
  return fd < 0n;
}

/**
 * Add two FixedDecimals of the same scale.
 */
export function fixedAdd<N extends number>(
  a: FixedDecimal<N>,
  b: FixedDecimal<NoInfer<N>>
): FixedDecimal<N> {
  return ((a as bigint) + (b as bigint)) as FixedDecimal<N>;
}

/**
 * Subtract two FixedDecimals of the same scale.
 */
export function fixedSub<N extends number>(
  a: FixedDecimal<N>,
  b: FixedDecimal<NoInfer<N>>
): FixedDecimal<N> {
  return ((a as bigint) - (b as bigint)) as FixedDecimal<N>;
}

/**
 * Multiply two FixedDecimals, auto-rounding to maintain scale.
 */
export function fixedMul<N extends number>(
  a: FixedDecimal<N>,
  b: FixedDecimal<NoInfer<N>>,
  scale: NoInfer<N>,
  mode: RoundingMode = DEFAULT_ROUNDING_MODE
): FixedDecimal<N> {
  // a * b gives scale 2N, need to round back to N
  const product = (a as bigint) * (b as bigint);
  return roundBigInt(product, scale, scale * 2, mode) as FixedDecimal<N>;
}

/**
 * Divide two FixedDecimals, auto-rounding to maintain scale.
 */
export function fixedDiv<N extends number>(
  a: FixedDecimal<N>,
  b: FixedDecimal<NoInfer<N>>,
  scale: NoInfer<N>,
  mode: RoundingMode = DEFAULT_ROUNDING_MODE
): FixedDecimal<N> {
  if (b === 0n) {
    throw new RangeError("FixedDecimal division by zero");
  }

  // Exact: round (a · 10^scale) / b once, with the shared primitive (MU-4).
  const scaleFactor = getScaleFactor(scale);
  return roundDiv((a as bigint) * scaleFactor, b as bigint, mode) as FixedDecimal<N>;
}

/**
 * Whole number of times `b` goes into `a`, truncated toward zero:
 * 10.00 and 3.00 give 3.00. `fixedMod` is the matching remainder.
 */
export function fixedQuot<N extends number>(
  a: FixedDecimal<N>,
  b: FixedDecimal<NoInfer<N>>,
  scale: NoInfer<N>
): FixedDecimal<N> {
  if (b === 0n) {
    throw new RangeError("FixedDecimal division by zero");
  }
  return (((a as bigint) / (b as bigint)) * getScaleFactor(scale)) as FixedDecimal<N>;
}

/**
 * Remainder of `fixedQuot`, with the sign of `a` (like `%`).
 */
export function fixedMod<N extends number>(
  a: FixedDecimal<N>,
  b: FixedDecimal<NoInfer<N>>
): FixedDecimal<N> {
  if (b === 0n) {
    throw new RangeError("FixedDecimal division by zero");
  }
  return ((a as bigint) % (b as bigint)) as FixedDecimal<N>;
}

/**
 * Scale a FixedDecimal by a number (useful for percentages, quantities). The
 * multiplier is read as the decimal it prints as, whatever its number of
 * places, and the product is rounded once.
 */
export function fixedScale<N extends number>(
  fd: FixedDecimal<N>,
  multiplier: number,
  scale: NoInfer<N>,
  mode: RoundingMode = DEFAULT_ROUNDING_MODE
): FixedDecimal<N> {
  const factor = decimalOfNumber(multiplier, "fixedScale");
  return roundBigInt((fd as bigint) * factor.unscaled, 0, factor.scale, mode) as FixedDecimal<N>;
}

/**
 * Compute the minimum of two FixedDecimals.
 */
export function fixedMin<N extends number>(
  a: FixedDecimal<N>,
  b: FixedDecimal<NoInfer<N>>
): FixedDecimal<N> {
  return a < b ? a : b;
}

/**
 * Compute the maximum of two FixedDecimals.
 */
export function fixedMax<N extends number>(
  a: FixedDecimal<N>,
  b: FixedDecimal<NoInfer<N>>
): FixedDecimal<N> {
  return a > b ? a : b;
}

/**
 * Clamp a FixedDecimal to a range.
 */
export function fixedClamp<N extends number>(
  fd: FixedDecimal<N>,
  lo: FixedDecimal<NoInfer<N>>,
  hi: FixedDecimal<NoInfer<N>>
): FixedDecimal<N> {
  return fd < lo ? lo : fd > hi ? hi : fd;
}

/** `a^n`, rounded once. */
function fixedPow(a: bigint, n: bigint, factor: bigint, mode: RoundingMode): bigint {
  // a^n in units of 1/factor: (a/factor)^n · factor
  if (n >= 0n) return roundDiv(a ** n * factor, factor ** n, mode);
  if (a === 0n) throw new RangeError("FixedDecimal pow: negative power of zero");
  return roundDiv(factor ** -n * factor, a ** -n, mode);
}

/**
 * Create a Numeric typeclass instance for FixedDecimal<N>.
 *
 * Operations automatically round to maintain the fixed scale.
 *
 * @param scale - Number of decimal places
 * @param mode - Rounding mode for multiply/divide (default: HALF_EVEN)
 */
export function fixedNumeric<N extends number>(
  scale: N,
  mode: RoundingMode = DEFAULT_ROUNDING_MODE
): Numeric<FixedDecimal<N>> {
  return {
    add: (a, b) => fixedAdd(a, b),
    sub: (a, b) => fixedSub(a, b),
    mul: (a, b) => fixedMul(a, b, scale, mode),
    div: (a, b) => fixedDiv(a, b, scale, mode),
    pow: (a, b) => {
      const factor = getScaleFactor(scale);
      if ((b as bigint) % factor !== 0n) {
        throw new RangeError(
          `FixedDecimal pow: exponent must be an integer, got ${fixedToString(b, scale)}`
        );
      }
      return fixedPow(a, (b as bigint) / factor, factor, mode) as FixedDecimal<N>;
    },
    negate: fixedNegate,
    abs: fixedAbs,
    signum: (a) => fixed(fixedSignum(a), scale),
    fromNumber: (n) => fixed(n, scale, mode),
    toNumber: (a) => fixedToNumber(a, scale),
    zero: () => fixedZero(scale),
    one: () => fixedOne(scale),
  };
}

/**
 * Create an Integral typeclass instance for FixedDecimal<N>: `div` and `mod`
 * round the quotient toward -∞, `quot` and `rem` toward zero, and in both pairs
 * `quotient * b + remainder` is `a`. For true division use `fixedDiv`.
 */
export function fixedIntegral<N extends number>(scale: N): Integral<FixedDecimal<N>> {
  const factor = getScaleFactor(scale);
  const div = (a: FixedDecimal<N>, b: FixedDecimal<N>): FixedDecimal<N> => {
    if (b === 0n) {
      throw new RangeError("FixedDecimal division by zero");
    }
    return (integralBigInt.div(a, b) * factor) as FixedDecimal<N>;
  };
  const mod = (a: FixedDecimal<N>, b: FixedDecimal<N>): FixedDecimal<N> => {
    if (b === 0n) {
      throw new RangeError("FixedDecimal division by zero");
    }
    return integralBigInt.mod(a, b) as FixedDecimal<N>;
  };
  return {
    div,
    mod,
    quot: (a, b) => fixedQuot(a, b, scale),
    rem: (a, b) => fixedMod(a, b),
    divMod: (a, b) => [div(a, b), mod(a, b)],
    toInteger: (a) => (a as bigint) / factor,
  };
}

/**
 * Create an Eq typeclass instance for FixedDecimal<N>.
 * @impl
 */
export function fixedEq<N extends number>(): Eq<FixedDecimal<N>> {
  return {
    equals: fixedEquals,
    notEquals: (a, b) => !fixedEquals(a, b),
  };
}

/**
 * Create an Ord typeclass instance for FixedDecimal<N>.
 * @impl
 */
export function fixedOrd<N extends number>(): Ord<FixedDecimal<N>> {
  return makeOrd(fixedCompare);
}

// Instances for common scales.

/** @impl */
export const fixedNumeric2: Numeric<FixedDecimal<2>> = fixedNumeric(2);
/** @impl */
export const fixedNumeric4: Numeric<FixedDecimal<4>> = fixedNumeric(4);
/** @impl */
export const fixedNumeric6: Numeric<FixedDecimal<6>> = fixedNumeric(6);
/** @impl */
export const fixedNumeric8: Numeric<FixedDecimal<8>> = fixedNumeric(8);

/** @impl */
export const fixedIntegral2: Integral<FixedDecimal<2>> = fixedIntegral(2);
/** @impl */
export const fixedIntegral4: Integral<FixedDecimal<4>> = fixedIntegral(4);
