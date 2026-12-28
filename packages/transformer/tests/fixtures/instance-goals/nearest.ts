// The best match wins: the more specific head. The nearest, if neither matches better.
import type { Eq } from "@typesugar/std";
import { helper, type Case } from "./scope/near.js";
interface Money { amount: number }
interface Pair<A, B> { a: A; b: B }
interface Row<A, B> { a: A; b: B }
interface Deep<A> { v: A }
interface Tag<A> { v: A }
interface Named<A> { name: string }
interface Short<A extends string> { v: A }
interface Twice<A> { v: A }
/** @impl Eq<Case<A>> */ declare function eqCase<A>(E: Eq<A>): Eq<Case<A>>;
/** @impl Eq<Pair<A, B>> */ declare function eqPairOf<A, B>(EA: Eq<A>, EB: Eq<B>): Eq<Pair<A, B>>;
/** @impl Eq<Pair<A, string>> */ declare function eqPairText<A>(EA: Eq<A>): Eq<Pair<A, string>>;
/** @impl Eq<Pair<number, string>> */ declare const eqNumberText: Eq<Pair<number, string>>;
/** @impl Eq<Row<A, string>> */ declare function eqRowRight<A>(EA: Eq<A>): Eq<Row<A, string>>;
/** @impl Eq<Row<string, B>> */ declare function eqRowLeft<B>(EB: Eq<B>): Eq<Row<string, B>>;
/** @impl Eq<Deep<A>> */ declare function eqDeep<A>(E: Eq<A>): Eq<Deep<A>>;
/** @impl Eq<Deep<Set<A>>> */ declare function eqDeepSet<A>(E: Eq<A>): Eq<Deep<Set<A>>>;
/** @impl Eq<Deep<Set<Money>>> */ declare const eqDeepMoney: Eq<Deep<Set<Money>>>;
/** @impl Eq<Tag<A>> */ declare function eqTagOne<A>(E: Eq<A>): Eq<Tag<A>>;
/** @impl Eq<Tag<B>> */ declare function eqTagTwo<B>(): Eq<Tag<B>>;
/** @impl Eq<Named<A>> */ declare function eqNamed<A>(): Eq<Named<A>>;
/** @impl Eq<Named<A>> */ declare function eqNamedText<A extends string>(): Eq<Named<A>>;
/** @impl Eq<Twice<A[]>> */ declare function eqTwiceList<A>(E: Eq<A>): Eq<Twice<A[]>>;
interface Goals {
  a: Eq<Case<number>>; // => eqCaseOfNumber | TS9053 eqCaseOfNumber is used, not eqCase
  b: Eq<Set<string>>; // => eqTags | TS9053 eqTags is used, not eqSet
  c: Eq<Set<number>>; // => eqSet(eqNumber)
  d: Eq<Pair<number, number>>; // => eqPairOf(eqNumber, eqNumber)
  e: Eq<Pair<Date, string>>; // => eqPairText(eqDate)
  f: Eq<Pair<number, string>>; // => eqNumberText
  g: Eq<Row<string, string>>; // => TS9052 eqRowRight and eqRowLeft both fit: Eq<Row<string, string>>
  h: Eq<Row<number, string>>; // => eqRowRight(eqNumber) | TS9054 0.5.0 used eqNumberText
  i: Eq<Deep<Set<string>>>; // => eqDeepSet(eqString)
  j: Eq<Deep<Set<Money>>>; // => eqDeepMoney
  k: Eq<Deep<Set<Set<Money>>>>; // => no instance: Eq<Deep<Set<Set<Money>>>> needs Eq<Set<Money>> needs Eq<Money>
  l: Eq<Tag<string>>; // => TS9052 eqTagOne and eqTagTwo both fit: Eq<Tag<string>>
  m: Eq<Named<"x">>; // => eqNamedText()
  n: Eq<Named<number>>; // => eqNamed()
  o: Eq<Case<Money>>; // => no instance: Eq<Case<Money>> needs Eq<Money>
  p: Eq<Twice<Money[]>>; // => no instance: Eq<Twice<Money[]>> needs Eq<Money>
}
export const used = helper;
