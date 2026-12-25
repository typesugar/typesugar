import "@typesugar/std/syntax/eq/ops";
import { eqSet, eqString, type Eq } from "@typesugar/std";
export const eqTags: Eq<Set<string>> = eqSet(eqString);
export const same = (a: Set<string>, b: Set<string>) => a === b;
export const sameN = (a: Set<number>, b: Set<number>) => a === b;
export const sameL = (a: string[], b: string[]) => a === b;
