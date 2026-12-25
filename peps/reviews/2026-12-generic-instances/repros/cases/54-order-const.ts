import "typesugar/required";
import { summon } from "typesugar";
import type { Eq } from "@typesugar/std";
interface M { n: number }
export const early = summon<Eq<M>>().equals({ n: 1 }, { n: 1 });
/** @impl Eq<M> */
export const eqM: Eq<M> = { equals: (a, b) => a.n === b.n, notEquals: (a, b) => a.n !== b.n };
