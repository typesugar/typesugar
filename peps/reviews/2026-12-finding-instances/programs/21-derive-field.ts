import "typesugar/required";
import type { Eq, Ord, Hash } from "@typesugar/std";
class Money {
  constructor(readonly cents: number) {}
}
/** @impl */
export const eqMoney: Eq<Money> = {
  equals: (a, b) => a.cents === b.cents,
  notEquals: (a, b) => a.cents !== b.cents,
};
/** @impl */
export const ordMoney: Ord<Money> = {
  ...eqMoney,
  compare: (a, b) => (a.cents < b.cents ? -1 : a.cents > b.cents ? 1 : 0),
} as Ord<Money>;
/** @impl */
export const hashMoney: Hash<Money> = { hash: (m) => m.cents };
/** @derive(Eq, Ord, Hash) */
interface Item {
  name: string;
  price: Money;
}
const a: Item = { name: "x", price: new Money(1) };
console.log(Item.Eq.equals(a, a), Item.Ord.compare(a, a), Item.Hash.hash(a) === Item.Hash.hash(a));
