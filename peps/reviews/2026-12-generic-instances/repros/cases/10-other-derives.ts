import type { Clone, Debug, Hash, Json, Ord, Show, Default, TypeGuard } from "typesugar";
/** @derive(Clone) */
export interface C1 { tags: Set<string>; m: Map<string, Date>; r: Record<string, Date> }
/** @derive(Debug) */
export interface C2 { tags: Set<string>; m: Map<string, Date>; r: Record<string, Date> }
/** @derive(Hash) */
export interface C3 { tags: Set<string>; }
/** @derive(Json) */
export interface C4 { tags: Set<string>; }
/** @derive(Ord) */
export interface C5 { tags: Set<string>; }
/** @derive(Show) */
export interface C6 { tags: Set<string>; }
/** @derive(Hash) */
export interface C7 { at: Date[]; }
/** @derive(TypeGuard) */
export interface C8 { tags: Set<string>; }
/** @derive(Hash) */
export interface C9 { r: Record<string, number>; }
/** @derive(Ord) */
export interface C10 { r: number[]; }
