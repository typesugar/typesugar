import { eqSet, type Eq } from "@typesugar/std";
/** @impl */
export function eqMySet<A>(E: Eq<A>): Eq<Set<A>> { return eqSet(E); }
