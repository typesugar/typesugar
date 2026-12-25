import type { Eq, Clone, Show, Debug } from "typesugar";
/** @derive(Clone) */
export interface Box<T> { value: T; label: string }
/** @derive(Clone) */
export interface Boxes<T> { value: T[]; }
