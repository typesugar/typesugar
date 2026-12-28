import "typesugar/required";
import { implicit } from "@typesugar/typeclass";
import { type Show } from "@typesugar/std";
class Money {
  constructor(readonly cents: number) {}
}
/** @impl */
const showMoney: Show<Money> = { show: (m) => `$${m.cents}` };
function print<A>(a: A, S: Show<A> = implicit()): string {
  return S.show(a);
}
console.log(print(new Money(5)));
