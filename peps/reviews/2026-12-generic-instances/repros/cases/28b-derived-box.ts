import "typesugar/required";
import { derived } from "typesugar";
import type { Eq } from "@typesugar/std";
interface Box<T> { value: T }
export const eqBoxN = derived<Eq<Box<number>>>();
/** @derive(Eq) */
export interface P { box: Box<number> }
