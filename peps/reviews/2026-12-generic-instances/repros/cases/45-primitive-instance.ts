import "typesugar/required";
import { summon } from "typesugar";
import type { Eq } from "@typesugar/std";
/** @impl Eq<string> */
export const eqCi: Eq<string> = {
  equals: (a, b) => a.toLowerCase() === b.toLowerCase(),
  notEquals: (a, b) => a.toLowerCase() !== b.toLowerCase(),
};
/** @derive(Eq) */
export interface P { name: string; names: string[] }
export const summoned = summon<Eq<string>>().equals("A", "a");
export const derived = P.Eq.equals({ name: "A", names: [] }, { name: "a", names: [] });
console.log("summoned", summoned, "derived", derived);
