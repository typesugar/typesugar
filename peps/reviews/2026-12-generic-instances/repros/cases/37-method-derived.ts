import "typesugar/required";
import "@typesugar/std/syntax/eq";
import { type Eq, eqDate } from "@typesugar/std";
/** @derive(Eq) */
export interface P { a: string }
export const f = (x: P, y: P) => x.equals(y);
export const g = (x: Date, y: Date) => x.equals(y);
