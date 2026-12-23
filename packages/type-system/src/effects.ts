/**
 * Effect System Annotations Macro
 *
 * Compile-time tracking of side effects. Functions are annotated with their
 * effects, and the macro enforces that pure functions don't call effectful
 * ones — catching side-effect violations at compile time.
 *
 * This is NOT a full algebraic effect system (like Koka or Effect-TS).
 * It's a lightweight annotation system that catches common mistakes:
 * - Pure functions accidentally calling I/O
 * - Sync functions accidentally calling async code
 * - Functions with undeclared side effects
 *
 * Inspired by:
 * - Java's checked exceptions
 * - Koka's effect system
 * - Rust's unsafe blocks
 * - Effect-TS's Effect<A, E, R> type
 *
 * ## How it works
 *
 * 1. Annotate functions with `@pure`, `@effect("io")`, `@effect("async")`, etc.
 * 2. The macro walks the call graph at compile time
 * 3. Reports errors when a @pure function calls an @effect function
 * 4. Tracks effect propagation (if A calls B which has effect "io", A also has "io")
 *
 * @example
 * ```typescript
 * /** @pure *\/
 * function add(a: number, b: number): number {
 *   return a + b;  // OK: no effects
 * }
 *
 * /** @effect("io") *\/
 * function readFile(path: string): string {
 *   return fs.readFileSync(path, "utf-8");
 * }
 *
 * /** @effect("async") *\/
 * async function fetchData(url: string): Promise<string> {
 *   const res = await fetch(url);
 *   return res.text();
 * }
 *
 * /** @pure *\/
 * function process(data: string): number {
 *   readFile("config.json");  // Compile error! Pure function calling @effect("io")
 *   return data.length;
 * }
 *
 * /** @effect("io", "async") *\/
 * async function loadAndProcess(path: string): Promise<number> {
 *   const data = readFile(path);   // OK: we declared "io"
 *   const extra = await fetchData("http://example.com"); // OK: we declared "async"
 *   return add(data.length, extra.length);  // OK: pure functions are always callable
 * }
 * ```
 *
 * The `@pure` / `@effect` macro definitions live in the package's `./macros`
 * entry (loaded by the transformer at build time). This module is runtime-only
 * and does NOT import `typescript`; it exposes runtime annotation helpers
 * keyed by function value (`registerPure`, `registerEffect`,
 * `checkEffectCall`) and the shared `checkEffectAnnotations` the macros call.
 */

// ============================================================================
// Effect Types
// ============================================================================

/** The effects that have a name here. */
export const BUILT_IN_EFFECTS = [
  "io", // File system, network, database
  "async", // Asynchronous operations
  "random", // Non-deterministic (Math.random, crypto)
  "time", // Time-dependent (Date.now, setTimeout)
  "console", // Console output
  "dom", // DOM manipulation
  "state", // Mutable state
  "throw", // May throw exceptions
  "unsafe", // Unsafe operations (type assertions, etc.)
] as const;

/**
 * Known effect kinds.
 */
export type EffectKind = (typeof BUILT_IN_EFFECTS)[number] | string; // Custom effects

/**
 * Effect annotation for a function.
 *
 * This is a plain data interface. Consumers who want Show/Eq instances
 * can use `@derive(Show, Eq)` from `@typesugar/typeclass` on their own types.
 *
 * @example
 * ```typescript
 * import { Eq, Show } from "typesugar";
 * import type { EffectAnnotation } from "@typesugar/type-system";
 *
 * // Create a type alias and derive instances
 * /** @derive(Show, Eq) *\/
 * interface MyEffectAnnotation extends EffectAnnotation {}
 * ```
 */
export interface EffectAnnotation {
  /** The function name */
  readonly name: string;

  /** Whether the function is pure (no effects) */
  readonly pure: boolean;

  /** The effects this function may perform */
  readonly effects: ReadonlySet<EffectKind>;

  /** Source location for error messages */
  readonly location?: string;
}

// ============================================================================
// Effect annotations by function (runtime, opt-in)
// ============================================================================

/** Any function value. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyFunction = (...args: any[]) => unknown;

/**
 * Runtime effect annotations, keyed by the FUNCTION VALUE, filled by explicit
 * `registerPure` / `registerEffect` calls and read by `checkEffectCall`.
 * The `@pure` / `@effect` macros do not use it (they resolve each callee's
 * declaration through the type checker).
 *
 * Keyed by identity, not by name: two modules that each export a `save`
 * function get separate annotations, and a function reached through a renamed
 * import or an alias (`const s = save`) is the same function. A `WeakMap`, so
 * an annotation never keeps its function alive.
 */
const effectAnnotations = new WeakMap<AnyFunction, EffectAnnotation>();

/**
 * Annotate `fn` as pure. Annotating a function again replaces its annotation.
 */
export function registerPure(fn: AnyFunction, location?: string): void {
  effectAnnotations.set(fn, {
    name: fn.name || "<anonymous>",
    pure: true,
    effects: new Set(),
    location,
  });
}

