import "typesugar/required";
import "@typesugar/std/syntax/eq/ops";
import type { Eq } from "@typesugar/std";
/** @derive(Eq) */
export interface P { at: Date }
export const s = (a: Date, b: Date) => a === b;
