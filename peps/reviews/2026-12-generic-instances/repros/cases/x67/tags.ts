import "typesugar/required";
import type { Eq } from "@typesugar/std";
export const helper = 1;
/** @impl Eq<Set<string>> */ export const eqTags: Eq<Set<string>> = { equals: () => true, notEquals: () => false };
