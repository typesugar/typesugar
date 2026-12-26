import "typesugar/required";
import { summon } from "typesugar";
import type { Eq } from "@typesugar/std";
interface Box<T> { value: T }
export const e = summon<Eq<Box<number>>>();
/** @derive(Eq) */
export interface P { box: Box<number> }
