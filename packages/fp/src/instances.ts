/**
 * Typeclass Instances for @typesugar/fp Data Types
 *
 * This module provides concrete typeclass instances (Functor, Monad, Foldable,
 * Traverse, etc.) for all @typesugar/fp data types, using the zero-cost HKT system.
 *
 * ## Zero-Cost Option
 *
 * Option<A> is now represented as `A | null` at runtime:
 * - Some(42) → 42
 * - None → null
 * - No wrapper objects, no tags, truly zero-cost
 *
 * ## Usage
 *
 * ```typescript
 * import { optionMonad, arrayMonad } from "./instances.js";
 *
 * // Generic function
 * function double<F>(F: Monad<F>, fa: Kind<F, number>): Kind<F, number> {
 *   return F.map(fa, (x) => x * 2);
 * }
 * ```
 */

import { type Acc, emptyAcc, snoc, accToArray } from "./internal/acc.js";
import type { Kind } from "./hkt.js";
import type {
  OptionF,
  ArrayF,
  PromiseF,
  EitherF,
  ListF,
  NonEmptyListF,
  ValidatedF,
  StateF,
  ReaderF,
  WriterF,
  IOF,
} from "./hkt.js";
import type { Alternative, MonoidK, SemigroupK } from "./typeclasses/alternative.js";
import type { Applicative } from "./typeclasses/applicative.js";
import type { Foldable } from "./typeclasses/foldable.js";
import type { Functor } from "./typeclasses/functor.js";
import type { MonadError } from "./typeclasses/monad-error.js";
import type { Monad } from "./typeclasses/monad.js";
import type { Traverse } from "./typeclasses/traverse.js";

import type { Option } from "./data/option.js";
// Note: With null-based Option, isSome(opt) = opt !== null, isNone(opt) = opt === null
// Some(x) = x, None = null
import type { Either } from "./data/either.js";
import { Left, Right, isLeft, isRight } from "./data/either.js";

// ============================================================================
// Option Instances (Zero-Cost: Option<A> = A | null)
// ============================================================================

/**
 * Functor instance for Option
 *
 * With null-based Option, Some(x) is just x and None is null.
 */
/** @impl */
export const optionFunctor: Functor<OptionF> = {
  map: <A, B>(fa: Option<A>, f: (a: A) => B): Option<B> =>
    (fa as any) !== null ? (f(fa as any) as any) : (null as any),
};
/**
 * Monad instance for Option
 */
/** @impl */
export const optionMonad: Monad<OptionF> = {
  map: optionFunctor.map,
  flatMap: <A, B>(fa: Option<A>, f: (a: A) => Option<B>): Option<B> =>
    (fa as any) !== null ? f(fa as any) : (null as any),
  pure: <A>(a: A): Option<A> => a as any,
  ap: <A, B>(fab: Option<(a: A) => B>, fa: Option<A>): Option<B> =>
    (fab as any) !== null && (fa as any) !== null
      ? ((fab as any)(fa as any) as any)
      : (null as any),
};
/**
 * Foldable instance for Option
 */
/** @impl */
export const optionFoldable: Foldable<OptionF> = {
  foldLeft: <A, B>(fa: Option<A>, b: B, f: (b: B, a: A) => B): B =>
    (fa as any) !== null ? f(b, fa as any) : b,
  foldRight: <A, B>(fa: Option<A>, b: B, f: (a: A, b: B) => B): B =>
    (fa as any) !== null ? f(fa as any, b) : b,
};
/**
 * Traverse instance for Option
 */
/** @impl */
export const optionTraverse: Traverse<OptionF> = {
  ...optionFunctor,
  ...optionFoldable,
  traverse:
    <G>(G: Applicative<G>) =>
    <A, B>(fa: Option<A>, f: (a: A) => Kind<G, B>): Kind<G, Option<B>> => {
      if ((fa as any) !== null) {
        return G.map(f(fa as any), (b: B) => b as any);
      }
      return G.pure(null as any);
    },
};
/**
 * SemigroupK instance for Option (first Some wins)
 */
/** @impl */
export const optionSemigroupK: SemigroupK<OptionF> = {
  combineK: <A>(x: Option<A>, y: Option<A>): Option<A> => ((x as any) !== null ? x : y),
};
/**
 * MonoidK instance for Option
 */
/** @impl */
export const optionMonoidK: MonoidK<OptionF> = {
  ...optionSemigroupK,
  emptyK: <A>(): Option<A> => null as any,
};
/**
 * Alternative instance for Option
 */
