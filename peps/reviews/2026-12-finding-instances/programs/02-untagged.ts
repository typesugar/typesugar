import "typesugar/required";
import { summon } from "@typesugar/typeclass";
import type { Eq } from "@typesugar/std";
class Money {
  constructor(readonly cents: number) {}
}
const eqMoney: Eq<Money> = {
  equals: (a, b) => a.cents === b.cents,
  notEquals: (a, b) => a.cents !== b.cents,
};
console.log(summon<Eq<Money>>().equals(new Money(1), new Money(1)));
