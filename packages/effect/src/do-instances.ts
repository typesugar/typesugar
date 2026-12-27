/**
 * std's do-notation for `Effect` and Effect's `Option`, `Either`, `Stream` and `STM`.
 *
 * For `Effect` the generated code calls Effect's functions, such as
 * `Effect.flatMap(fa, f)`. For the others it calls the instance (`receiver=`
 * names it), so it works under any name the file imports `Option` by.
 *
 * @module
 */

import type { FlatMap, ParCombine } from "@typesugar/std";
import { Effect, Either, Option, STM, Stream } from "effect";
// Read by the `@impl` tags.
import type { EffectEitherF, EffectF, EffectOptionF, STMF, StreamF } from "./hkt.js";

/**
 * `seq:` over `Effect` calls `Effect.flatMap(fa, f)`, which keeps the error
 * and requirement types.
 *
 * @impl import("@typesugar/std").FlatMap<EffectF>
 * @do-methods bind=flatMap map=map orElse=catchAll style=static receiver=Effect
 * @do-instance-module @typesugar/effect/syntax/do
 */
export const flatMapEffect: FlatMap<EffectF> = {
  map: <A, B>(fa: unknown, f: (a: A) => B): unknown => Effect.map(fa as Effect.Effect<A>, f),
  flatMap: <A, B>(fa: unknown, f: (a: A) => unknown): unknown =>
    Effect.flatMap(fa as Effect.Effect<A>, f as (a: A) => Effect.Effect<B>),
};

/**
 * `par:` over `Effect` joins independent effects with `Effect.all`.
 *
 * @impl import("@typesugar/std").ParCombine<EffectF>
 * @do-methods map=map all=all style=static receiver=Effect
 * @do-instance-module @typesugar/effect/syntax/do
 */
export const parCombineEffect: ParCombine<EffectF> = {
  all: (effects: readonly unknown[]): unknown => Effect.all(effects as Effect.Effect<unknown>[]),
  map: (combined: unknown, f: (results: unknown[]) => unknown): unknown =>
    Effect.map(combined as Effect.Effect<unknown[]>, f),
};

/**
 * `seq:` stops at the first `None`.
 *
 * @impl import("@typesugar/std").FlatMap<EffectOptionF>
 * @do-methods bind=flatMap map=map orElse=orElse style=static receiver=flatMapEffectOption
 * @do-instance-module @typesugar/effect/syntax/do
 */
export const flatMapEffectOption = {
  map: <A, B>(fa: Option.Option<A>, f: (a: A) => B): Option.Option<B> => Option.map(fa, f),
  flatMap: <A, B>(fa: Option.Option<A>, f: (a: A) => Option.Option<B>): Option.Option<B> =>
    Option.flatMap(fa, f),
  orElse: <A, B>(fa: Option.Option<A>, f: () => Option.Option<B>): Option.Option<A | B> =>
    Option.orElse(fa, f),
};

/**
 * `seq:` stops at the first `Left`.
 *
 * @impl import("@typesugar/std").FlatMap<EffectEitherF>
 * @do-methods bind=flatMap map=map orElse=orElse style=static receiver=flatMapEffectEither
 * @do-instance-module @typesugar/effect/syntax/do
 */
export const flatMapEffectEither = {
  map: <A, E, B>(fa: Either.Either<A, E>, f: (a: A) => B): Either.Either<B, E> => Either.map(fa, f),
  flatMap: <A, E, B, E2>(
    fa: Either.Either<A, E>,
    f: (a: A) => Either.Either<B, E2>
  ): Either.Either<B, E | E2> => Either.flatMap(fa, f),
  orElse: <A, E, B, E2>(
    fa: Either.Either<A, E>,
    f: (e: E) => Either.Either<B, E2>
  ): Either.Either<A | B, E2> => Either.orElse(fa, f),
};

/**
 * `seq:` runs the rest once for each element, one after the other.
 *
 * @impl import("@typesugar/std").FlatMap<StreamF>
 * @do-methods bind=flatMap map=map orElse=orElse style=static receiver=flatMapEffectStream
 * @do-instance-module @typesugar/effect/syntax/do
 */
export const flatMapEffectStream = {
  map: <A, E, R, B>(fa: Stream.Stream<A, E, R>, f: (a: A) => B): Stream.Stream<B, E, R> =>
    Stream.map(fa, f),
  flatMap: <A, E, R, B, E2, R2>(
    fa: Stream.Stream<A, E, R>,
    f: (a: A) => Stream.Stream<B, E2, R2>
  ): Stream.Stream<B, E | E2, R | R2> => Stream.flatMap(fa, f),
  orElse: <A, E, R, B, E2, R2>(
    fa: Stream.Stream<A, E, R>,
    f: (e: E) => Stream.Stream<B, E2, R2>
  ): Stream.Stream<A | B, E2, R | R2> => Stream.catchAll(fa, f),
};

/**
 * `seq:` makes one transaction of all the steps.
 *
 * @impl import("@typesugar/std").FlatMap<STMF>
 * @do-methods bind=flatMap map=map orElse=orElse style=static receiver=flatMapEffectSTM
 * @do-instance-module @typesugar/effect/syntax/do
 */
export const flatMapEffectSTM = {
  map: <A, E, R, B>(fa: STM.STM<A, E, R>, f: (a: A) => B): STM.STM<B, E, R> => STM.map(fa, f),
  flatMap: <A, E, R, B, E2, R2>(
    fa: STM.STM<A, E, R>,
    f: (a: A) => STM.STM<B, E2, R2>
  ): STM.STM<B, E | E2, R | R2> => STM.flatMap(fa, f),
  orElse: <A, E, R, B, E2, R2>(
    fa: STM.STM<A, E, R>,
    f: (e: E) => STM.STM<B, E2, R2>
  ): STM.STM<A | B, E2, R | R2> => STM.catchAll(fa, f),
};
