// The same instance, imported by name: no warning.
import { eqSet, type Eq } from "@typesugar/std";
import { eqTags } from "./scope/tags.js";
interface Goals {
  a: Eq<Set<string>>; // => eqTags
}
export const used = [eqTags, eqSet];
