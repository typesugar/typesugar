import type { Debug, Hash } from "typesugar";
/** @derive(Debug) */
export interface Box<T> { value: T; label: string }
/** @derive(Eq) */
export interface NoParamUse<T> { label: string }
import type { Eq } from "typesugar";
