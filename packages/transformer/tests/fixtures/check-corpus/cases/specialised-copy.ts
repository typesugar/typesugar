// An error that is only in the copy of a function specialised for an instance is reported at the call
// the copy is for. The copy has the error that the function accepts, as a directive covers only the
// source: a false error, which today's check doesn't give.
import type { Semigroup } from "@typesugar/std";

interface Sum {
  n: number;
}

/** @impl Semigroup<Sum> */
export const semigroupSum: Semigroup<Sum> = { combine: (a, b) => ({ n: a.n + b.n }) };

function twice<A>(S: Semigroup<A>, a: A): string {
  // @ts-expect-error: a number.
  const text: string = 1;
  return text + String(S.combine(a, a));
}

export const four = /*!TS2322@expanded*/twice(semigroupSum, { n: 2 });
