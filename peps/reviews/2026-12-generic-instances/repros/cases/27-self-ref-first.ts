import "typesugar/required";
import { eqSet, type Eq } from "@typesugar/std";
/** @impl Eq<Set<Tree>> */
export const eqTrees: Eq<Set<Tree>> = eqSet(Tree.Eq);
/** @derive(Eq) */
export interface Tree { value: number; children: Set<Tree> }
