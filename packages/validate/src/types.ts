/**
 * @module @typesugar/validate/types
 */

import type { ValidatedNel } from "@typesugar/fp";

/**
 * One problem with a checked value. It is an issue of Standard Schema as it stands.
 */
export interface ValidationError {
  /** The keys that lead to the value: `["address", "zipCode"]`, or `[]` for the checked value itself. */
  readonly path: readonly PropertyKey[];
  /** What is wrong with it. */
  readonly message: string;
}

/** The value, or every problem found. */
export type Checked<A> = ValidatedNel<ValidationError, A>;
