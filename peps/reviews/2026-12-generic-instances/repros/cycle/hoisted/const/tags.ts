import { eqSet, eqString, type Eq } from "@typesugar/std";
import { isSame } from "./check.js";
const eqSet_eqString = /*#__PURE__*/ eqSet(eqString);
export function sameTags(a: Set<string>, b: Set<string>): boolean {
  return eqSet_eqString.equals(a, b);
}
console.log(isSame, sameTags(new Set(["a"]), new Set(["b"])));
