import "typesugar/required";
import { summon } from "typesugar";
import type { Eq } from "@typesugar/std";
export const early = summon<Eq<Tree>>();
export const later = () => summon<Eq<Tree>>();
/** @derive(Eq) */
export interface Tree { label: string }
export const after = summon<Eq<Tree>>();