/** @impl */
export const optionAlternative: Alternative<OptionF> = {
  ...optionMonad,
  ...optionMonoidK,
};
// ============================================================================
// Array Instances
// ============================================================================
//
// Callbacks are wrapped so they get only the arguments the typeclass promises:
// Array's own methods also pass the index, which `parseInt` or `Math.max` would use.

/**
 * Functor instance for Array
 */
/** @impl */
export const arrayFunctor: Functor<ArrayF> = {
  map: <A, B>(fa: A[], f: (a: A) => B): B[] => fa.map((a) => f(a)),
};
/**
 * Monad instance for Array
 */
/** @impl */
export const arrayMonad: Monad<ArrayF> = {
  map: arrayFunctor.map,
  flatMap: <A, B>(fa: A[], f: (a: A) => B[]): B[] => fa.flatMap((a) => f(a)),
  pure: <A>(a: A): A[] => [a],
  ap: <A, B>(fab: ((a: A) => B)[], fa: A[]): B[] => fab.flatMap((f) => fa.map((a) => f(a))),
};
/**
 * Foldable instance for Array
 */
/** @impl */
export const arrayFoldable: Foldable<ArrayF> = {
  foldLeft: <A, B>(fa: A[], b: B, f: (b: B, a: A) => B): B => fa.reduce((acc, a) => f(acc, a), b),
  foldRight: <A, B>(fa: A[], b: B, f: (a: A, b: B) => B): B =>
    fa.reduceRight((acc, a) => f(a, acc), b),
};
/**
 * Traverse instance for Array
 */
/** @impl */
export const arrayTraverse: Traverse<ArrayF> = {
  ...arrayFunctor,
  ...arrayFoldable,
  traverse:
    <G>(G: Applicative<G>) =>
    <A, B>(fa: A[], f: (a: A) => Kind<G, B>): Kind<G, B[]> =>
      G.map(
        fa.reduce(
          (acc: Kind<G, Acc<B>>, a: A) =>
            G.ap(
              G.map(acc, (bs: Acc<B>) => (b: B) => snoc(bs, b)),
              f(a)
            ),
          G.pure(emptyAcc as Acc<B>)
        ),
        accToArray
      ),
};
/**
 * SemigroupK instance for Array
 */
/** @impl */
export const arraySemigroupK: SemigroupK<ArrayF> = {
  combineK: <A>(x: A[], y: A[]): A[] => [...x, ...y],
};
/**
 * MonoidK instance for Array
 */
/** @impl */
export const arrayMonoidK: MonoidK<ArrayF> = {
  ...arraySemigroupK,
  emptyK: <A>(): A[] => [],
};
/**
 * Alternative instance for Array
 */
/** @impl */
export const arrayAlternative: Alternative<ArrayF> = {
  ...arrayMonad,
  ...arrayMonoidK,
};
// ============================================================================
// Promise Instances
// ============================================================================

/**
 * Functor instance for Promise
 */
/** @impl */
export const promiseFunctor: Functor<PromiseF> = {
  map: <A, B>(fa: Promise<A>, f: (a: A) => B): Promise<B> => fa.then(f),
};
/**
 * Monad instance for Promise
 */
/** @impl */
export const promiseMonad: Monad<PromiseF> = {
  map: promiseFunctor.map,
  flatMap: <A, B>(fa: Promise<A>, f: (a: A) => Promise<B>): Promise<B> => fa.then(f),
  pure: <A>(a: A): Promise<A> => Promise.resolve(a),
  ap: <A, B>(fab: Promise<(a: A) => B>, fa: Promise<A>): Promise<B> =>
    fab.then((f) => fa.then((a) => f(a))),
};
// ============================================================================
// Either Instances
// ============================================================================

/**
 * Create a Functor for Either with a fixed error type E.
 */
export function eitherFunctor<E>(): Functor<EitherF<E>> {
  return {
    map: <A, B>(fa: Either<E, A>, f: (a: A) => B): Either<E, B> =>
      isRight(fa) ? Right(f(fa.right)) : (fa as Left<E, B>),
  };
}

/**
 * Create a Monad for Either with a fixed error type E.
 */