/**
 * Annotate `fn` with the effects it may perform. Annotating a function again
 * replaces its annotation.
 */
export function registerEffect(fn: AnyFunction, effects: EffectKind[], location?: string): void {
  effectAnnotations.set(fn, {
    name: fn.name || "<anonymous>",
    pure: false,
    effects: new Set(effects),
    location,
  });
}

/** The annotation registered for `fn`, if any. */
export function getEffectAnnotation(fn: AnyFunction): EffectAnnotation | undefined {
  return effectAnnotations.get(fn);
}

/**
 * Check whether `caller` may call `callee`, from their registered annotations.
 * Returns an error message if invalid, undefined if OK (or if either function
 * has no annotation: open world).
 *
 * Note: the `@pure` / `@effect` macros do NOT use these annotations; they
 * resolve each callee's declaration through the type checker and call
 * {@link checkEffectAnnotations} directly.
 */
export function checkEffectCall(caller: AnyFunction, callee: AnyFunction): string | undefined {
  const callerAnnotation = effectAnnotations.get(caller);
  const calleeAnnotation = effectAnnotations.get(callee);

  if (!callerAnnotation || !calleeAnnotation) {
    return undefined; // Unknown functions are allowed (open world assumption)
  }
  return checkEffectAnnotations(callerAnnotation, calleeAnnotation);
}

/**
 * Check a call from a function annotated `caller` to one annotated `callee`.
 * Returns an error message if invalid, undefined if OK.
 */
export function checkEffectAnnotations(
  callerAnnotation: EffectAnnotation,
  calleeAnnotation: EffectAnnotation
): string | undefined {
  const caller = callerAnnotation.name;
  const callee = calleeAnnotation.name;

  // Pure functions can't call effectful functions
  if (callerAnnotation.pure && !calleeAnnotation.pure) {
    const effects = Array.from(calleeAnnotation.effects).join(", ");
    return (
      `@pure function '${caller}' cannot call @effect("${effects}") function '${callee}'. ` +
      `Either remove @pure from '${caller}' or add @effect("${effects}") to it.`
    );
  }

  // Effectful functions must declare all effects of their callees
  if (!callerAnnotation.pure && !calleeAnnotation.pure) {
    const missingEffects: EffectKind[] = [];
    for (const effect of calleeAnnotation.effects) {
      if (!callerAnnotation.effects.has(effect)) {
        missingEffects.push(effect);
      }
    }

    if (missingEffects.length > 0) {
      return (
        `Function '${caller}' calls '${callee}' which has effects [${missingEffects.join(", ")}] ` +
        `not declared in '${caller}'. Add @effect("${missingEffects.join('", "')}") to '${caller}'.`
      );
    }
  }

  return undefined;
}

// ============================================================================
// Effect-Typed Function Wrappers
// ============================================================================

/**
 * Type-level effect tracking — encode effects in the return type.
 *
 * This provides an alternative to decorators: encode effects in the type
 * signature itself, similar to Effect-TS.
 */
export type Effectful<Effects extends string, T> = T & {
  readonly __effects__: Effects;
};

/**
 * A pure value — no effects.
 */
export type Pure<T> = Effectful<never, T>;

/**
 * IO effect — file system, network, database.
 */
export type IO<T> = Effectful<"io", T>;

/**
 * Async effect.
 */
export type Async<T> = Effectful<"async", T>;

/**
 * Extract effects from an effectful type.
 */
export type EffectsOf<T> = T extends Effectful<infer E, unknown> ? E : never;

/**
 * Check if a type has a specific effect.
 */
export type HasEffect<T, E extends string> = E extends EffectsOf<T> ? true : false;

/**
 * Combine effects from multiple types.
 */
export type CombineEffects<A, B> = Effectful<EffectsOf<A> | EffectsOf<B>, unknown>;

// ============================================================================
// Runtime Helpers
// ============================================================================

/**
 * Mark a value as pure (identity at runtime).
 */
export function pure<T>(value: T): Pure<T> {
  return value as Pure<T>;
}

/**
 * Mark a value as having IO effects (identity at runtime).
 */
export function io<T>(value: T): IO<T> {
  return value as IO<T>;
}

/**
 * Mark a value as async (identity at runtime).
 */
export function async_<T>(value: T): Async<T> {
  return value as Async<T>;
}

/**
 * `@effect("io", ...)` decorator placeholder. The `@effect` macro (in the
 * `./macros` entry) consumes the decorator at build time; import it from
 * `@typesugar/type-system` so the macro resolves to this package.
 */
export function effect(..._effects: EffectKind[]): (...args: unknown[]) => void {
  return () => {};
}

/**
 * Assert that a function is pure at runtime (no-op, for documentation).
 * This is NOT checked at compile time; use the `@pure` decorator for that.
 */
export function assertPure<T extends (...args: any[]) => any>(fn: T): T {
  return fn;
}
