/**
 * @typesugar/effect — runtime entry (PEP-050 Case-1 split).
 *
 * Deep Effect-TS integration with typesugar's typeclass system.
 *
 * This `.` entry is **runtime-only** and does NOT import `typescript`. It exposes:
 * - the runtime placeholders that the `@service`, `@layer`, `layer<S>()`, `resolveLayer<R>()`,
 *   `@compiled`/`compileGen()`, `@fused`/`fusePipeline()` and
 *   `specializeSchema()` macros replace at compile time (they throw / no-op if the
 *   transformer didn't run),
 * - the `@derive` tokens (`EffectSchema`, `EffectEqual`, `EffectHash`),
 * - the Effect typeclass instances, extension namespaces, testing utilities and
 *   diagnostics, and
 * - the `FlatMap`/`ParCombine` instances for Effect that power @typesugar/std's
 *   generic `seq:/yield:`/`par:` do-notation (PEP-052: resolved from scope —
 *   bring them in with `import "@typesugar/effect/syntax/do"`).
 *
 * The macro *definitions* (which import `typescript`) live in the `./macros`
 * entry, loaded by the transformer at build time. See PEP-050.
 *
 * @module
 */

import { Effect } from "effect";
import type { Context, Layer, Scope } from "effect";
// std's do-notation typeclasses: the instances below are THEIR instances, by
// declaration (PEP-060 item 13). Without this import the `@impl FlatMap<Effect>`
// tag in the bundled `.d.ts` resolves to this package's own HKT `FlatMap`
// (instances.ts), and std's `seq:`/`par:` would not find these instances.
import type { FlatMap, ParCombine } from "@typesugar/std";

// ============================================================================
// Runtime Placeholders (replaced by the macros at compile time)
// ============================================================================

/**
 * Runtime placeholder for the `@service` decorator.
 * No-op that signals to the macro system; transformed away at compile time.
 */
export function service<T>(_target: T): T {
  return _target;
}

/** What an implementation of `S` looks like: an interface is its own shape, a tag (`typeof Clock`) names one. */
export type ServiceShape<S> = S extends Context.Tag<any, infer Shape> ? Shape : S;

/** What Effect calls the service `S` in a requirement: the interface itself, or a tag's identifier. */
export type ServiceId<S> = S extends Context.Tag<infer Id, any> ? Id : S;

/** The layer that `layer<S, R, E>(impl)` is. It has its own `Scope`, so it requires none. */
export type LayerFor<S, R extends readonly unknown[] = [], E = never> = Layer.Layer<
  ServiceId<S>,
  E,
  Exclude<ServiceId<R[number]>, Scope.Scope>
>;

/**
 * `layer<Service, [Requires], Error>(impl)`: a layer that provides `Service`,
 * built from an object with its members, a function, or an Effect that makes
 * one.
 *
 * - `Service`: an `@service` interface, or `typeof` a `Context.Tag`.
 * - `Requires`: the services the Effect uses. Leave it out when there are none.
 * - `Error`: what the Effect can fail with. Leave it out when it can't fail.
 *
 * Replaced at compile time with `Layer.succeed`, `Layer.effect` or
 * `Layer.scoped`; a `Scope` the Effect needs comes from the layer.
 */
// First, because TypeScript types a call with a wrong argument by the first
// overload. `S` is `unknown` when it is left out, which is never this form, and
// `any` when its name is misspelt, which has its error already.
export function layer<S, R extends readonly unknown[] = [], E = never>(
  impl: 0 extends 1 & S
    ? unknown
    : unknown extends S
      ? never
      : ServiceShape<S> | Effect.Effect<ServiceShape<S>, E, ServiceId<R[number]> | Scope.Scope>
): LayerFor<S, R, E>;
/**
 * Decorator form, `@layer(Service, { requires: [...] })` on a `const`:
 * transformed away at compile time, and an error at run time if it wasn't.
 */
export function layer(service: unknown, options?: { requires?: unknown[] }): <T>(target: T) => T;
export function layer(): never {
  throw new Error(
    "layer() was not transformed at compile time. " +
      "Make sure @typesugar/effect is registered with the transformer."
  );
}

/**
 * Runtime placeholder for `resolveLayer<R>()`. Should be transformed at compile time.
 *
 * Before expansion its type is a layer that provides `R` (for `typeof Clock`,
 * what the tag identifies as) and cannot fail. Only the expanded code
 * (`typesugar check --strict`) shows what else the layers provide and the
 * errors they can fail with.
 */
