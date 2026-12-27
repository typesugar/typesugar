/**
 * To say that an answer changed (TS9054), a lookup is also made as 0.5.0 made it. Nothing that is
 * found out in such a trial may count for the uses that come after it.
 */
import { expect, it } from "vitest";
import { transformAll } from "./external-types-harness.js";

it("a `derived` constant further down serves each use, not only the first", () => {
  const { code, diagnostics } = transformAll({
    "main.ts": `import { type Semigroup, summon, derived } from "typesugar";
interface Money { cents: number }
/** @impl */ const sumMoney: Semigroup<Money> = { combine: (a, b) => ({ cents: a.cents + b.cents }) };
const maxMoney: Semigroup<Money> = { combine: (a, b) => (a.cents > b.cents ? a : b) };
interface Totals { net: Money }
export const first = (a: Totals) => summon<Semigroup<Totals>>().combine(a, a);
export const second = (a: Totals) => summon<Semigroup<Totals>>().combine(a, a);
export const third = (a: Totals) => summon<Semigroup<Totals>>().combine(a, a);
const semigroupTotals = derived<Semigroup<Totals>>();
void [sumMoney, maxMoney, semigroupTotals];
`,
  });
  expect(diagnostics["main.ts"]).toEqual([]);
  expect(code["main.ts"].match(/=> semigroupTotals\.combine\(a, a\)/g)).toHaveLength(3);
});
