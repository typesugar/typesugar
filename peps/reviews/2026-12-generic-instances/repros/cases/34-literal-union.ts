import { type Eq, summon } from "typesugar";
/** @derive(Eq) */
export interface P { size: "s" | "m"; sizes: ("s" | "m")[]; }
export const u = summon<Eq<"s" | "m">>();
