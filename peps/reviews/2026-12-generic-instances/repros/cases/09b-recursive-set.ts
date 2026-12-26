import { eqSet, type Eq } from "@typesugar/std";
/** @impl Eq<Set<Tree>> */
export const eqTrees: Eq<Set<Tree>> = eqSet({ equals: (a, b) => Tree.Eq.equals(a, b), notEquals: (a, b) => Tree.Eq.notEquals(a, b) });
/** @derive(Eq) */
export interface Tree { value: number; children: Set<Tree> }
