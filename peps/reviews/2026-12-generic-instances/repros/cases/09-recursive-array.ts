import type { Eq, Clone } from "typesugar";
/** @derive(Eq, Clone) */
export interface Tree { value: number; children: Tree[] }
const leaf: Tree = { value: 1, children: [] };
export const r = Tree.Eq.equals({ value: 0, children: [leaf] }, { value: 0, children: [{ value: 1, children: [] }] });
