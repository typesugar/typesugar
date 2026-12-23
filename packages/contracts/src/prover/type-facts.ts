/**
 * Type facts: the vocabulary the prover uses for what a parameter's refined
 * type guarantees.
 *
 * When a parameter is typed as `Positive`, the prover knows `param > 0`. The
 * facts come from the refined type's own declaration (`@refinement`,
 * `@widens` and `@decidable` JSDoc tags), read through the type checker per
 * program by `./refinement-index.ts` (build-time only, loaded via
 * `@typesugar/contracts/macros`). There is no registration step and no
 * process-wide table keyed by brand.
 *
 * ## Decidability (Coq-inspired)
 *
 * A refined type can say how its predicate is decided, which controls the
 * fallback warning when a proof does not go through:
 *
 * - `compile-time`: can always be proven at compile time (e.g., constants)
 * - `decidable`: can be decided algorithmically, may need an SMT solver
 * - `runtime`: must be checked at runtime (e.g., async validations)
 * - `undecidable`: cannot be decided, always requires runtime
 *
 * NOTE (PEP-050): this module is runtime-pure and must NOT import `typescript`.
 */

import type { TrustedFact } from "@typesugar/core";

/**
 * Decidability level for a predicate.
 * Inspired by Coq's termination/decidability requirements.
 */
export type Decidability = "compile-time" | "decidable" | "runtime" | "undecidable";

/**
 * Preferred proof strategy for a predicate.
 */
export type ProofStrategy = "constant" | "type" | "algebra" | "linear";

/**
 * Why a fact is believed (PEP-069 Wave 2). Removing a check trusts the sources
 * of every fact its proof used; the contracts guide says what each one relies
 * on ("What a removed check trusts").
 *
 * - `refined-parameter`: the refined type of a parameter.
 * - `body`: a branch taken, a check that ran, or a constant, about names
 *   nothing has assigned since.
 * - `object-state`: a property or element, read again with nothing in between
 *   that could change it, or read by a `for…of` over the array.
 * - `refined-element`: the refined type of the elements of a parameter whose type
 *   is a frozen array.
 * - `callee-ensures`: what a function called earlier in the body promises. Its
 *   check ran, or was proven, in the build that made the function.
 */
export type FactSource =
  | "refined-parameter"
  | "refined-element"
  | "body"
  | "object-state"
  | "callee-ensures";

/**
 * What kind of value a variable or property holds. The order rules hold for
 * numbers and bigints, the rules for sums for numbers only (they round), and
 * neither for strings, which compare as text.
 */
export type ValueType = "number" | "bigint" | "other";

/**
 * A fact known about a variable from its type.
 */
export interface TypeFact {
  /** The variable name */
  variable: string;
  /** The predicate in normalized form, about `variable` */
  predicate: string;
  /**
   * The paths in the predicate (`x`, `x.size`) that do not hold numbers. The
   * rest are taken for numbers, so a fact given by hand says so if they are not.
   */
  valueTypes?: Readonly<Record<string, ValueType>>;
  /** The refined type the fact comes from (its alias name; for messages) */
  refinement?: string;
  /** Why it is believed; unset for a fact given by hand (`tryProve(goal, facts)`) */
  source?: FactSource;
  /**
   * What the fact relies on, where that is more than `source` says: a fact
   * from a condition that was itself proven relies on what that proof used.
   */
  trusts?: readonly TrustedFact[];
  /** How that refined type's predicate is decided, if it says */
  decidability?: Decidability;
}

/** What believing `fact` relies on. */
export function trustOf(fact: TypeFact): readonly TrustedFact[] {
  return (
    fact.trusts ?? [
      {
        source: fact.source ?? "given",
        variable: fact.variable,
        type: fact.refinement,
        predicate: fact.predicate,
      },
    ]
  );
}
