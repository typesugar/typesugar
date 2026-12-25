import { eqSet, eqString, type Eq } from "@typesugar/std";
import { isSame } from "./check.js";
let eqSet_eqString: Eq<Set<string>> | undefined;
export function sameTags(a: Set<string>, b: Set<string>): boolean {
  return (eqSet_eqString ??= eqSet(eqString)).equals(a, b);
}
console.log(isSame, sameTags(new Set(["a"]), new Set(["b"])));
