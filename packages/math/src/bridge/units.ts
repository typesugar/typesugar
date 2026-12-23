/**
 * Units Bridge
 *
 * Integration between @typesugar/units and @typesugar/math.
 *
 * Note on Numeric: Unit<D> cannot have a proper Numeric instance because:
 * - add/sub require the same dimension D
 * - mul/div change dimensions (MulDimensions, DivDimensions)
 * - Numeric assumes all ops return the same type
 *
 * Instead, we provide conversion helpers between Unit and Rational
 * for cases where you need exact arithmetic on the numeric value.
 */

import { Unit, type Dimensions, type DimExp } from "@typesugar/units";
import type { Rational } from "../types/rational.js";
import { numericRational, toNumber, fromNumber } from "../types/rational.js";

/**
 * Extract the numeric value of a unit as a Rational.
 *
 * The result converts back to exactly the unit's value. To round to a nearby
 * short fraction instead, use `unitToRationalPrecise`.
 *
 * @example
 * ```typescript
 * const dist = meters(1.5);
 * const r = unitToRational(dist); // 3/2
 * ```
 */
export function unitToRational<
  D extends Dimensions<DimExp, DimExp, DimExp, DimExp, DimExp, DimExp, DimExp>,
>(u: Unit<D>): Rational {
  return numericRational.fromNumber(u.value);
}

/**
 * Create a unit from a rational value.
 *
 * Converts the rational to a floating-point number for the unit's value.
 *
 * @param r - The rational number representing the magnitude
 * @param symbol - Display symbol for the unit (e.g., "m", "kg")
 * @returns A new Unit with the given value and symbol
 *
 * @example
 * ```typescript
 * const half = rational(1n, 2n);
 * const halfMeter = rationalToUnit<Length>(half, "m");
 * ```
 */
export function rationalToUnit<
  D extends Dimensions<DimExp, DimExp, DimExp, DimExp, DimExp, DimExp, DimExp>,
>(r: Rational, symbol: string = ""): Unit<D> {
  // Static import (MU-15): `require` inside the ESM bundle throws
  // "Dynamic require of @typesugar/units is not supported". There is no cycle:
  // @typesugar/units does not depend on @typesugar/math.
  return new Unit<D>(toNumber(r), symbol);
}

/**
 * Convert a unit's value to a rational with a specific denominator bound.
 *
 * Use this instead of unitToRational when you need a small denominator.
 *
 * @param u - The unit to convert
 * @param maxDenominator - Maximum denominator for the rational approximation
 */
export function unitToRationalPrecise<
  D extends Dimensions<DimExp, DimExp, DimExp, DimExp, DimExp, DimExp, DimExp>,
>(u: Unit<D>, maxDenominator: bigint = 1000000n): Rational {
  return fromNumber(u.value, maxDenominator);
}

/**
 * Scale a unit by a rational factor.
 *
 * The factor is converted to a number first, so the result is rounded like any
 * floating-point product.
 *
 * @example
 * ```typescript
 * const meter = meters(1);
 * const third = rational(1n, 3n);
 * const thirdMeter = scaleByRational(meter, third);
 * ```
 */
export function scaleByRational<
  D extends Dimensions<DimExp, DimExp, DimExp, DimExp, DimExp, DimExp, DimExp>,
>(u: Unit<D>, r: Rational): Unit<D> {
  return u.scale(toNumber(r));
}
