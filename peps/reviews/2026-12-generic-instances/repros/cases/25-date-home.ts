import "typesugar/required";
import { summon } from "typesugar";
import type { Eq } from "typesugar";
export const e = summon<Eq<Date>>();
/** @derive(Eq) */
export interface P { at: Date }