export function eitherMonad<E>(): Monad<EitherF<E>> {
  const functor = eitherFunctor<E>();
  return {
    map: functor.map,
    flatMap: <A, B>(fa: Either<E, A>, f: (a: A) => Either<E, B>): Either<E, B> =>
      isRight(fa) ? f(fa.right) : (fa as Left<E, B>),
    pure: <A>(a: A): Either<E, A> => Right(a),
    ap: <A, B>(fab: Either<E, (a: A) => B>, fa: Either<E, A>): Either<E, B> => {
      if (isLeft(fab)) return fab as Left<E, B>;
      if (isLeft(fa)) return fa as Left<E, B>;
      return Right(fab.right(fa.right));
    },
  };
}

/**
 * Create a MonadError for Either with a fixed error type E.
 */
export function eitherMonadError<E>(): MonadError<EitherF<E>, E> {
  const monad = eitherMonad<E>();
  return {
    ...monad,
    raiseError: <A>(e: E): Either<E, A> => Left(e),
    handleErrorWith: <A>(fa: Either<E, A>, f: (e: E) => Either<E, A>): Either<E, A> =>
      isLeft(fa) ? f(fa.left!) : fa,
  };
}

/**
 * Create a Foldable for Either with a fixed error type E.
 */
export function eitherFoldable<E>(): Foldable<EitherF<E>> {
  return {
    foldLeft: <A, B>(fa: Either<E, A>, b: B, f: (b: B, a: A) => B): B =>
      isRight(fa) ? f(b, fa.right) : b,
    foldRight: <A, B>(fa: Either<E, A>, b: B, f: (a: A, b: B) => B): B =>
      isRight(fa) ? f(fa.right, b) : b,
  };
}

/**
 * Create a Traverse for Either with a fixed error type E.
 */
export function eitherTraverse<E>(): Traverse<EitherF<E>> {
  const functor = eitherFunctor<E>();
  const foldable = eitherFoldable<E>();
  return {
    ...functor,
    ...foldable,
    traverse:
      <G>(G: Applicative<G>) =>
      <A, B>(fa: Either<E, A>, f: (a: A) => Kind<G, B>): Kind<G, Either<E, B>> => {
        if (isRight(fa)) {
          return G.map(f(fa.right), (b: B) => Right(b));
        }
        return G.pure(fa as Left<E, B>);
      },
  };
}

/**
 * Create a SemigroupK for Either with a fixed error type E.
 */
export function eitherSemigroupK<E>(): SemigroupK<EitherF<E>> {
  return {
    combineK: <A>(x: Either<E, A>, y: Either<E, A>): Either<E, A> => (isRight(x) ? x : y),
  };
}

// ============================================================================
// @typesugar/std FlatMap Typeclass Bridge
// ============================================================================
// FlatMap instances for @typesugar/fp types, compatible with @typesugar/std's FlatMap typeclass.
// These can be registered with @typesugar/std when needed for seq:/yield: macro support.

import type { List } from "./data/list.js";
import { of as listOf, map as listMap, flatMap as listFlatMap } from "./data/list.js";
import type { NonEmptyList } from "./data/nonempty-list.js";
import { NEL } from "./data/nonempty-list.js";
import { State } from "./data/state.js";
import { Reader } from "./data/reader.js";
import { Writer } from "./data/writer.js";
import type { Semigroup, Monoid } from "./typeclasses/semigroup.js";
import type { IO } from "./io/io.js";
import { IO as IONamespace } from "./io/io.js";
import type { Validated } from "./data/validated.js";
import {
  Valid,
  map as validatedMap,
  ap as validatedAp,
  andThen as validatedFlatMap,
} from "./data/validated.js";

/**
 * FlatMap instance for Option.
 * Option<A> = A | null (zero-cost representation)
 */
/**
 * @impl import("@typesugar/std").FlatMap<OptionF>
 * @do-methods bind=flatMap map=map orElse=orElse style=static receiver=flatMapOption
 * @do-instance-module @typesugar/fp
 */
export const flatMapOption = {
  _tag: "Option" as const,
  map: <A, B>(fa: Option<A>, f: (a: A) => B): Option<B> =>
    (fa as any) !== null ? (f(fa as any) as any) : (null as any),
  flatMap: <A, B>(fa: Option<A>, f: (a: A) => Option<B>): Option<B> =>
    (fa as any) !== null ? f(fa as any) : (null as any),
  /** FlatMap extends Apply: `fab`'s function applied to `fa`'s value, when both are Some. */
  ap: <A, B>(fab: Option<(a: A) => B>, fa: Option<A>): Option<B> =>
    (fab as any) !== null && (fa as any) !== null ? ((fab as any)(fa) as any) : (null as any),
  /** `x << fa || alt` / `?? alt` in `seq:`: `fa` if it is Some, else `f()`. */
  orElse: <A>(fa: Option<A>, f: (none: null) => Option<A>): Option<A> =>
    (fa as any) !== null ? fa : f(null),
};
/**
 * Create FlatMap instance for Either with a fixed error type E.
 */
