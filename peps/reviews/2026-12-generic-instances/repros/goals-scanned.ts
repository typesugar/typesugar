// The concrete instance comes only from the exports of a module imported for something else.
import { eqSet, type Eq } from "@typesugar/std";
import { helper } from "./scope/tags.js";
interface Goals {
  a: Eq<Set<string>>; // => eqTags | TS9053 eqTags is used, not eqSet
  b: Eq<Set<number>>; // => eqSet(eqNumber) | constant
}
export const used = [helper, eqSet];
