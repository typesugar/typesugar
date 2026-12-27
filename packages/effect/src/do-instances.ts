/**
 * std's do-notation for Effect's `Option`, `Either`, `Stream` and `STM`.
 *
 * The generated code calls these instances themselves (`receiver=` names the
 * instance), so it works under any name the file imports `Option` by.
 *
 * @module
 */

import { Either, Option, STM, Stream } from "effect";
// Read by the `@impl` tags.
import type { EffectEitherF, EffectOptionF, STMF, StreamF } from "./hkt.js";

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
