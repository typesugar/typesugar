import "typesugar/required";
import { eqRecord, eqNumber, type Eq } from "@typesugar/std";
export const eqStock: Eq<Record<string, number>> = eqRecord(eqNumber);
/** @derive(Eq) */
export interface P { a: Record<string, number>; b: { [k: string]: number }; c: { [sku: string]: number } }