export function flatMapEither<E>() {
  return {
    _tag: "Either" as const,
    map: <A, B>(fa: Either<E, A>, f: (a: A) => B): Either<E, B> =>
      isRight(fa) ? Right(f(fa.right)) : (fa as Left<E, B>),
    flatMap: <A, B>(fa: Either<E, A>, f: (a: A) => Either<E, B>): Either<E, B> =>
      isRight(fa) ? f(fa.right) : (fa as Left<E, B>),
    /** FlatMap extends Apply: the first Left of `fab`, `fa`, or the function applied. */
    ap: <A, B>(fab: Either<E, (a: A) => B>, fa: Either<E, A>): Either<E, B> => {
      if (isLeft(fab)) return fab as Left<E, B>;
      return isRight(fa) ? Right(fab.right(fa.right)) : (fa as Left<E, B>);
    },
  };
}

/**
 * FlatMap instance for Either, usable by do-notation scope resolution
 * (PEP-052). The factory above fixes `E` at the TYPE level, but the returned
 * dictionary is uniform in `E` at runtime (`map`/`flatMap` only touch the
 * `Right` branch), so this single scanner-visible const serves every error
 * type — the factory remains for callers who want `E` pinned in the types.
 */
/**
 * @impl import("@typesugar/std").FlatMap<EitherF>
 * @do-methods bind=flatMap map=map orElse=orElse style=static receiver=flatMapEitherInstance
 * @do-instance-module @typesugar/fp
 */
export const flatMapEitherInstance = {
  ...flatMapEither<unknown>(),
  /** `x << fa || alt` / `?? alt` in `seq:`: `fa` if it is Right, else `f(left)`. */
  orElse: <E, A, E2>(fa: Either<E, A>, f: (e: E) => Either<E2, A>): Either<E2, A> =>
    isRight(fa) ? (fa as unknown as Either<E2, A>) : f((fa as Left<E, A>).left),
};
/**
 * FlatMap instance for IO.
 */
/**
 * @impl import("@typesugar/std").FlatMap<IOF>
 * @do-methods bind=flatMap map=map style=static receiver=flatMapIO
 * @do-instance-module @typesugar/fp
 */
export const flatMapIO = {
  _tag: "IO" as const,
  map: <A, B>(fa: IO<A>, f: (a: A) => B): IO<B> => IONamespace.map(fa, f),
  flatMap: <A, B>(fa: IO<A>, f: (a: A) => IO<B>): IO<B> => IONamespace.flatMap(fa, f),
  /** FlatMap extends Apply: run `fab`, then `fa`, and apply. */
  ap: <A, B>(fab: IO<(a: A) => B>, fa: IO<A>): IO<B> =>
    IONamespace.flatMap(fab, (f) => IONamespace.map(fa, f)),
};
/**
 * FlatMap instance for List.
 */
/**
 * @impl import("@typesugar/std").FlatMap<ListF>
 * @do-methods bind=flatMap map=map style=static receiver=flatMapList
 * @do-instance-module @typesugar/fp
 */
export const flatMapList = {
  _tag: "List" as const,
  map: <A, B>(fa: List<A>, f: (a: A) => B): List<B> => listMap(fa, f),
  flatMap: <A, B>(fa: List<A>, f: (a: A) => List<B>): List<B> => listFlatMap(fa, f),
  /** FlatMap extends Apply: every function of `fab` applied to every value of `fa`. */
  ap: <A, B>(fab: List<(a: A) => B>, fa: List<A>): List<B> =>
    listFlatMap(fab, (f) => listMap(fa, f)),
};
/**
 * Create FlatMap instance for Validated with a fixed error type E.
 *
 * Note: This uses `andThen` which short-circuits on first error,
 * unlike Validated's applicative operations that accumulate errors.
 * Use the Applicative instance for error accumulation.
 *
 * Deliberately NOT tagged `@impl FlatMap<ValidatedF>`, so do-notation's scope
 * resolution never finds it: a scope-found FlatMap would make `seq:` over
 * Validated silently short-circuit, contradicting the accumulating
 * Applicative (the reason Cats gives Validated no Monad). Pass it explicitly
 * when sequencing is what you want, or convert to Either.
 */
