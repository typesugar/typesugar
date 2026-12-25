import { eqSet, eqString, type Eq } from "@typesugar/std";
export const eqTags: Eq<Set<string>> = eqSet(eqString);
/** @derive(Eq) */
export interface P { tags: ReadonlySet<string>; }
