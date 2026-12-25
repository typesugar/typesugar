import type { Eq } from "@typesugar/std";
export const helper2 = 1;
/** @impl Eq<string[]> */
export const eqBag2: Eq<string[]> = { equals: () => true, notEquals: () => false };
