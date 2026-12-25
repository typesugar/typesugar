import "typesugar/required";
import type { Eq } from "@typesugar/std";
/** Order doesn't matter here. */
/** @impl Eq<string[]> */
export const eqBag: Eq<string[]> = {
  equals: (a, b) => a.slice().sort().join() === b.slice().sort().join(),
  notEquals: (a, b) => a.slice().sort().join() !== b.slice().sort().join(),
};
/** @derive(Eq) */
export interface P { tags: string[] }
export const same = P.Eq.equals({ tags: ["a", "b"] }, { tags: ["b", "a"] });
