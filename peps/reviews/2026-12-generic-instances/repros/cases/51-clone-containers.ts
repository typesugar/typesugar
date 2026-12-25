import "typesugar/required";
import type { Clone } from "@typesugar/std";
/** @derive(Clone) */
export interface P { a: Set<Date>; b: Map<string, number[]>; c: Record<string, Date>; d: Date[] }
