// `Eq` comes from typesugar, which has none of std's instances: they are found in std, the package that declares `Eq`.
import type { Eq } from "typesugar";
import { other } from "./scope/text.js";
interface Goals {
  a: Eq<Set<number>>; // => eqSet(eqNumber) | constant
  b: Eq<Set<string>>; // => eqSet(eqAnyCase) | first use | TS9053 eqAnyCase is used, not eqString
}
export const used = [other];
