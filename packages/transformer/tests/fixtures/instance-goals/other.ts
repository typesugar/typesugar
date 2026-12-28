// Types that aren't std's: fp's, tuples, a project's own, derived ones, and types declared in a function.
import { eqSet, eqString, type Eq } from "@typesugar/std";
import type { Option, Either } from "@typesugar/fp";
/** @impl Eq<Option<A>> */ export declare function eqOption<A>(E: Eq<A>): Eq<Option<A>>;
/** @impl Eq<Either<E, A>> */ export declare function eqEither<E, A>(EE: Eq<E>, EA: Eq<A>): Eq<Either<E, A>>;
/** @impl Eq<[A, B]> */ export declare function eqTuple<A, B>(EA: Eq<A>, EB: Eq<B>): Eq<[A, B]>;
interface Case<T> { value: T }
/** @impl Eq<Case<A>> */ export declare function eqCase<A>(E: Eq<A>): Eq<Case<A>>;
/** @impl Eq<Case<Set<A>>> */ export declare function eqCaseSet<A>(E: Eq<A>): Eq<Case<Set<A>>>;
interface Named<K extends string> { k: K }
/** @impl Eq<Named<K>> */ export declare function eqNamed<K extends string>(): Eq<Named<K>>;
/** @impl Eq<Set<string>> */ export const eqTags: Eq<Set<string>> = eqSet(eqString);
interface Same<A, B> { a: A; b: B }
/** @impl Eq<Same<A, A>> */ export declare function eqSame<A>(E: Eq<A>): Eq<Same<A, A>>;
interface Sub<A, B extends A> { a: A; b: B }
/** @impl Eq<Sub<A, B>> */ export declare function eqSub<A, B extends A>(E: Eq<A>): Eq<Sub<A, B>>;
interface Duo<A, B> { a: A; b: B }
/** @impl Eq<Duo<A, A>> */ export declare function eqDuoOfOne<A>(E: Eq<A>): Eq<Duo<A, A>>;
/** @impl Eq<Duo<A, B>> */ export declare function eqDuo<A, B>(EA: Eq<A>, EB: Eq<B>): Eq<Duo<A, B>>;
/** @derive(Eq) */ interface Money { cents: number }
/** @derive(Eq) */ interface Tree { children: Set<Tree> }
interface Goals {
  a: Eq<Option<string>>; // => eqOption(eqString)
  b: Eq<Either<string, Set<number>>>; // => eqEither(eqString, eqSet(eqNumber))
  c: Eq<[string, number]>; // => eqTuple(eqString, eqNumber)
  d: Eq<[key: string, count: number]>; // => eqTuple(eqString, eqNumber)
  e: Eq<Case<number>>; // => eqCase(eqNumber)
  f: Eq<Case<Set<number>>>; // => eqCaseSet(eqNumber)
  g: Eq<Named<"x">>; // => eqNamed()
  h: Eq<Set<string>>; // => eqTags
  i: Eq<Same<string, string>>; // => eqSame(eqString)
  j: Eq<Same<string, number>>; // => no instance: Eq<Same<string, number>>
  k: Eq<Sub<string, "a">>; // => eqSub(eqString)
  l: Eq<Set<Option<Case<Date>>>>; // => eqSet(eqOption(eqCase(eqDate)))
  m: Eq<Set<Money>>; // => eqSet(Money.Eq)
  n: Eq<Set<number>>; // => eqSet(eqNumber)
  o: Eq<Set<Tree>>; // => eqSet(Tree.Eq)
  p: Eq<Duo<string, string>>; // => eqDuoOfOne(eqString)
  q: Eq<Duo<string, number>>; // => eqDuo(eqString, eqNumber)
}
export function inside(): void {
  /** @derive(Eq) */ interface Local { a: string }
  interface Goals {
    a: Eq<Set<Local>>; // => eqSet(Local.Eq)
    b: Eq<Map<string, Set<Local>>>; // => eqMap(eqString, eqSet(Local.Eq))
  }
}
