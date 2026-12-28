// What the programs share: data types, their type functions, typeclasses and instances
import type { HigherKinded, Kind, TypeFunction } from "kind";
export interface Opt<A> {
  map<B>(f: (a: A) => B): Opt<B>;
  get(): A;
}
export interface OptF extends TypeFunction {
  readonly _: Opt<this["__kind__"]>;
}
export interface PromF extends TypeFunction {
  readonly _: Promise<this["__kind__"]>;
}
export interface NullF extends TypeFunction {
  readonly _: this["__kind__"] | null;
}
export interface IdF extends TypeFunction {
  readonly _: this["__kind__"];
}
export interface Either<E, A> {
  readonly e: E;
  readonly a: A;
}
export interface EitherF<E> extends TypeFunction {
  readonly _: Either<E, this["__kind__"]>;
}
export interface Functor<F> extends HigherKinded<F> {
  readonly map: <A, B>(fa: Kind<F, A>, f: (a: A) => B) => Kind<F, B>;
}
export interface Applicative<F> extends Functor<F> {
  readonly pure: <A>(a: A) => Kind<F, A>;
}
export interface Monad<F> extends Applicative<F> {
  readonly flatMap: <A, B>(fa: Kind<F, A>, f: (a: A) => Kind<F, B>) => Kind<F, B>;
}
export interface MonadError<F, E> extends Monad<F> {
  readonly raiseError: <A>(e: E) => Kind<F, A>;
}
export declare const optM: Monad<OptF>, promM: Monad<PromF>, nullM: Monad<NullF>, idM: Monad<IdF>;
export declare function eitherMonad<E>(): Monad<EitherF<E>>;
export declare function eitherError<E>(): MonadError<EitherF<E>, E>;
export declare const some: Opt<number>;
