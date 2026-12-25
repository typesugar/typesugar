// An alias of a generic alias is followed to the alias that it names, by symbol.
import type { Eq, Json } from "@typesugar/std";
import { eqEither, jsonEither, type Either, type Outcome } from "./scope/alias.js";
type Again = Outcome;
type Swap<A, B> = Either<B, A>;
type Res<T> = Either<Error, T>;
type Text<T> = Either<T, string>;
type Later<T> = Either<string, T[]>;
type Or<T, E = string> = Either<E, T>;
type Short = Or<number>;
type Dims = Record<"x" | "y", number>;
type Stock = Record<string, Outcome>;
type Tags = Set<string>;
type Maybe<A> = A | null;
type Gone<A> = A | undefined;
type Nick = Maybe<string>;
/** @impl Eq<Error> */ declare const eqError: Eq<Error>;
/** @impl Eq<Text<T>> */ declare function eqText<T>(E: Eq<T>): Eq<Text<T>>;
/** @impl Eq<Maybe<A>> */ declare function eqMaybe<A>(E: Eq<A>): Eq<Maybe<A>>;
/** @impl Eq<Gone<A>> */ declare function eqGone<A>(E: Eq<A>): Eq<Gone<A>>;
interface Goals {
  a: Eq<Either<string, number>>; // => eqEither(eqString, eqNumber)
  b: Eq<Outcome>; // => eqEither(eqString, eqNumber)
  c: Eq<Again>; // => eqEither(eqString, eqNumber)
  d: Eq<Swap<number, string>>; // => eqEither(eqString, eqNumber)
  e: Eq<Res<Set<string>>>; // => eqEither(eqError, eqSet(eqString))
  f: Eq<Text<number>>; // => eqText(eqNumber)
  g: Eq<Later<string>>; // => Later<string> can't be followed to Either: Eq<Later<string>>
  h: Eq<Or<number>>; // => eqEither(eqString, eqNumber)
  i: Eq<Short>; // => eqEither(eqString, eqNumber)
  j: Eq<Dims>; // => eqRecord(eqNumber)
  k: Eq<Stock>; // => eqRecord(eqEither(eqString, eqNumber))
  l: Eq<Tags>; // => eqSet(eqString)
  m: Eq<Set<Outcome>>; // => eqSet(eqEither(eqString, eqNumber))
  n: Eq<Nick>; // => no instance: Eq<Nick>
}
/** @derive(Eq) */ interface Fields { a: Outcome; b?: Outcome; c: Outcome | null; d?: Res<number> } // => a: eqEither(eqString, eqNumber), b: eqEither(eqString, eqNumber), c: eqEither(eqString, eqNumber), d: eqEither(eqError, eqNumber)
/** @derive(Eq) */ interface Names { a: Maybe<string>; b?: Maybe<string>; c: Nick; d: Gone<string>; e: Maybe<Outcome> } // => a: in place, b: in place, c: in place, d: in place, e: eqEither(eqString, eqNumber)
/** @derive(Json) */ interface Blocked { a: Later<string> } // => Later<string> can't be followed to Either: Json<Later<string>>
interface Base<T> { kept?: Res<T> }
/** @derive(Eq) */ interface Sub extends Base<number> { n: number } // => n: in place, kept: eqEither(eqError, eqNumber)
