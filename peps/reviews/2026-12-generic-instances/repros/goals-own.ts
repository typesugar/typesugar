// The file declares a generic instance of its own, and an instance for string.
import type { Eq } from "@typesugar/std";
import { eqTags } from "./scope/tags.js";
/** @impl Eq<Set<A>> */ export declare function eqAnySet<A>(E: Eq<A>): Eq<Set<A>>;
/** @impl Eq<string> */ export declare const eqAnyCase: Eq<string>;
interface Goals {
  a: Eq<Set<string>>; // => TS9052 eqAnySet and eqTags both fit: Eq<Set<string>>
  b: Eq<Set<number>>; // => eqAnySet(eqNumber) | first use
  c: Eq<Map<string, number>>; // => eqMap(eqAnyCase, eqNumber) | first use
}
export const used = [eqTags];
