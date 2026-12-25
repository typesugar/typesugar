import "typesugar/required";
import "@typesugar/std/syntax/eq/ops";
import type { Eq } from "@typesugar/std";
import { summon } from "typesugar";
export class Money { constructor(readonly cents: number, private readonly at = 0) {} }
// Which untagged values inside a function an operator uses.
export const generic = <A>(a: A, b: A, E: Eq<A>) => a === b;
export const concrete = (a: Money, b: Money, E: Eq<Money>) => a === b;
export function local<A>(a: A, b: A, make: () => Eq<A>) { const E: Eq<A> = make(); return a === b; }
export function localConcrete(a: Money, b: Money) { const E: Eq<Money> = { equals: () => true, notEquals: () => false }; return a === b; }
export function localTagged(a: Money, b: Money) { /** @impl */ const E: Eq<Money> = { equals: () => true, notEquals: () => false }; return a === b; }
