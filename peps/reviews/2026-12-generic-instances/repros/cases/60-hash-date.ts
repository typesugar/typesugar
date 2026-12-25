import "typesugar/required";
import { hashDate, type Eq, type Hash } from "@typesugar/std";
/** @impl Eq<Date> */
export const eqDay: Eq<Date> = { equals: (a, b) => a.toDateString() === b.toDateString(), notEquals: (a, b) => a.toDateString() !== b.toDateString() };
/** @derive(Eq, Hash) */
export interface P { when: Date }
const a: P = { when: new Date(2026, 0, 1, 1) }, b: P = { when: new Date(2026, 0, 1, 2) };
console.log(hashDate !== undefined, P.Eq.equals(a, b), P.Hash.hash(a) === P.Hash.hash(b));
