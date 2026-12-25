// The file imports `eqSet` by name, and the exact instance comes with another import: it matches better, with a warning.
import { eqSet, type Eq } from "@typesugar/std";
import { helper } from "./scope/tags.js";
interface Goals {
  a: Eq<Set<string>>; // => eqTags | TS9053 eqTags is used, not eqSet
  b: Eq<Set<number>>; // => eqSet(eqNumber)
}
export const used = [helper, eqSet];
