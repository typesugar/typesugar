import "typesugar/required";
import { summon, type Eq } from "typesugar";
/** @derive(Eq) */
export interface P { a: string }
export const d = summon<Eq<Date>>();
export const p = summon<Eq<P>>();
