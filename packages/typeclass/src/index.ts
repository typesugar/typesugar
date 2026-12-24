/**
 * @typesugar/typeclass - Scala 3-style Typeclasses
 *
 * The typeclass functions you import, from @typesugar/macros. The macro
 * definitions and the macro-authoring helpers are in @typesugar/macros itself.
 * It provides:
 * - @typeclass for defining typeclass interfaces
 * - @impl for providing instances (`@instance` is a deprecated alias)
 * - @derive for derivation
 * - summon<T>() for compile-time instance resolution
 * - derived<T>() to declare a derived instance for a type you don't own
 * - extend<T>() for extension method syntax
 *
 * @example
 * ```typescript
 * import { summon, extend } from "@typesugar/typeclass";
 * import type { Eq } from "@typesugar/std";
 *
 * /** @typeclass *\/
 * interface Show<A> {
 *   show(a: A): string;
 * }
 *
 * /** @impl Show<number> *\/
 * const numberShow: Show<number> = {
 *   show: (n) => String(n)
 * };
 *
 * /** @derive(Eq) *\/
 * interface Point { x: number; y: number }
 *
 * const eqPoint = summon<Eq<Point>>(); // derived from Point's fields
 * extend(42).show(); // "42"
 * ```
 *
 * @module
 */

// The TypeScript-free entry: an `= implicit()` parameter keeps its import after
// compilation, so what is exported here can end up in an application's bundle.
export {
  typeclass,
  impl,
  instance,
  derive,
  deriving,
  summon,
  derived,
  extend,
  implicit,
} from "@typesugar/macros/runtime";

export type { TypeclassInfo, TypeclassMethod, InstanceInfo, SyntaxEntry } from "@typesugar/macros";
