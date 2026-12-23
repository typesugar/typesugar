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
import { getLawsConfig } from "../laws/verify.js";
import type {
  Law,
  LawSet,
  LawsCallOptions,
  LawsDecoratorOptions,
  LawsOptions,
} from "../laws/types.js";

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
 * Test that `instance` obeys the laws `lawGenerator` gives for it: a
 * `describe` block with one test per law, so it belongs in a test file.
 *
 * The transformer adds the instance's name to the title, and the `describe`
 * and `it` the file imports; without it, the title has the generator's name,
 * and both must be globals.
 *
 * @param context - @internal What the transformer adds
 *
 * @example
 * ```typescript
 * laws(sum, semigroupLaws, { eq: eqNumber, arbitrary: arbNumber });
 * // sum laws > satisfies associativity
 * ```
 */
export function laws<T, Aux extends unknown[]>(
  instance: T,
  lawGenerator: (instance: T, ...aux: Aux) => ReadonlyArray<Law<any>>,
  options: LawsCallOptions<Aux>,
  context?: LawsContext
): void;
export function laws(...params: unknown[]): unknown {
  // `laws(lawGenerator, options?)` is the decorator's own call.
  if (params.length < 3 && typeof params[0] === "function" && typeof params[1] !== "function") {
    return (target: unknown) => target;
  }
  const [instance, lawGenerator, options, context = {}] = params as [
    unknown,
    unknown,
    (Partial<LawsOptions<[unknown?]>> | undefined)?,
    LawsContext?,
  ];
  if (typeof lawGenerator !== "function") {
    throw new TypeError("laws(): the second argument must be the function that gives the laws.");
  }
  const arbitrary = options?.arbitrary;
  if (typeof arbitrary?.arbitrary !== "function") {
    throw new TypeError(
      "laws(): the `arbitrary` option must be an object whose `arbitrary()` method makes a value " +
        "to test with."
    );
  }
  const iterations = options?.iterations ?? getLawsConfig().iterations;
  if (!Number.isInteger(iterations) || iterations < 1) {
    throw new RangeError(`laws(): \`iterations\` must be a positive integer, not ${iterations}.`);
  }
  const globals = globalThis as LawsContext;
  // A parameter named `it` or `describe` may be what is tested.
  const isRunner = (f: unknown) => typeof f === "function" && f !== instance && f !== lawGenerator;
  const describe = [context.describe, globals.describe].find(isRunner);
  const it = [context.it, globals.it].find(isRunner);
  if (!describe || !it) {
    throw new Error(
      "laws() found no `describe` and `it` to register its tests with. Turn on your test runner's " +
        "globals (`globals: true` in vitest), or import both in this file and run it through typesugar."
    );
  }
  const lawSet = lawGenerator(instance, options?.eq) as LawSet;
  if (!Array.isArray(lawSet) || lawSet.length === 0) {
    throw new TypeError("laws(): the law generator gave no laws, so nothing is tested.");
  }
  for (const { name, arity } of lawSet) {
    if (!Number.isInteger(arity) || arity < 0) {
      throw new TypeError(
        `laws(): the \`arity\` of law '${name}' must be a whole number of 0 or more, not ${arity}.`
      );
    }
  }
  describe(`${context.name ?? (lawGenerator.name || "instance")} laws`, () => {
    for (const law of lawSet) {
      it(`satisfies ${law.name}`, () => {
        for (let i = 0; i < iterations; i++) {
          const args = Array.from({ length: law.arity }, () => arbitrary.arbitrary());
          if (args.some((v) => typeof (v as PromiseLike<unknown> | null)?.then === "function")) {
            throw new TypeError("laws(): `arbitrary()` must return a value, not a promise of one.");
          }
          // Not just truthy: the promise of an async check is no answer.
          if (law.check(...args) !== true) {
            throw new Error(`Law '${law.name}' failed for: ${showValues(args)}`);
          }
        }
      });
    }
  });
}

/** The values as JSON, or their types where JSON can't show them (a cycle). */
function showValues(values: unknown[]): string {
  try {
    return JSON.stringify(values, (_key, v) => (typeof v === "bigint" ? `${v}n` : v));
  } catch {
    return `[${values.map((v) => typeof v).join(", ")}]`;
  }
}

/** What the transformer adds to a `laws()` call. */
interface LawsContext {
  /** The `describe` and `it` in scope at the call. */
  describe?: (name: string, suite: () => void) => unknown;
  it?: (name: string, test: () => void) => unknown;
  /** The instance, as written. */
  name?: string;
}
