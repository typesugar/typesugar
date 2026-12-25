import "typesugar/required";
import type { Eq } from "@typesugar/std";
export const other = 1;
/** @impl Eq<Set<string>> */ export const eqMore: Eq<Set<string>> = { equals: () => true, notEquals: () => false };
