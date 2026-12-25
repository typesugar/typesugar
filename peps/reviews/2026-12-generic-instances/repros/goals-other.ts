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
/** @derive(Eq) */ interface Money { cents: number }
/** @derive(Eq) */ interface Tree { children: Set<Tree> }
/** @derive(Eq) */ interface Box<T> { value: T }
/** @derive(Eq) */ interface Tagged<Tag, T> { value: T }
interface Goals {
  a: Eq<Option<string>>; // => eqOption(eqString) | first use
  b: Eq<Either<string, Set<number>>>; // => eqEither(eqString, eqSet(eqNumber)) | first use
  c: Eq<[string, number]>; // => eqTuple(eqString, eqNumber) | first use
  d: Eq<[key: string, count: number]>; // => eqTuple(eqString, eqNumber) | first use
  e: Eq<Case<number>>; // => eqCase(eqNumber) | first use
  f: Eq<Case<Set<number>>>; // => TS9052 eqCase and eqCaseSet both fit: Eq<Case<Set<number>>>
  g: Eq<Named<"x">>; // => eqNamed() | first use
  h: Eq<Set<string>>; // => eqTags
  i: Eq<Same<string, string>>; // => eqSame(eqString) | first use
  j: Eq<Same<string, number>>; // => no instance: Eq<Same<string, number>>
  k: Eq<Sub<string, "a">>; // => eqSub(eqString) | first use
  l: Eq<Set<Option<Case<Date>>>>; // => eqSet(eqOption(eqCase(eqDate))) | first use
  m: Eq<Set<Money>>; // => eqSet(Money.Eq) | first use
  n: Eq<Set<number>>; // => eqSet(eqNumber) | constant
  o: Eq<Set<Tree>>; // => eqSet(Tree.Eq) | first use
  p: Eq<Box<Set<number>>>; // => Box.Eq(eqSet(eqNumber)) | first use
  q: Eq<Tagged<"km", number>>; // => Tagged.Eq(eqString, eqNumber) | first use
}
export function inside(): void {
  /** @derive(Eq) */ interface Local { a: string }
  interface Goals {
    a: Eq<Set<Local>>; // => eqSet(Local.Eq) | first use, in inside()
    b: Eq<Map<string, Set<Local>>>; // => eqMap(eqString, eqSet(Local.Eq)) | first use, in inside()
  }
}
