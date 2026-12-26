import "typesugar/required";
import type { Eq, Hash } from "@typesugar/std";
/** @derive(Hash) */
export interface Money { amount: number; note: string }
/** @impl Eq<Money> */
export const eqMoney: Eq<Money> = { equals: (a, b) => a.amount === b.amount, notEquals: (a, b) => a.amount !== b.amount };
/** @derive(Eq, Hash) */
export interface Order { total: Money }
const a: Order = { total: { amount: 1, note: "x" } }, b: Order = { total: { amount: 1, note: "y" } };
console.log("equal", Order.Eq.equals(a, b), "same hash", Order.Hash.hash(a) === Order.Hash.hash(b));
