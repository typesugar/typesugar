import type { Eq } from "typesugar";
/** @derive(Eq) */
export interface P { a: readonly string[]; b: (string | null)[]; c: ("s" | "m")[]; d: string[] | null; e: string | null }
