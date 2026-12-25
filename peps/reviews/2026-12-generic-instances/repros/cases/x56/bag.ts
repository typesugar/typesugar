import type { Eq } from "@typesugar/std";
export const helper = 1;
/** @impl Eq<string[]> */
export const eqBag: Eq<string[]> = { equals: () => true, notEquals: () => false };
