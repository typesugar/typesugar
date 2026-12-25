import type { Eq } from "typesugar";
/** @derive(Eq) */
export interface A { b: B | null; n: number }
/** @derive(Eq) */
export interface B { a: A[]; s: string }
