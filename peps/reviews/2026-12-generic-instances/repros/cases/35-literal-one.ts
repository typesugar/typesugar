import { type Eq, summon } from "typesugar";
export const u = summon<Eq<"s">>();
export const n = summon<Eq<string | null>>();
