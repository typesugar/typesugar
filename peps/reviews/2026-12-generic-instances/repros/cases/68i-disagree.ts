import "typesugar/required";
import type { Eq, Ord } from "@typesugar/std";
import { summon } from "typesugar";
class A { constructor(private readonly a: number) {} }
class B { constructor(private readonly b: string) {} }
/** @impl Eq<A> */
export const wrong: Eq<B> = { equals: () => true, notEquals: () => false };
export const x = summon<Eq<A>>();
