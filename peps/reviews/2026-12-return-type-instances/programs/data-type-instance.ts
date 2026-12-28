// An instance declared for the data type, `@impl Monad<Option>`, names no type function. The two interfaces at the end are what typesugar would add.
import type { Kind } from "kind";
import type { Either, Functor, Monad } from "../types.js";
type Option<A> = A | null;
declare const optionMonad: {
  map: <A, B>(fa: Option<A>, f: (a: A) => B) => Option<B>;
  pure: <A>(a: A) => Option<A>;
  flatMap: <A, B>(fa: Option<A>, f: (a: A) => Option<B>) => Option<B>;
};
declare const eitherMonad: {
  map: <A, B>(fa: Either<string, A>, f: (a: A) => B) => Either<string, B>;
  pure: <A>(a: A) => Either<string, A>;
  flatMap: <A, B>(fa: Either<string, A>, f: (a: A) => Either<string, B>) => Either<string, B>;
};
declare function one<F>(M?: Monad<F>): Kind<F, number>;
declare function twice<F, A>(fa: Kind<F, A>, f: (a: A) => A, F?: Functor<F>): Kind<F, A>;
export const a: Option<number> = one<F1>(optionMonad);
export const b: Either<string, number> = one<F2>(eitherMonad);
export const c: Option<number> = twice<F1, number>(1, (n) => n + 1, optionMonad);
export const d: Option<string> = one<F1>(optionMonad); // want: error
export const e: Either<string, number> = one<F2>(optionMonad); // want: error
interface F1 {
  readonly __kind__: unknown;
  readonly _: Option<this["__kind__"]>;
}
interface F2 {
  readonly __kind__: unknown;
  readonly _: Either<string, this["__kind__"]>;
}
