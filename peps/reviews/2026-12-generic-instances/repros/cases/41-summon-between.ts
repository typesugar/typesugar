import "typesugar/required";
import { summon } from "typesugar";
import type { Eq } from "@typesugar/std";
/** @derive(Eq) */
export interface A { n: number; bs: B[] }
const a: A = { n: 1, bs: [] };
export const between = summon<Eq<A>>().equals(a, a);
/** @derive(Eq) */
export interface B { n: number; as: A[] }
console.log("between", between);
