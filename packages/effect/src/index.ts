/**
 * @typesugar/effect — runtime entry (PEP-050 Case-1 split).
 *
 * Deep Effect-TS integration with typesugar's typeclass system.
 *
 * This `.` entry is **runtime-only** and does NOT import `typescript`. It exposes:
 * - the runtime placeholders that the `@service`, `layer<S>()`, `resolveLayer<R>()`,
 *   `@compiled`/`compileGen()` and `specializeSchema()` macros replace at compile time
 *   (they throw / no-op if the transformer didn't run),
 * - the `@derive` tokens (`EffectSchema`, `EffectEqual`, `EffectHash`),
 * - the instances of std's and fp's typeclasses for Effect's types, and the extension
 *   namespaces, and
 * - the `FlatMap`/`ParCombine` instances for Effect that power @typesugar/std's
 *   generic `seq:/yield:`/`par:` do-notation (PEP-052: resolved from scope —
 *   bring them in with `import "@typesugar/effect/syntax/do"`).
 *
 * The macro *definitions* and their diagnostics (which import `typescript`) live in
 * the `./macros` entry, loaded by the transformer at build time. See PEP-050.
 *
 * @module
 */

import type { Context, Effect, Layer, Scope } from "effect";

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
// `S` is `unknown` when it is left out, which is never this form, and
// `any` when its name is misspelt, which has its error already.
export function layer<S, R extends readonly unknown[] = [], E = never>(
  impl: 0 extends 1 & S
    ? unknown
    : unknown extends S
      ? never
      : ServiceShape<S> | Effect.Effect<ServiceShape<S>, E, ServiceId<R[number]> | Scope.Scope>
): LayerFor<S, R, E> {
  void impl;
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
  type STMF,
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

export * from "./data-instances.js";
export * from "./do-instances.js";

// ============================================================================
// Extension namespaces (import these to enable .method() syntax on Effect types)
// ============================================================================

export { EffectExt, OptionExt, EitherExt } from "./extensions.js";

// remove-in 1.0.0: _EffectTag
/**
 * What `flatMapEffect` and `parCombineEffect` were annotated with.
 *
 * @deprecated Use `EffectF`.
 */
export interface _EffectTag {
  readonly _tag: "Effect";
}
