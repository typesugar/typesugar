// The best match before the nearest: the file's own general instance, and an exact one that nobody asked for.
import { eqString, type Eq } from "@typesugar/std";
import { helper, type Case } from "./scope/near.js";
/** @impl Eq<Set<A>> */ declare function mySet<A>(E: Eq<A>): Eq<Set<A>>;
/** @impl Eq<Case<A>> */ declare function myCase<A>(E: Eq<A>): Eq<Case<A>>;
declare function untagged<A>(E: Eq<A>): Eq<Map<string, A>>;
/** @impl Eq<Map<string, number>> */ declare const eqStock: Eq<Map<string, number>>;
interface Goals {
  a: Eq<Set<string>>; // => eqTags | TS9053 eqTags is used, not mySet
  b: Eq<Set<number>>; // => mySet(eqNumber)
  c: Eq<Case<number>>; // => eqCaseOfNumber | TS9053 eqCaseOfNumber is used, not myCase
  d: Eq<Map<string, number>>; // => eqStock
  e: Eq<Map<string, string>>; // => eqMap(eqString, eqString)
  f: Eq<Set<Set<string>>>; // => mySet(eqTags) | TS9053 eqTags is used, not mySet
}
/** @derive(Eq) */ interface Product { tags: Set<string>; n: number } // => tags: eqTags, n: in place | TS9053 eqTags is used, not mySet
