import { eqSet, type Eq } from "@typesugar/std";
import { A } from "./a.js";
let eqSet_A: Eq<Set<A>> | undefined;
export interface B { n: number; as: Set<A> }
export namespace B {
  export const Eq = {
    equals: (a: B, b: B): boolean => a.n === b.n && (eqSet_A ??= eqSet(A.Eq)).equals(a.as, b.as),
    notEquals: (a: B, b: B): boolean => !B.Eq.equals(a, b),
  };
}
