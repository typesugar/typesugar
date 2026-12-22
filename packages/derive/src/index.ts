/**
 * @typesugar/derive - Compile-time Derivation Macros
 *
 * This package re-exports derive functionality from @typesugar/macros.
 * It provides:
 * - @derive decorator for deriving implementations
 * - Built-in derives: Eq, Ord, Clone, Debug, Hash, Default, Json, TypeGuard
 * - Utilities for creating custom derives
 *
 * @example
 * ```typescript
 * import { derive, Eq, Debug, Clone } from "@typesugar/derive";
 *
 * @derive(Eq, Debug, Clone)
 * class User {
 *   constructor(public id: number, public name: string) {}
 * }
 *
 * // Now User has equals(), debug(), clone() methods
 * ```
 *
 * @module
 */

// Re-export everything from @typesugar/macros that relates to derivation

// Runtime stub
export { derive } from "@typesugar/macros";

// Derive markers for use in @derive() decorators. Each is also the
// @typesugar/std typeclass of that name as a type: a derive picks its
// derivation by the typeclass its name resolves to (PEP-060 item 13), so a
// marker that were only a value would derive nothing. The types are aliases
// (type-only: nothing of @typesugar/std is loaded at run time).
import {
  Eq as EqMarker,
  Ord as OrdMarker,
  Clone as CloneMarker,
  Debug as DebugMarker,
  Hash as HashMarker,
  Default as DefaultMarker,
  Json as JsonMarker,
  TypeGuard as TypeGuardMarker,
} from "@typesugar/macros";

/** `@derive(Eq)`, and the `Eq` typeclass (`@typesugar/std`). */
export const Eq: typeof EqMarker = EqMarker;
export type Eq<A> = import("@typesugar/std").Eq<A>;
/** `@derive(Ord)`, and the `Ord` typeclass (`@typesugar/std`). */
export const Ord: typeof OrdMarker = OrdMarker;
export type Ord<A> = import("@typesugar/std").Ord<A>;
/** `@derive(Clone)`, and the `Clone` typeclass (`@typesugar/std`). */
export const Clone: typeof CloneMarker = CloneMarker;
export type Clone<A> = import("@typesugar/std").Clone<A>;
/** `@derive(Debug)`, and the `Debug` typeclass (`@typesugar/std`). */
export const Debug: typeof DebugMarker = DebugMarker;
export type Debug<A> = import("@typesugar/std").Debug<A>;
/** `@derive(Hash)`, and the `Hash` typeclass (`@typesugar/std`). */
export const Hash: typeof HashMarker = HashMarker;
export type Hash<A> = import("@typesugar/std").Hash<A>;
/** `@derive(Default)`, and the `Default` typeclass (`@typesugar/std`). */
export const Default: typeof DefaultMarker = DefaultMarker;
export type Default<A> = import("@typesugar/std").Default<A>;
/** `@derive(Json)`, and the `Json` typeclass (`@typesugar/std`). */
export const Json: typeof JsonMarker = JsonMarker;
export type Json<A> = import("@typesugar/std").Json<A>;
/** `@derive(TypeGuard)`, and the `TypeGuard` typeclass (`@typesugar/std`). */
export const TypeGuard: typeof TypeGuardMarker = TypeGuardMarker;
export type TypeGuard<A> = import("@typesugar/std").TypeGuard<A>;

// For testing and advanced use
export { createDerivedFunctionName } from "@typesugar/macros";

// Custom derive API
export {
  defineCustomDerive,
  defineCustomDeriveAst,
  defineFieldDerive,
  defineTypeFunctionDerive,
} from "@typesugar/macros";

export type { SimpleFieldInfo, SimpleTypeInfo } from "@typesugar/macros";

// Generic programming for structural derivation
export {
  genericDerive,
  showProduct,
  showSum,
  eqProduct,
  eqSum,
  ordProduct,
  hashProduct,
  deriveShowViaGeneric,
  deriveEqViaGeneric,
} from "@typesugar/macros";

export type { Product, Sum, Field, Variant, Generic, Rep, GenericMeta } from "@typesugar/macros";

// Auto-derivation via Mirror/Generic
export {
  registerGenericDerivation,
  stdTypeclass,
  getGenericDerivation,
  hasGenericDerivation,
  tryDeriveViaGeneric,
  clearDerivationCaches,
  makePrimitiveChecker,
} from "@typesugar/macros";

export type { GenericDerivation, DerivationResult, TypeclassKey } from "@typesugar/macros";
