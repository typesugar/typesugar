import { type Eq, type Ord, eqSet, eqNumber, eqString } from "@typesugar/std";
import type { Option, Either } from "@typesugar/fp";
/** @impl Eq<Option<A>> */ export declare function eqOption<A>(E: Eq<A>): Eq<Option<A>>;
/** @impl Eq<Either<E, A>> */ export declare function eqEither<E, A>(EE: Eq<E>, EA: Eq<A>): Eq<Either<E, A>>;
/** @impl Eq<[A, B]> */ export declare function eqPair2<A, B>(EA: Eq<A>, EB: Eq<B>): Eq<[A, B]>;
interface Box<T> { value: T }
/** @impl Eq<Box<A>> */ export declare function eqBox<A>(E: Eq<A>): Eq<Box<A>>;
/** @impl Eq<Box<Set<A>>> */ export declare function eqBoxSet<A>(E: Eq<A>): Eq<Box<Set<A>>>;
interface Named<K extends string> { k: K }
/** @impl Eq<Named<K>> */ export declare function eqNamed<K extends string>(): Eq<Named<K>>;
/** @impl Eq<Set<string>> */ export const eqTags: Eq<Set<string>> = eqSet(eqString);
interface Same<A, B> { a: A; b: B }
/** @impl Eq<Same<A, A>> */ export declare function eqSame<A>(E: Eq<A>): Eq<Same<A, A>>;
interface Goals {
  a: Eq<Option<string>>; b: Eq<Either<string, Set<number>>>; c: Eq<[string, number]>; d: Eq<Box<number>>; e: Eq<Box<Set<number>>>;
  f: Eq<Named<"x">>; g: Eq<Set<string>>; h: Eq<Same<string, string>>; i: Eq<Same<string, number>>; j: Eq<Set<Option<Box<Date>>>>;
}
