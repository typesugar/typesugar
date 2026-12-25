import "typesugar/required";
import type { Eq } from "@typesugar/std";
/** @impl Eq<[string, number]> */
export const eqPair: Eq<[string, number]> = { equals: () => true, notEquals: () => false };
/** @derive(Eq) */
export interface P { pair: [string, number]; named: [k: string, v: number] }
