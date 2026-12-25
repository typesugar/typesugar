import { eqSet, type Eq } from "@typesugar/std";
import { B } from "./b.js";
export interface A { n: number; bs: Set<B> }
export namespace A {
  export const Eq = {
    equals: (a: A, b: A): boolean => a.n === b.n && eqSet_B.equals(a.bs, b.bs),
    notEquals: (a: A, b: A): boolean => !A.Eq.equals(a, b),
  };
}
const eqSet_B = /*#__PURE__*/ eqSet(B.Eq);
