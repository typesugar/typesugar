/**
 * @typesugar/contracts-refined
 *
 * Refinement types from @typesugar/type-system, used by the
 * @typesugar/contracts prover.
 *
 * There is nothing to set up. A refined type states its facts on its own
 * declaration, and the prover reads them through the type checker at build
 * time (per program, keyed by declaration), so a parameter typed `Positive`
 * gives the prover `x > 0 && Number.isFinite(x)` wherever `Positive` comes
 * from and whatever it is imported as:
 *
 * ```typescript
 * import "@typesugar/contracts/syntax";
 * import type { Positive } from "@typesugar/type-system";
 *
 * function add(a: Positive, b: Positive): number {
 *   requires: { a > 0 && b > 0 } // proven from the types (with proveAtCompileTime)
 *   return a + b;
 * }
 * ```
 *
 * ## Custom refinements
 *
 * Put the facts on the type alias as JSDoc tags:
 *
 * ```typescript
 * import type { Refined, Positive } from "@typesugar/type-system";
 *
 * /**
 *  * @refinement $ > 0 && $ % 2 === 0
 *  * @widens Positive
 *  * @decidable compile-time constant
 *  *\/
 * export type PositiveEven = Refined<number, "PositiveEven">;
 * ```
 *
 * - `@refinement`: the predicate, an expression with the free identifier `$`
 *   for the value and `${N}` for a type parameter;
 * - `@widens`: refined types it is a subtype of (their facts hold too);
 * - `@decidable`: decidability level and preferred strategy.
 *
 * This package also re-exports the widening helpers and length-indexed
 * vectors from @typesugar/type-system, and tracks return refinements of
 * functions (`propagateRefinement`).
 */

export { type TypeFact, type Decidability, type ProofStrategy } from "@typesugar/contracts";
export {
  type Decidability as TSDecidability,
  type ProofStrategy as TSProofStrategy,
  widen,
  widenTo,
  // Length-indexed vectors (Coq-inspired dependent types)
  type Vec,
  type VecBrand,
  type Add,
  type Sub,
  type Min,
  Vec as VecConstructors,
  isVec,
  VEC_PREDICATE_PATTERN,
  extractVecLength,
  generateVecPredicate,
} from "@typesugar/type-system";

// ============================================================================
// Feature: Cross-function refinement propagation
// ============================================================================

/** Any function value. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyFunction = (...args: any[]) => unknown;

/**
 * Return refinement brands, keyed by the FUNCTION VALUE. When a function's
 * @ensures contract guarantees a refinement, callers can use this to know the
 * return value satisfies the brand without re-checking.
 *
 * Keyed by identity, not by name: two modules that each export an `abs` get
 * separate entries, and a renamed import or alias of a function is the same
 * function.
 */
const functionRefinements = new Map<AnyFunction, string>();

/**
 * Register a function's return type refinement.
 *
 * When a function's `@ensures` contract guarantees a refinement
 * (e.g., "result > 0" matching the Positive predicate), register
 * it so callers can propagate the refinement without re-checking.
 *
 * @param fn - The function (the value itself, not its name)
 * @param returnBrand - The refinement brand of the return type
 *
 * @example
 * ```typescript
 * // Register that abs() always returns a Positive
 * propagateRefinement(abs, "Positive");
 *
 * // Now callers know the result is Positive
 * const brand = getRefinementFromCall(abs);
 * // brand === "Positive"
 * ```
 */
export function propagateRefinement(fn: AnyFunction, returnBrand: string): void {
  functionRefinements.set(fn, returnBrand);
}

/**
 * Retrieve the refinement brand registered for a function.
 *
 * If `propagateRefinement` was previously called for this function,
 * returns the brand — enabling the caller to treat the result as
 * Refined<T, Brand> without a redundant runtime check.
 *
 * @param fn - The function to look up
 * @returns The refinement brand, or undefined if none registered
 */
export function getRefinementFromCall(fn: AnyFunction): string | undefined {
  return functionRefinements.get(fn);
}

/**
 * Check whether a function has a registered return refinement.
 */
export function hasRefinementFromCall(fn: AnyFunction): boolean {
  return functionRefinements.has(fn);
}

/**
 * Get all registered function refinement propagations, as [function, brand]
 * pairs.
 */
export function getAllPropagatedRefinements(): readonly [AnyFunction, string][] {
  return Array.from(functionRefinements.entries());
}

/**
 * Clear a specific function's refinement propagation.
 * Useful when a function's contract changes.
 */
export function clearRefinementPropagation(fn: AnyFunction): boolean {
  return functionRefinements.delete(fn);
}
