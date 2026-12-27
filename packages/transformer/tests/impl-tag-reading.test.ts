/** What an `@impl` tag says, however it is written. */
import { expect, it } from "vitest";
import { transformAll } from "./external-types-harness.js";

it.each([
  ["as a name", "@impl Semigroup<Box<A>>"],
  ["in parentheses", "@impl(Semigroup<Box<A>>)"],
  ["in quotes", '@impl("Semigroup<Box<A>>")'],
])("a function's tag with the typeclass %s is read", (_, tag) => {
  const { code, diagnostics } = transformAll({
    "main.ts": `import { type Monoid, type Semigroup, summon } from "typesugar";
interface Box<A> { a: A }
/** @impl */ const add: Semigroup<number> = { combine: (x, y) => x + y };
/** ${tag} */
function boxed<A>(S: Semigroup<A>): Monoid<Box<A>> {
  return { empty: () => null!, combine: (x, y) => ({ a: S.combine(x.a, y.a) }) };
}
export const three = summon<Semigroup<Box<number>>>().combine({ a: 1 }, { a: 2 });
void add;
`,
  });
  expect(diagnostics["main.ts"]).toEqual([]);
  expect(code["main.ts"]).toContain("boxed(add)");
});
