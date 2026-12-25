import { summon } from "typesugar";
import { eqSet, eqString, type Eq } from "@typesugar/std";
/** @impl Eq<Set<A>> */
export const eqMySet = <A>(E: Eq<A>): Eq<Set<A>> => eqSet(E);
export const e = summon<Eq<Set<string>>>();
