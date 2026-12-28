/** Typeclasses over a type constructor, with typesugar's encoding. */

import type { HigherKinded, Kind, OptionF, ArrayF, EitherF, Option, Either } from "./hkt";
import { Some, None, Left, Right } from "./hkt";

// Functor typeclass
export interface Functor<F> extends HigherKinded<F> {
  readonly map: <A, B>(fa: Kind<F, A>, f: (a: A) => B) => Kind<F, B>;
}

// Applicative typeclass
export interface Applicative<F> extends Functor<F> {
  readonly pure: <A>(a: A) => Kind<F, A>;
  readonly ap: <A, B>(fab: Kind<F, (a: A) => B>, fa: Kind<F, A>) => Kind<F, B>;
}

// Monad typeclass
export interface Monad<F> extends Applicative<F> {
  readonly flatMap: <A, B>(fa: Kind<F, A>, f: (a: A) => Kind<F, B>) => Kind<F, B>;
}

// ============================================================================
// Instances
// ============================================================================

export const optionFunctor: Functor<OptionF> = {
  map: <A, B>(fa: Option<A>, f: (a: A) => B): Option<B> =>
    fa._tag === "Some" ? Some(f(fa.value)) : None,
};

export const optionMonad: Monad<OptionF> = {
  ...optionFunctor,
  pure: <A>(a: A): Option<A> => Some(a),
  ap: <A, B>(fab: Option<(a: A) => B>, fa: Option<A>): Option<B> =>
    fab._tag === "Some" && fa._tag === "Some" ? Some(fab.value(fa.value)) : None,
  flatMap: <A, B>(fa: Option<A>, f: (a: A) => Option<B>): Option<B> =>
    fa._tag === "Some" ? f(fa.value) : None,
};

export const arrayFunctor: Functor<ArrayF> = {
  map: <A, B>(fa: A[], f: (a: A) => B): B[] => fa.map(f),
};

export const arrayMonad: Monad<ArrayF> = {
  ...arrayFunctor,
  pure: <A>(a: A): A[] => [a],
  ap: <A, B>(fab: ((a: A) => B)[], fa: A[]): B[] => fab.flatMap((f) => fa.map(f)),
  flatMap: <A, B>(fa: A[], f: (a: A) => B[]): B[] => fa.flatMap(f),
};

export const eitherFunctor = <E>(): Functor<EitherF<E>> => ({
  map: <A, B>(fa: Either<E, A>, f: (a: A) => B): Either<E, B> =>
    fa._tag === "Right" ? Right(f(fa.right)) : fa,
});

export const eitherMonad = <E>(): Monad<EitherF<E>> => ({
  ...eitherFunctor<E>(),
  pure: <A>(a: A): Either<E, A> => Right(a),
  ap: <A, B>(fab: Either<E, (a: A) => B>, fa: Either<E, A>): Either<E, B> =>
    fab._tag === "Right" && fa._tag === "Right"
      ? Right(fab.right(fa.right))
      : fab._tag === "Left"
        ? fab
        : (fa as Either<E, B>),
  flatMap: <A, B>(fa: Either<E, A>, f: (a: A) => Either<E, B>): Either<E, B> =>
    fa._tag === "Right" ? f(fa.right) : fa,
});
