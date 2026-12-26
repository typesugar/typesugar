import { summon } from "typesugar";
import { eqSet, eqString, type Eq } from "@typesugar/std";
export const eqTags: Eq<Set<string>> = eqSet(eqString);
export const eqTags2: Eq<Set<string>> = eqSet(eqString);
export const e = summon<Eq<Set<string>>>();
/** @derive(Eq) */
export interface P { tags: Set<string>; }
