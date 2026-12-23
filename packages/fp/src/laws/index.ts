/**
 * @typesugar/fp Law Definitions
 *
 * This module exports structured law definitions for all typeclasses.
 * Laws are data: `check` says whether a law holds for some values, so a test
 * can run each law over sample or generated values.
 *
 * ```typescript
 * import { semigroupLaws } from "@typesugar/fp";
 *
 * const samples = ["", "a", "bc"];
 * for (const law of semigroupLaws(mySemigroup, myEq)) {
 *   for (const x of samples)
 *     for (const y of samples)
 *       for (const z of samples) expect(law.check(x, y, z)).toBe(true);
 * }
 * ```
 *
 * @module
 */

// ============================================================================
// Core Types
// ============================================================================

export type {
  // Re-exports from @typesugar/contracts
  Law,
  LawSet,
  LawGenerator,
  ProofHint,
  Arbitrary,
  VerificationMode,
  UndecidableAction,
  LawVerificationResult,
  VerificationSummary,
  // @typesugar/fp-specific types
  EqF,
  EqFA,
  VerifyLawsOptions,
  ValueLawGenerator,
  HKTLawGenerator,
} from "./types.js";

// Re-export builder utilities from @typesugar/contracts
export { defineLaw, combineLaws, filterLaws, filterByHint } from "./types.js";

// ============================================================================
// Value-Level Typeclass Laws
// ============================================================================

// Eq and Ord
export { eqLaws, ordLaws } from "./eq.js";

// Semigroup and Monoid
export { semigroupLaws, monoidLaws } from "./semigroup.js";

// Show
export { showLaws, showLawsWithEq } from "./show.js";

// ============================================================================
// HKT Typeclass Laws
// ============================================================================

// Functor
export { functorLaws, functorCompositionLaws } from "./functor.js";

// Applicative
export { applyLaws, applicativeLaws } from "./applicative.js";

// Monad
export { flatMapLaws, monadLaws, monadStackSafetyLaws } from "./monad.js";

// Foldable
export { foldableLaws, foldableOrderLaws } from "./foldable.js";

// Traverse
export { traverseLaws, traverseLawsWithApplicative, sequenceLaws } from "./traverse.js";

// Alternative
export {
  semigroupKLaws,
  monoidKLaws,
  alternativeLaws,
  alternativeLawsNonDistributive,
} from "./alternative.js";