export function flatMapValidated<E>() {
  return {
    _tag: "Validated" as const,
    map: <A, B>(fa: Validated<E, A>, f: (a: A) => B): Validated<E, B> => validatedMap(fa, f),
    flatMap: <A, B>(fa: Validated<E, A>, f: (a: A) => Validated<E, B>): Validated<E, B> =>
      validatedFlatMap(fa, f),
    /** Agrees with `flatMap`, so it stops at the first error too. */
    ap: <A, B>(fab: Validated<E, (a: A) => B>, fa: Validated<E, A>): Validated<E, B> =>
      validatedFlatMap(fab, (f) => validatedMap(fa, f)),
  };
}

// ============================================================================
// Monad and Applicative Instances for the Other Data Types
// ============================================================================

/** Monad instance for List. */
/** @impl */
export const listMonad: Monad<ListF> = {
  map: listMap,
  flatMap: listFlatMap,
  pure: <A>(a: A): List<A> => listOf(a),
  ap: flatMapList.ap,
};

/** Monad instance for NonEmptyList. */
/** @impl */
export const nonEmptyListMonad: Monad<NonEmptyListF> = {
  map: NEL.map,
  flatMap: NEL.flatMap,
  pure: <A>(a: A): NonEmptyList<A> => NEL.singleton(a),
  ap: NEL.ap,
};

/** Monad instance for IO. `ap` runs one program after the other: see `IO.both` for parallel. */
/** @impl */
export const ioMonad: Monad<IOF> = {
  map: flatMapIO.map,
  flatMap: flatMapIO.flatMap,
  pure: <A>(a: A): IO<A> => IONamespace.pure(a),
  ap: flatMapIO.ap,
};

/** Create a Monad for State with a fixed state type S. */
export function stateMonad<S>(): Monad<StateF<S>> {
  return {
    map: (fa, f) => fa.map(f),
    flatMap: (fa, f) => fa.flatMap(f),
    pure: <A>(a: A) => State.pure<S, A>(a),
    ap: (fab, fa) => fab.flatMap((f) => fa.map(f)),
  };
}

/** Create a Monad for Reader with a fixed environment type R. */
export function readerMonad<R>(): Monad<ReaderF<R>> {
  return {
    map: (fa, f) => fa.map(f),
    flatMap: (fa, f) => fa.flatMap(f),
    pure: <A>(a: A) => Reader.pure<R, A>(a),
    ap: (fab, fa) => fab.flatMap((f) => fa.map(f)),
  };
}

/** Create a Monad for Writer; `W` combines the logs. */
export function writerMonad<W>(W: Monoid<W>): Monad<WriterF<W>> {
  return {
    map: (fa, f) => fa.map(f),
    flatMap: (fa, f) => fa.flatMap(f, W),
    pure: <A>(a: A) => Writer.pure(a, W),
    ap: (fab, fa) => fab.flatMap((f) => fa.map(f), W),
  };
}

/**
 * Create an Applicative for Validated; `S` combines the errors, so `ap` reports
 * those of both sides. There is no Monad: its `flatMap` could only report the
 * first (see `flatMapValidated`).
 */
export function validatedApplicative<E>(S: Semigroup<E>): Applicative<ValidatedF<E>> {
  return {
    map: validatedMap,
    pure: <A>(a: A): Validated<E, A> => Valid(a),
    ap: (fab, fa) => validatedAp(fab, fa, S),
  };
}

// ============================================================================
// Array Traversal
// ============================================================================

/**
 * Run an effect-producing function over an array and collect the results.
 *
 * @example
 * ```typescript
 * traverseArray(optionMonad)([1, 2, 3], (n) => Some(n * 2)); // Some([2, 4, 6])
 * ```
 */
export function traverseArray<G>(
  G: Applicative<G>
): <A, B>(xs: A[], f: (a: A) => Kind<G, B>) => Kind<G, B[]> {
  return (xs, f) => arrayTraverse.traverse(G)(xs, f);
}

/**
 * Turn an array of effects into an effect of an array.
 *
 * @example
 * ```typescript
 * sequenceArray(optionMonad)([Some(1), Some(2)]); // Some([1, 2])
 * ```
 */
export function sequenceArray<G>(G: Applicative<G>): <A>(xs: Kind<G, A>[]) => Kind<G, A[]> {
  return (xs) => arrayTraverse.traverse(G)(xs, (x) => x);
}
