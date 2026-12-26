import { eqSet, eqString, type Eq } from "./barrel.js";
const eqSet_eqString = /*#__PURE__*/ eqSet(eqString);
export interface P { tags: Set<string> }
export namespace P {
  export const Eq = { equals: (a: P, b: P): boolean => eqSet_eqString.equals(a.tags, b.tags) };
}
