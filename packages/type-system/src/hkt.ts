/**
 * Higher-Kinded Types (HKT)
 *
 * TypeScript has no type parameter that stands for a type constructor such as
 * `Option` or `Array`. This module encodes one as a type function: an interface
 * whose member `_` says what the constructor gives for an argument.
 *
 * ```typescript
 * interface OptionF extends TypeFunction { readonly _: Option<this["__kind__"]> }
 * ```
 *
 * `Kind<F, A>` is `F` applied to `A`. While `F` is a type parameter it stays
 * open, so generic code is checked for every `F`. Once `F` is known, TypeScript
 * works it out: `Kind<OptionF, number>` is `Option<number>`. Nothing of this
 * exists at run time.
 *
 * ## Usage
 *
 * ```typescript
 * // You write F<A>, for a type parameter F
 * interface Functor<F> extends HigherKinded<F> {
 *   readonly map: <A, B>(fa: F<A>, f: (a: A) => B) => F<B>;
 * }
 *
 * // The transformer reads it as
 * interface Functor<F> extends HigherKinded<F> {
 *   readonly map: <A, B>(fa: Kind<F, A>, f: (a: A) => B) => Kind<F, B>;
 * }
 * ```
 *
 * ## Multi-arity type constructors
 *
 * For type constructors with multiple parameters, fix all but one:
 *
 * ```typescript
 * // Either<E, A> - fix E, vary A
 * interface EitherF<E> extends TypeFunction { _: Either<E, this["__kind__"]> }
 *
 * // Kind<EitherF<string>, number> → Either<string, number>
 * ```
 */

// ============================================================================
// Core HKT Encoding
// ============================================================================

/**
 * Marker type for the HKT hole position in `@hkt` type aliases.
 *
 * Place `_` where `this["__kind__"]` should go. The `@hkt` macro detects
 * it by symbol resolution (falls back to structural match on `never & "__kind__"`),
 * replaces it with `this["__kind__"]`, and emits a full `TypeFunction` interface.
 *
 * @example
 * ```typescript
 * import type { _ } from "@typesugar/type-system";
 *
 * /** @hkt *\/
 * type ArrayF = Array<_>;
 * // Generates: interface ArrayF extends TypeFunction { readonly _: Array<this["__kind__"]> }
 *
 * /** @hkt *\/
 * type MapF<K> = Map<K, _>;
 * // Generates: interface MapF<K> extends TypeFunction { readonly _: Map<K, this["__kind__"]> }
 * ```
 */
export type _ = never & "__kind__";

/**
 * Base interface for type-level functions.
 *
 * All type-level functions (like `OptionF`, `ArrayF`) should extend this
 * interface: `Kind<F, A>` works out only an `F` that has its members.
 */
export interface TypeFunction {
  readonly __kind__: unknown;
  readonly _: unknown;
}

/**
 * What a typeclass for type constructors extends, so that a call can be given an
 * instance of a typeclass that extends it: a `Monad<PromiseF>` for a `Functor<F>`.
 *
 * TypeScript compares the members of the two then, and a `Promise<A>` doesn't say
 * that it was a `Kind<PromiseF, A>`. It reads `F` from `_F`, which never has a
 * value. A typeclass that extends another one has it from there.
 *
 * @example
 * ```typescript
 * interface Functor<F> extends HigherKinded<F> {
 *   readonly map: <A, B>(fa: Kind<F, A>, f: (a: A) => B) => Kind<F, B>;
 * }
 * ```
 */
export interface HigherKinded<F> {
  readonly _F?: F;
}

/**
 * `F` applied to `A`: `Kind<OptionF, number>` is `Option<number>`.
 *
 * It stays open while `F` is a type parameter. The brackets keep a union `F` in
 * one piece. An `F` that is no type function, such as an `Option<number>`, gives
 * `F` with a marker, not `never`: with `never`, a plain editor would show errors
 * that `typesugar check` doesn't have.
 *
 * @example
 * ```typescript
 * function first<F>(fa: Kind<F, number>): Kind<F, number> { return fa; }
 * type N = Kind<OptionF, number>; // Option<number>
 * ```
 */
export type Kind<F, A> = [F] extends [TypeFunction]
  ? (F & { readonly __kind__: A })["_"]
  : F & { readonly __kind__: A };

// ============================================================================
// Built-in Type-Level Functions for Standard TypeScript Types
//
// These are kept as manual interfaces because the library build (tsup)
// does not run the typesugar transformer. The @hkt Tier 3 form
// (e.g. `type ArrayF = Array<_>`) is for user code where the
// transformer runs. In user code, the equivalent would be:
//   /** @hkt */ type ArrayF = Array<_>;
// ============================================================================

/**
 * Type-level function for `Array<A>`.
 *
 * @example
 * ```typescript
 * type Numbers = Kind<ArrayF, number>; // Array<number>
 * ```
 */
export interface ArrayF extends TypeFunction {
  readonly __kind__: unknown;
  readonly _: Array<this["__kind__"]>;
}

/**
 * Type-level function for `Promise<A>`.
 *
 * @example
 * ```typescript
 * type AsyncNumber = Kind<PromiseF, number>; // Promise<number>
 * ```
 */
export interface PromiseF extends TypeFunction {
  readonly __kind__: unknown;
  readonly _: Promise<this["__kind__"]>;
}

/**
 * Type-level function for `Set<A>`.
 *
 * @example
 * ```typescript
 * type NumberSet = Kind<SetF, number>; // Set<number>
 * ```
 */
export interface SetF extends TypeFunction {
  readonly __kind__: unknown;
  readonly _: Set<this["__kind__"]>;
}

/**
 * Type-level function for `ReadonlyArray<A>`.
 *
 * @example
 * ```typescript
 * type RONumbers = Kind<ReadonlyArrayF, number>; // readonly number[]
 * ```
 */
export interface ReadonlyArrayF extends TypeFunction {
  readonly __kind__: unknown;
  readonly _: ReadonlyArray<this["__kind__"]>;
}

/**
 * Type-level function for `Map<K, V>` with K fixed.
 *
 * @example
 * ```typescript
 * type StringToNumber = Kind<MapF<string>, number>; // Map<string, number>
 * ```
 */
export interface MapF<K> extends TypeFunction {
  readonly __kind__: unknown;
  readonly _: Map<K, this["__kind__"]>;
}

// ============================================================================
// Utilities
// ============================================================================

/**
 * Unsafe coercion between types.
 *
 * Use sparingly — this bypasses TypeScript's type checking.
 * Primarily useful in typeclass implementations where the
 * type system cannot track certain invariants.
 */
export function unsafeCoerce<A, B>(a: A): B {
  return a as unknown as B;
}

// ============================================================================
// Legacy Compatibility (deprecated, will be removed)
// ============================================================================

// remove-in 1.0.0: ArrayHKT
/**
 * @deprecated Use `ArrayF` instead. Legacy HKT brand for Array.
 */
export interface ArrayHKT {
  readonly _brand: "ArrayHKT";
}

// remove-in 1.0.0: PromiseHKT
/**
 * @deprecated Use `PromiseF` instead. Legacy HKT brand for Promise.
 */
export interface PromiseHKT {
  readonly _brand: "PromiseHKT";
}
