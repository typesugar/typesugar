/**
 * `@typesugar/fp`'s typeclasses, and std's do-notation, for Effect's type constructors.
 *
 * They are all in this file because of their `@impl` tags. The build bundles
 * declarations by module and drops the imports that only a tag reads, so a tag
 * finds a type such as `ChunkF` only when both end up in one bundle.
 *
 * Each of fp's instances is written on the real types, as TypeScript doesn't compute
 * `Kind<F, A>`. Its `@impl` tag says which typeclass of fp's it is an instance
 * of, and that is what `summon<Monad<EffectOptionF>>()` reads. The tag names fp
 * by module: a file that uses one of its typeclasses imports it anyway.
 *
 * The functions fix `Effect`'s and `Either`'s error type, so they are called by
 * hand: `effectMonad<HttpError>()`.
 *
 * For `seq:` over `Effect` the generated code calls Effect's functions, such as
 * `Effect.flatMap(fa, f)`. For the other types it calls the instance (`receiver=`
 * names it), so it works under any name the file imports `Option` by.
 *
 * @module
 */

import type { FlatMap, ParCombine } from "@typesugar/std";
import { Chunk, Effect, Either, Option, STM, Stream } from "effect";
// Read by the `@impl` tags.
import type { ChunkF, EffectEitherF, EffectF, EffectOptionF, STMF, StreamF } from "./hkt.js";

// ============================================================================
// Effect
// ============================================================================

/** Functor for `Effect<A, E, R>`, with `E` and `R` fixed. */
export function effectFunctor<E = never, R = never>() {
  return {
    map: <A, B>(fa: Effect.Effect<A, E, R>, f: (a: A) => B): Effect.Effect<B, E, R> =>
      Effect.map(fa, f),
  };
}

/** Apply for `Effect<A, E, R>`, with `E` and `R` fixed. */
export function effectApply<E = never, R = never>() {
  return {
    ...effectFunctor<E, R>(),
    /** Runs `fab` first, then `fa`. */
    ap: <A, B>(
      fab: Effect.Effect<(a: A) => B, E, R>,
      fa: Effect.Effect<A, E, R>
    ): Effect.Effect<B, E, R> => Effect.zipWith(fab, fa, (f, a) => f(a)),
  };
}

/** Applicative for `Effect<A, E, R>`, with `E` and `R` fixed. */
export function effectApplicative<E = never, R = never>() {
  return {
    ...effectApply<E, R>(),
    pure: <A>(a: A): Effect.Effect<A, E, R> => Effect.succeed(a),
  };
}

/**
 * Monad for `Effect<A, E, R>`, with `E` and `R` fixed.
 *
 * @example
 * ```typescript
 * effectMonad().flatMap(Effect.succeed(1), (n) => Effect.succeed(n * 2));
 * ```
 */
export function effectMonad<E = never, R = never>() {
  return {
    ...effectApplicative<E, R>(),
    flatMap: <A, B>(
      fa: Effect.Effect<A, E, R>,
      f: (a: A) => Effect.Effect<B, E, R>
    ): Effect.Effect<B, E, R> => Effect.flatMap(fa, f),
  };
}

/** MonadError for `Effect<A, E, R>`, with `E` and `R` fixed. */
export function effectMonadError<E, R = never>() {
  return {
    ...effectMonad<E, R>(),
    raiseError: <A>(e: E): Effect.Effect<A, E, R> => Effect.fail(e),
    handleErrorWith: <A>(
      fa: Effect.Effect<A, E, R>,
      f: (e: E) => Effect.Effect<A, E, R>
    ): Effect.Effect<A, E, R> => Effect.catchAll(fa, f),
  };
}

// ============================================================================
// Chunk
// ============================================================================

/** @impl import("@typesugar/fp").Functor<ChunkF> */
export const chunkFunctor = {
  map: <A, B>(fa: Chunk.Chunk<A>, f: (a: A) => B): Chunk.Chunk<B> => Chunk.map(fa, (a) => f(a)),
};

/** @impl import("@typesugar/fp").Foldable<ChunkF> */
export const chunkFoldable = {
  foldLeft: <A, B>(fa: Chunk.Chunk<A>, b: B, f: (b: B, a: A) => B): B =>
    Chunk.reduce(fa, b, (acc, a) => f(acc, a)),
  foldRight: <A, B>(fa: Chunk.Chunk<A>, b: B, f: (a: A, b: B) => B): B =>
    Chunk.reduceRight(fa, b, (acc, a) => f(a, acc)),
};

