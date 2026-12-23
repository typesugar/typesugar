import { defineLaw, laws } from "@typesugar/contracts";
import { testCases } from "@typesugar/testing";

interface Semigroup<A> {
  combine(a: A, b: A): A;
}

const semigroupLaws = <A>(S: Semigroup<A>, equals: (a: A, b: A) => boolean) => [
  defineLaw({
    name: "associativity",
    arity: 3,
    check: (x: A, y: A, z: A) =>
      equals(S.combine(S.combine(x, y), z), S.combine(x, S.combine(y, z))),
  }),
];

const sum: Semigroup<number> = { combine: (x, y) => x + y };
const arbitrary = { arbitrary: () => Math.floor(Math.random() * 100) };

laws(sum, semigroupLaws, { eq: (a, b) => a === b, arbitrary });
laws(sum, semigroupLaws, { /*!TS2322*/eq: "text", arbitrary });

function isShort(input: string, expected: boolean): void {
  if (input.length < 3 !== expected) throw new Error(input);
}
const more: [string, boolean][] = [["long", false]];

testCases(isShort, [["", true], ...more]);
testCases(isShort, [["", /*!TS2322*/1]]);
