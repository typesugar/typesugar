import "typesugar/required";
import "@typesugar/std/syntax/eq/ops";
import type { Eq } from "@typesugar/std";
interface Money { cents: number }
interface Plain { cents: number; note: string }
const eqMoney: Eq<Money> = { equals: (a, b) => a.cents === b.cents, notEquals: (a, b) => a.cents !== b.cents };
const eqTags: Eq<Set<string>> = { equals: (a, b) => a.size === b.size, notEquals: (a, b) => a.size !== b.size };
export const m = (a: Money, b: Money) => a === b;
export const s = (a: Set<string>, b: Set<string>) => a === b;
export const p = (a: Plain, b: Plain) => a === b;
export const used = [eqMoney, eqTags];
