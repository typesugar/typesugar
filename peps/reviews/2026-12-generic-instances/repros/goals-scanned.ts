// The file imports `eqSet` by name, so it is nearer than the concrete instance among the exports of another import.
import { eqSet, type Eq } from "@typesugar/std";
import { helper } from "./scope/tags.js";
interface Goals {
  a: Eq<Set<string>>; // => eqSet(eqString) | constant
  b: Eq<Set<number>>; // => eqSet(eqNumber) | constant
}
export const used = [helper, eqSet];
