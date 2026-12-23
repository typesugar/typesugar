/**
 * @typesugar/contracts — runtime API (Case-1, PEP-050).
 *
 * These are the runtime functions that application code calls directly. They do
 * NOT import `typescript`. With the transformer enabled, calls to `requires` /
 * `ensures` / `old` are rewritten at compile time; without it they fall back to
 * the plain runtime behaviour defined here.
 *
 * The macro *definitions* (which import `typescript`) live in the `./macros`
 * entry, loaded by the transformer at build time.
 */

import { PreconditionError, PostconditionError } from "./errors.js";
import type { Decidability, ProofStrategy } from "../prover/type-facts.js";
import type { Law, LawSet, LawsDecoratorOptions, LawsOptions } from "../laws/types.js";

/**
 * Runtime requires function — used without the transformer.
 * With the transformer, calls to this are replaced at compile time.
 */
export function requires(condition: boolean, message?: string): void {
  if (!condition) {
    throw new PreconditionError(message ?? "Precondition failed");
  }
}

/**
 * Runtime ensures function — used without the transformer.
 */
export function ensures(condition: boolean, message?: string): void {
  if (!condition) {
    throw new PostconditionError(message ?? "Postcondition failed");
  }
}

/**
 * Runtime old function — identity at runtime (only meaningful with transformer).
 * Without the transformer, old(x) just returns x (which is wrong for mutation,
 * but at least doesn't crash).
 */
export function old<T>(value: T): T {
  return value;
}

/**
 * Read an `old()` value when the function is entered, for generated code only.
 *
 * What `read` throws is kept, and thrown where the postcondition reads the
 * value: `x === null || old(x.n) > 0` never reads it when `x` is null.
 */
export function captureOld<T>(read: () => T): () => T {
  try {
    const value = read();
    return () => value;
  } catch (error) {
    return () => {
      throw error;
    };
  }
}

/**
 * Runtime stub for the `@decidable(level, strategy?)` attribute.
 *
 * The decidability of a refined type is a fact about its declaration, read
 * by the prover at build time: put `@decidable("compile-time", "constant")`
 * on the type alias, or the JSDoc tag `@decidable compile-time constant`.
 * At runtime this does nothing.
 */
export function decidable(
  _decidability: Decidability,
  _preferredStrategy?: ProofStrategy
): <T>(target: T) => T {
  return (target) => target;
}

/**
 * Runtime stub for @laws decorator.
 * At runtime this is a no-op; all verification happens at compile time.
 */
export function laws<T extends object>(
  lawGenerator: (instance: T) => LawSet,
  options?: LawsDecoratorOptions
): (target: T) => T;
/**
 * Verify the laws `lawGenerator` gives for `instance`.
 *
 * With `mode: "property-test"` the call becomes a `describe` block with one
 * test per law, so it belongs in a test file. Without a mode it is erased.
 * It does nothing at runtime without the transformer.
 *
 * @example
 * ```typescript
 * laws(sum, semigroupLaws, { mode: "property-test", eq: eqNumber, arbitrary: arbNumber });
 * ```
 */
export function laws<T, Aux extends unknown[]>(
  instance: T,
  lawGenerator: (instance: T, ...aux: Aux) => ReadonlyArray<Law<any>>,
  options: LawsOptions<Aux>
): void;
export function laws(): unknown {
  return (target: unknown) => target;
}
