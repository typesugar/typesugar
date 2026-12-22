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

import * as constructors from "./types.js";
import { lookupUnitAlias } from "./unit-aliases.js";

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
): constructors.Unit<any> {
  const text = strings[0].trim();
  const match = text.match(/^(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)\s*(.+)?$/i);

  if (!match) {
    throw new Error(`Invalid unit literal: ${text}`);
  }

  const value = parseFloat(match[1]);
  const unitStr = match[2]?.trim() || "";

  if (!unitStr) {
    // Return dimensionless
    return constructors.dimensionless(value);
  }

  const name = lookupUnitAlias(unitStr);
  if (!name) {
    throw new Error(`Unknown unit: ${unitStr}`);
  }

  return constructors[name](value);
}
