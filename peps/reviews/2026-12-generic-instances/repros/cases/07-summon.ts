import { summon } from "typesugar";
import { type Eq, type Show, type Ord } from "@typesugar/std";
export const a = summon<Eq<string[]>>();