/** What `chunkTraverse` needs of the applicative it collects in. TypeScript can't relate its types to `G`. */
interface AnyApplicative {
  readonly map: (fa: any, f: (a: any) => any) => any;
  readonly ap: (fab: any, fa: any) => any;
  readonly pure: (a: any) => any;
}

/** Traverse for `Chunk`: `chunkTraverse().traverse(effectOptionMonad)(chunk, f)`. */
export function chunkTraverse() {
  return {
    ...chunkFunctor,
    ...chunkFoldable,
    traverse:
      (G: AnyApplicative) =>
      <A>(fa: Chunk.Chunk<A>, f: (a: A) => any): any =>
        Chunk.reduce(fa, G.pure(Chunk.empty()), (collected, a) =>
          G.ap(
            G.map(
              collected,
              (chunk: Chunk.Chunk<unknown>) => (b: unknown) => Chunk.append(chunk, b)
            ),
            f(a)
          )
        ),
  };
}

// ============================================================================
// Option
// ============================================================================

/** @impl import("@typesugar/fp").Functor<EffectOptionF> */
export const effectOptionFunctor = {
  map: <A, B>(fa: Option.Option<A>, f: (a: A) => B): Option.Option<B> => Option.map(fa, f),
};

/** @impl import("@typesugar/fp").Monad<EffectOptionF> */
export const effectOptionMonad = {
  ...effectOptionFunctor,
  ap: <A, B>(fab: Option.Option<(a: A) => B>, fa: Option.Option<A>): Option.Option<B> =>
    Option.ap(fab, fa),
  pure: <A>(a: A): Option.Option<A> => Option.some(a),
  flatMap: <A, B>(fa: Option.Option<A>, f: (a: A) => Option.Option<B>): Option.Option<B> =>
    Option.flatMap(fa, f),
};

/** MonadError for `Option`. `None` holds no error, so the error is always `undefined`. */
export const effectOptionMonadError = {
  ...effectOptionMonad,
  raiseError: <A>(_e: undefined): Option.Option<A> => Option.none(),
  handleErrorWith: <A>(
    fa: Option.Option<A>,
    f: (e: undefined) => Option.Option<A>
  ): Option.Option<A> => Option.orElse(fa, () => f(undefined)),
};

// ============================================================================
// Either
// ============================================================================

/** Functor for `Either<A, E>`, with `E` fixed. */
export function effectEitherFunctor<E>() {
  return {
    map: <A, B>(fa: Either.Either<A, E>, f: (a: A) => B): Either.Either<B, E> => Either.map(fa, f),
  };
}

/** Monad for `Either<A, E>`, with `E` fixed. */
export function effectEitherMonad<E>() {
  return {
    ...effectEitherFunctor<E>(),
    ap: <A, B>(fab: Either.Either<(a: A) => B, E>, fa: Either.Either<A, E>): Either.Either<B, E> =>
      Either.ap(fab, fa),
    pure: <A>(a: A): Either.Either<A, E> => Either.right(a),
    flatMap: <A, B>(
      fa: Either.Either<A, E>,
      f: (a: A) => Either.Either<B, E>
    ): Either.Either<B, E> => Either.flatMap(fa, f),
  };
}

/** MonadError for `Either<A, E>`, with `E` fixed. */
export function effectEitherMonadError<E>() {
  return {
    ...effectEitherMonad<E>(),
    raiseError: <A>(e: E): Either.Either<A, E> => Either.left(e),
    handleErrorWith: <A>(
      fa: Either.Either<A, E>,
      f: (e: E) => Either.Either<A, E>
    ): Either.Either<A, E> => Either.orElse(fa, f),
  };
}

// ============================================================================
// std's do-notation
// ============================================================================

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

/** Every instance of fp's typeclasses, by name. */
export const effectInstances = {
  effectFunctor,
  effectApply,
  effectApplicative,
  effectMonad,
  effectMonadError,
  chunkFunctor,
  chunkFoldable,
  chunkTraverse,
  effectOptionFunctor,
  effectOptionMonad,
  effectOptionMonadError,
  effectEitherFunctor,
  effectEitherMonad,
  effectEitherMonadError,
};
