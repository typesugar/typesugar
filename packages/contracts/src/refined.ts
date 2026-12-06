/**
 * @typesugar/contracts/refined
 *
 * Runtime helpers for refinement types from @typesugar/type-system, re-exported
 * next to the contracts prover that uses them. (Formerly
 * `@typesugar/contracts-refined`, which now re-exports this module.)
 *
 * The prover itself needs nothing from here. A refined type states its facts
 * as JSDoc tags on its own declaration, and the prover reads them through the
 * type checker at build time (per program, keyed by declaration):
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
 * This module is a subpath rather than part of the main entry because
 * everything here except the prover's own types belongs to
 * @typesugar/type-system: `widen`, `widenTo` and the `Vec` helpers keep one
 * home there, and the main entry keeps its own `Decidability` and
 * `ProofStrategy` without a second, aliased pair beside them.
 */

export type { TypeFact, Decidability, ProofStrategy } from "./prover/type-facts.js";
export {
  type Decidability as TSDecidability,
  type ProofStrategy as TSProofStrategy,
  widen,
  widenTo,
  // Length-indexed vectors (Coq-inspired dependent types). `Vec` is both the
  // type and the constructor object (`Vec.empty()`), as in type-system;
  // `VecConstructors` is the same object under its older name.
  Vec,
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
