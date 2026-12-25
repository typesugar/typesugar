// The file declares a generic instance of its own and one for string, and imports an exact one by name: the best match wins.
import type { Eq } from "@typesugar/std";
import { eqTags } from "./scope/tags.js";
/** @impl Eq<Set<A>> */ export declare function eqAnySet<A>(E: Eq<A>): Eq<Set<A>>;
/** @impl Eq<string> */ export declare const eqAnyCase: Eq<string>;
interface Goals {
  a: Eq<Set<string>>; // => eqTags
  b: Eq<Set<number>>; // => eqAnySet(eqNumber)
  c: Eq<Map<string, number>>; // => eqMap(eqAnyCase, eqNumber)
}
export const used = [eqTags];
