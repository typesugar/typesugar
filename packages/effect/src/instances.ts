/**
 * `@typesugar/fp`'s typeclasses for Effect's type constructors.
 *
 * Each instance is written on the real types, as TypeScript doesn't compute
 * `Kind<F, A>`. Its `@impl` tag says which typeclass of fp's it is an instance
 * of, and that is what `summon<Monad<EffectOptionF>>()` reads. The tag names fp
 * by module: a file that uses one of its typeclasses imports it anyway.
 *
 * The functions fix `Effect`'s and `Either`'s error type, so they are called by
 * hand: `effectMonad<HttpError>()`.
 *
 * @module
 */

import { Chunk, Effect, Either, Option } from "effect";
// Read by the `@impl` tags.
import type { ChunkF, EffectOptionF } from "./hkt.js";

// ============================================================================
// Effect
// ============================================================================

const mapEffect = <A, E, R, B>(fa: Effect.Effect<A, E, R>, f: (a: A) => B) => Effect.map(fa, f);

const flatMapEffect = <A, B, E, R>(
  fa: Effect.Effect<A, E, R>,
  f: (a: A) => Effect.Effect<B, E, R>
) => Effect.flatMap(fa, f);

/** Runs `fab` first, then `fa`. */
const apEffect = <A, B, E, R>(
  fab: Effect.Effect<(a: A) => B, E, R>,
  fa: Effect.Effect<A, E, R>
): Effect.Effect<B, E, R> => Effect.zipWith(fab, fa, (f, a) => f(a));

/** Functor for `Effect<A, E, R>`, with `E` and `R` fixed. */
export function effectFunctor<E = never, R = never>() {
  return {
    map: <A, B>(fa: Effect.Effect<A, E, R>, f: (a: A) => B): Effect.Effect<B, E, R> =>
      mapEffect(fa, f),
  };
}

/** Apply for `Effect<A, E, R>`, with `E` and `R` fixed. */
export function effectApply<E = never, R = never>() {
  return {
    ...effectFunctor<E, R>(),
    ap: <A, B>(
      fab: Effect.Effect<(a: A) => B, E, R>,
      fa: Effect.Effect<A, E, R>
    ): Effect.Effect<B, E, R> => apEffect(fab, fa),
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
    ): Effect.Effect<B, E, R> => flatMapEffect(fa, f),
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
  map: <A, B>(fa: Option.Option<A>, f: (a: A) => B): Option.Option<B> => Option.map(fa, f),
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

/** Every instance of this module, by name. */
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
