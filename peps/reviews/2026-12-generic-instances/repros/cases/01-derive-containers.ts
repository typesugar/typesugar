import { eqSet, eqMap, eqRecord, eqArray, eqString, eqNumber, eqDate, type Eq } from "@typesugar/std";
/** @derive(Eq) */
export interface P1 { tags: Set<string> }
/** @derive(Eq) */
export interface P2 { stock: Record<string, number> }
/** @derive(Eq) */
export interface P3 { by: Map<string, number> }
/** @derive(Eq) */
export interface P4 { at: Date; list: string[]; dates: Date[]; pair: [string, number]; opt?: string }
/** @derive(Eq) */
export interface P5 { sets: Set<string>[] }