export function resolveLayer<R>(_options?: {
  debug?: boolean;
}): import("effect").Layer.Layer<ServiceId<R>> {
  void _options;
  throw new Error(
    "resolveLayer<R>() was not transformed at compile time. " +
      "Make sure @typesugar/effect is registered with the transformer."
  );
}

/**
 * Runtime placeholder for `layerMake<R>(...)`. Should be transformed at compile time.
 *
 * Before expansion its type is a layer that provides `R` (for `typeof Clock`,
 * what the tag identifies as) and cannot fail. Only the expanded code
 * (`typesugar check --strict`) shows what else the layers provide and the
 * errors they can fail with.
 */
export function layerMake<R>(...args: unknown[]): import("effect").Layer.Layer<ServiceId<R>> {
  void args;
  throw new Error(
    "layerMake<R>() was not transformed at compile time. " +
      "Make sure @typesugar/effect is registered with the transformer."
  );
}

/**
 * Runtime placeholder for `compileGen()`.
 * Replaced at compile time with the transformed expression.
 */
export function compileGen<A, E, R>(
  _effect: import("effect").Effect.Effect<A, E, R>
): import("effect").Effect.Effect<A, E, R> {
  throw new Error(
    "compileGen() requires the typesugar transformer. Configure it in your build tool."
  );
}

/**
 * Decorator placeholder for `@compiled`.
 * Replaced at compile time with the transformed declaration.
 */
export function compiled<T>(
  target: T,
  _context?: ClassDecoratorContext | ClassMethodDecoratorContext | ClassFieldDecoratorContext
): T {
  console.warn("@compiled decorator requires the typesugar transformer.");
  return target;
}

/**
 * Runtime placeholder for `fusePipeline()`.
 */
export function fusePipeline<A, E, R>(
  _effect: import("effect").Effect.Effect<A, E, R>
): import("effect").Effect.Effect<A, E, R> {
  throw new Error(
    "fusePipeline() requires the typesugar transformer. Configure it in your build tool."
  );
}

/**
 * Decorator placeholder for `@fused`.
 */
export function fused<T>(
  target: T,
  _context?: ClassDecoratorContext | ClassMethodDecoratorContext | ClassFieldDecoratorContext
): T {
  console.warn("@fused decorator requires the typesugar transformer.");
  return target;
}

/**
 * Runtime placeholder for `specializeSchema()`.
 * Throws at runtime — this call should be compiled away by the transformer.
 */
export function specializeSchema<A, I, R>(
  _schema: import("effect").Schema.Schema<A, I, R>
): (input: unknown) => A {
  throw new Error(
    "specializeSchema() is a compile-time macro and requires the typesugar transformer. " +
      "See: https://github.com/dpovey/typesugar#setup"
  );
}

/**
 * Runtime placeholder for `specializeSchemaUnsafe()`.
 * Throws at runtime — this call should be compiled away by the transformer.
 */
export function specializeSchemaUnsafe<A, I, R>(
  _schema: import("effect").Schema.Schema<A, I, R>,
  _input: unknown
): A {
  throw new Error(
    "specializeSchemaUnsafe() is a compile-time macro and requires the typesugar transformer. " +
      "See: https://github.com/dpovey/typesugar#setup"
  );
}

/** Runtime placeholder token for `@derive(EffectSchema)`. */
export const EffectSchema = "EffectSchema";

/** Runtime placeholder token for `@derive(EffectEqual)`. */
export const EffectEqual = "EffectEqual";

/** Runtime placeholder token for `@derive(EffectHash)`. */
export const EffectHash = "EffectHash";

// ============================================================================
// Public types (erased at runtime)
// ============================================================================

export type { ServiceMethodInfo } from "./macros/service.js";
export type { LayerInfo } from "./macros/layer.js";
export type { ResolvedLayer, GraphResolution } from "./macros/layer-graph.js";

// ============================================================================
// HKT types for Effect
// ============================================================================

export {
  type EffectF,
  type ChunkF,
  type EffectOptionF,
  type EffectEitherF,
  type StreamF,
  type PureEffect,
  type FailableEffect,
  type EffectSuccess,
  type EffectError,
  type EffectRequirements,
} from "./hkt.js";

// ============================================================================
// Typeclass instances for Effect
// ============================================================================

