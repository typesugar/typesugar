import { eqSet, type Eq } from "@typesugar/std";
import { B } from "./b.js";
var eqSet_B: Eq<Set<B>> | undefined;
export interface A { n: number; bs: Set<B> }
export namespace A {
  export const Eq = {
    equals: (a: A, b: A): boolean => a.n === b.n && (eqSet_B ??= eqSet(B.Eq)).equals(a.bs, b.bs),
    notEquals: (a: A, b: A): boolean => !A.Eq.equals(a, b),
  };
}
