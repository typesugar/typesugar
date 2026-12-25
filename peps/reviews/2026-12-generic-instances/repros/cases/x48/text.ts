import type { Eq } from "@typesugar/std";
export const helper = 1;
/** @impl Eq<string> */
export const eqAnyCase: Eq<string> = {
  equals: (a, b) => a.toLowerCase() === b.toLowerCase(),
  notEquals: (a, b) => a.toLowerCase() !== b.toLowerCase(),
};
