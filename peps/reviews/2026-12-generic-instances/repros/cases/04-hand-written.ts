import { summon } from "typesugar";
import { eqSet, eqString, type Eq } from "@typesugar/std";
/** @impl Eq<Set<string>> */
export const eqTags: Eq<Set<string>> = eqSet(eqString);
/** @derive(Eq) */
export interface P { tags: Set<string>; more?: Set<string>; list: Set<string>[] }
export const e = summon<Eq<Set<string>>>();
