// The same file, after it says which instance it wants for sets of strings.
import { eqString, type Eq } from "@typesugar/std";
import { helper } from "./scope/tags.js";
/** @impl Eq<Set<A>> */ declare function mySet<A>(E: Eq<A>): Eq<Set<A>>;
/** @impl Eq<Set<string>> */ export const eqMine: Eq<Set<string>> = mySet(eqString);
interface Goals {
  a: Eq<Set<string>>; // => eqMine
  b: Eq<Set<number>>; // => mySet(eqNumber)
}
