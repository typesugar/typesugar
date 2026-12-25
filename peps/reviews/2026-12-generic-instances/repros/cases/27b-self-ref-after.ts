import "typesugar/required";
import { eqSet, type Eq } from "@typesugar/std";
/** @derive(Eq) */
export interface Tree { value: number; children: Set<Tree> }
/** @impl Eq<Set<Tree>> */
export const eqTrees: Eq<Set<Tree>> = eqSet(Tree.Eq);
const t = (...kids: Tree[]): Tree => ({ value: 1, children: new Set(kids) });
export const yes = Tree.Eq.equals(t(t(), t(t())), t(t(t()), t()));
export const no = Tree.Eq.equals(t(t(), t(t())), t(t(), t()));
