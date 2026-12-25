import "typesugar/required";
import type { Clone, Eq } from "@typesugar/std";
/** @derive(Clone) */
export interface Box<T> { value: T }
/** @derive(Eq) */
export interface Tagged<Tag> { value: number }
const b: Box<number> = { value: 1 };
console.log(Box.Clone.clone(b), Tagged.Eq.equals({ value: 1 }, { value: 1 }));
