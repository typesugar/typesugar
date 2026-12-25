import "typesugar/required";
import { summon } from "typesugar";
import type { Clone, Debug, Json } from "@typesugar/std";
/** @derive(Clone) */
export interface Box<T> { value: T }
export const b: Box<Date> = { value: new Date(0) };
export const c = summon<Clone<Box<Date>>>().clone(b);
export const shared = c.value === b.value;
