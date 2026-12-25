import "typesugar/required";
import "@typesugar/std/syntax/eq/ops";
import type { Eq } from "@typesugar/std";
interface Money { amount: number }
/** @impl Eq<Money> */ export const eqMoney: Eq<Money> = { equals: (a, b) => a === b || a.amount === b.amount, notEquals: (a, b) => a.amount !== b.amount };
