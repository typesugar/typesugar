// An instance written with the data type itself, and a subtypeclass's instance given where the typeclass is asked for
import type { Kind } from "kind";
import {
  eitherError,
  eitherMonad,
  nullM,
  optM,
  promM,
  type Applicative,
  type Either,
  type EitherF,
  type Monad,
  type NullF,
  type MonadError,
  type Opt,
  type OptF,
} from "../types.js";
declare function one<F>(A?: Applicative<F>): Kind<F, number>;
declare function half<F>(n: number, ME?: MonadError<F, string>): Kind<F, number>;
export const own: Monad<NullF> = {
  map: (fa, f) => (fa === null ? null : f(fa)),
  pure: (a) => a,
  flatMap: (fa, f) => (fa === null ? null : f(fa)),
};
export const a: Opt<number> = one(optM);
export const b: number | null = one(nullM);
export const c: Promise<number> = one(promM);
export const d: Either<string, number> = one(eitherMonad<string>());
export const e: Either<string, number> = half(4, eitherError());
export const f: Opt<number> = one<OptF>(optM);
export const g = one(optM).get().toFixed();
export const h: Opt<string> = one(optM); // want: error
export const i: Monad<OptF> = promM; // want: error
export const j: Opt<number> = one(promM); // want: error
export const k: Either<number, number> = half(4, eitherError()); // want: error
export const l: Either<string, string> = half<EitherF<string>>(4, eitherError()); // want: error
