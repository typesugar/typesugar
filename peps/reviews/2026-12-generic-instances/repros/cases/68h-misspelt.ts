import "typesugar/required";
import type { Eq } from "@typesugar/std";
import { summon } from "typesugar";
class Money { constructor(readonly cents: number, private readonly at = 0) {} }
// A misspelt tag. The first has no type annotation, so 0.5.0 doesn't see it either, and says nothing.
/** @imp Eq<Money> */
export const eqMoney = { equals: (a: Money, b: Money) => a.cents === b.cents, notEquals: (a: Money, b: Money) => a.cents !== b.cents };
/** @Impl */
export const eqTags: Eq<Set<string>> = { equals: (a, b) => a.size === b.size, notEquals: (a, b) => a.size !== b.size };
export const a = summon<Eq<Money>>();
export const b = summon<Eq<Set<string>>>();