export {
  // Effect.Effect instances
  effectFunctor,
  effectApply,
  effectApplicative,
  effectMonad,
  effectMonadError,
  // Chunk instances
  chunkFunctor,
  chunkFoldable,
  chunkTraverse,
  // Effect's Option instances
  effectOptionFunctor,
  effectOptionMonad,
  effectOptionMonadError,
  // Effect's Either instances
  effectEitherFunctor,
  effectEitherMonad,
  effectEitherMonadError,
  // All typeclass instances (auto-specialization candidates)
  effectInstances,
} from "./instances.js";

// ============================================================================
// Extension namespaces (import these to enable .method() syntax on Effect types)
// ============================================================================

export { EffectExt, OptionExt, EitherExt } from "./extensions.js";

// ============================================================================
// Diagnostics
// ============================================================================

export {
  EFFECT001,
  EFFECT002,
  EFFECT003,
  EFFECT010,
  EFFECT011,
  EFFECT020,
  EFFECT021,
  EFFECT030,
  EFFECT040,
  effectDiagnostics,
  getEffectDiagnostic,
  EffectDiagnosticBuilder,
  EffectDiagnosticCategory,
  formatEffectDiagnosticCLI,
  toTsDiagnostic,
  reportEffectDiagnostic,
  type EffectDiagnosticDescriptor,
  type EffectLabeledSpan,
  type EffectCodeSuggestion,
  type EffectRichDiagnostic,
} from "./diagnostics.js";

// ============================================================================
// Testing utilities
// ============================================================================

export {
  mockService,
  testLayer,
  combineLayers,
  succeedMock,
  failMock,
  dieMock,
  assertCalled,
  assertNotCalled,
  assertCalledTimes,
  type MockService,
  type MockMethodConfig,
  type TestLayerOptions,
} from "./testing.js";

// ============================================================================
// Effect FlatMap Instance (for @typesugar/std do-notation)
// ============================================================================

/**
 * Phantom brand for Effect's do-notation instances (the `_BrandTag` convention
 * std's own instances use: `FlatMap<_PromiseTag>`).
 */
export interface _EffectTag {
  readonly _tag: "Effect";
}

/**
 * FlatMap instance for Effect-TS.
 *
 * Delegates to Effect.map and Effect.flatMap from the Effect module.
 * This enables the generic `seq:/yield:` syntax from @typesugar/std.
 *
 * Effect is imported statically from the 'effect' peer dependency (the
 * package's typeclass instances already require it; a lazy CJS `require`
 * threw under ESM).
 *
 * The instance is typed as `any` to work around HKT type complexity.
 * Runtime behavior is correct - Effect.map and Effect.flatMap are called
 * with the appropriate arguments.
 */
/**
 * FlatMap instance for Effect (PEP-052 scope resolution — bring it into
 * scope with `import "@typesugar/effect/syntax/do"`).
 *
 * Static-call emission (`Effect.flatMap(fa, f)`, not `fa.flatMap(f)`)
 * preserves E (error) and R (requirements) type inference.
 *
 * @impl FlatMap<Effect>
 * @do-methods bind=flatMap map=map orElse=catchAll style=static receiver=Effect
 * @do-instance-module @typesugar/effect/syntax/do
 */
export const flatMapEffect: FlatMap<_EffectTag> = {
  map: <A, B>(fa: unknown, f: (a: A) => B): unknown => {
    return Effect.map(fa as Effect.Effect<A>, f);
  },
  flatMap: <A, B>(fa: unknown, f: (a: A) => unknown): unknown => {
    return Effect.flatMap(fa as Effect.Effect<A>, f as (a: A) => Effect.Effect<B>);
  },
};

/**
 * ParCombine instance for Effect (PEP-052 Wave 3). Joins independent effects
 * with `Effect.all` — `par:` blocks emit
 * `Effect.map(Effect.all([a, b]), ([a, b]) => ...)` via the metadata below.
 * (Before this instance existed, `par:` over Effect fell back to the
 * applicative chain and emitted `.map(...).ap(...)` calls Effect doesn't
 * have.)
 *
 * @impl ParCombine<Effect>
 * @do-methods map=map all=all style=static receiver=Effect
 * @do-instance-module @typesugar/effect/syntax/do
 */
export const parCombineEffect: ParCombine<_EffectTag> = {
  all: (effects: readonly unknown[]): unknown => {
    return Effect.all(effects as Effect.Effect<unknown>[]);
  },
  map: (combined: unknown, f: (results: unknown[]) => unknown): unknown => {
    return Effect.map(combined as Effect.Effect<unknown[]>, f);
  },
};
