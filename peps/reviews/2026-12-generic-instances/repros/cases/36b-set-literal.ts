import type { Eq } from "typesugar";
import { eqSet, eqString } from "@typesugar/std";
/** @impl Eq<Set<string>> */
export const eqTags: Eq<Set<string>> = eqSet(eqString);
/** @derive(Eq) */
export interface P { a: Set<"s" | "m"> }
