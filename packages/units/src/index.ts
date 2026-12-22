/**
 * @typesugar/units - Type-Safe Physical Units Library
 *
 * A compile-time unit system inspired by boost::units.
 * Provides type-safe arithmetic operations that verify unit compatibility
 * at compile time.
 *
 * @example
 * ```typescript
 * import { meters, seconds, kilograms, units } from "@typesugar/units";
 *
 * const distance = meters(100);
 * const time = seconds(10);
 * const velocity = distance.div(time); // Type: Unit<Velocity>
 *
 * // Compile error: can't add meters and seconds
 * // const invalid = distance.add(time);
 *
 * // Using the units macro:
 * const speed = units`100 km/h`;  // Parsed at compile time
 * ```
 */

// Re-export everything from types
export * from "./types.js";

// NOTE: The `units` macro definition (which imports `typescript`) lives in the
// isolated `./macros` entry, loaded by the transformer at build time. It is
// intentionally NOT re-exported here so this runtime `.` entry stays
// typescript-free (PEP-050). Application code uses the `units` runtime fallback
// exported below.

// ============================================================================
// Fallback units function for non-macro usage
// ============================================================================

import {
  Unit,
  dimensionless,
  DimExp,
  Dimensions,
  meters,
  kilometers,
  centimeters,
  millimeters,
  feet,
  inches,
  miles,
  kilograms,
  grams,
  milligrams,
  pounds,
  seconds,
  minutes,
  hours,
  days,
  milliseconds,
  metersPerSecond,
  kilometersPerHour,
  milesPerHour,
  metersPerSecondSquared,
  newtons,
  joules,
  kilojoules,
  calories,
  kilocalories,
  watts,
  kilowatts,
  kelvin,
  celsius,
  fahrenheit,
  hertz,
  kilohertz,
  megahertz,
  gigahertz,
  volts,
  millivolts,
  kilovolts,
  ohms,
  kilohms,
  megohms,
  pascals,
  kilopascals,
  atmospheres,
} from "./types.js";
import { UNIT_ALIASES, lookupUnitAlias } from "./unit-aliases.js";

// Map from constructor name to runtime function
const CONSTRUCTORS_BY_NAME: Record<
  string,
  (v: number) => Unit<Dimensions<DimExp, DimExp, DimExp, DimExp, DimExp, DimExp, DimExp>>
> = {
  meters,
  kilometers,
  centimeters,
  millimeters,
  feet,
  inches,
  miles,
  kilograms,
  grams,
  milligrams,
  pounds,
  seconds,
  minutes,
  hours,
  days,
  milliseconds,
  metersPerSecond,
  kilometersPerHour,
  milesPerHour,
  metersPerSecondSquared,
  newtons,
  joules,
  kilojoules,
  calories,
  kilocalories,
  watts,
  kilowatts,
  kelvin,
  celsius,
  fahrenheit,
  hertz,
  kilohertz,
  megahertz,
  gigahertz,
  volts,
  millivolts,
  kilovolts,
  ohms,
  kilohms,
  megohms,
  pascals,
  kilopascals,
  atmospheres,
};

// Build UNIT_CONSTRUCTORS from the shared alias map
const UNIT_CONSTRUCTORS: Record<
  string,
  (v: number) => Unit<Dimensions<DimExp, DimExp, DimExp, DimExp, DimExp, DimExp, DimExp>>
> = {};
for (const [alias, fnName] of Object.entries(UNIT_ALIASES)) {
  UNIT_CONSTRUCTORS[alias] = CONSTRUCTORS_BY_NAME[fnName];
}

/**
 * Tagged template function for units - fallback when macro transform isn't applied.
 *
 * @example
 * ```typescript
 * const distance = units`100 meters`;
 * const speed = units`60 km/h`;
 * ```
 */
export function units(
  strings: TemplateStringsArray
  // The dimension depends on the literal's text, which TypeScript cannot see
  // through a TemplateStringsArray, so it is statically unknown here. Since
  // `Unit<D>` now checks `D` structurally (MU-2), the wide
  // `Unit<Dimensions<DimExp, …>>` would be assignable to NO specific
  // `Unit<Length>` etc.; `any` keeps `const d: Unit<Length> = units\`5 m\``
  // compiling, at the cost of no dimension checking on this fallback's result.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Unit<any> {
  const text = strings[0].trim();
  const match = text.match(/^(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)\s*(.+)?$/i);

  if (!match) {
    throw new Error(`Invalid unit literal: ${text}`);
  }

  const value = parseFloat(match[1]);
  const unitStr = match[2]?.trim() || "";

  if (!unitStr) {
    // Return dimensionless
    return dimensionless(value);
  }

  // Own-key lookup only: `UNIT_CONSTRUCTORS[unitStr]` would also resolve
  // inherited Object.prototype members such as "toString" (MU-21).
  const fnName = lookupUnitAlias(unitStr);
  const constructor = fnName !== undefined ? UNIT_CONSTRUCTORS[unitStr] : undefined;
  if (!constructor) {
    throw new Error(`Unknown unit: ${unitStr}`);
  }

  return constructor(value);
}
