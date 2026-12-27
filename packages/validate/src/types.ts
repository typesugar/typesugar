/**
 * @module @typesugar/validate/types
 */

/**
 * One problem with a checked value. It is an issue of Standard Schema as it stands.
 */
export interface ValidationError {
  /** The keys that lead to the value: `["address", "zipCode"]`, or `[]` for the checked value itself. */
  readonly path: readonly PropertyKey[];
  /** What is wrong with it. */
  readonly message: string;
}
