import type { Eq, Clone, Show, Debug } from "typesugar";
/** @derive(Eq) */
export interface Box<T> { value: T; label: string }
