import "typesugar/required";
import "@typesugar/std/syntax/eq";
import { eqSet, eqString, type Eq } from "@typesugar/std";
export const eqTags: Eq<Set<string>> = eqSet(eqString);
export const s = (a: Set<string>, b: Set<string>) => a.equals(b);
export const n = (a: Set<number>, b: Set<number>) => a.equals(b);
