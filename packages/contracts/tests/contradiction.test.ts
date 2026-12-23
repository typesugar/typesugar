/** Which facts can't all be true (PEP-069 Wave 6). */

import { describe, it, expect } from "vitest";
import { contradict, neededFor } from "../src/prover/contradiction.js";
import type { TypeFact } from "../src/prover/type-facts.js";

/** `n`, `m`, `x` and `y` are numbers; `s` and `t` are strings. */
const facts = (...predicates: string[]): TypeFact[] =>
  predicates.map((predicate) => ({
    variable: "",
    predicate,
    valueTypes: { s: "other", t: "other" },
  }));

const IMPOSSIBLE: string[][] = [
  ["1 > 2"],
  ["NaN >= 0"],
  ["n > 5", "n < 3"],
  ["n > 5", "n <= 5"],
  ["n > m", "m > x", "x > n"],
  ["n === 3", "n === 4"],
  ["n === 3", "n !== 3"],
  ["n === 3", "n % 2 === 0"],
  ["3 % 2 === 0"],
  ["n === 3", "n - 2 === 0"],
  ["n === 0.1", "n + 0.2 === 0.3"],
  ["n === 5", "n < 0 || n > 10"],
  ["n >= 0", "n <= 10", "n < 0 || n > 10"],
  ["n < 0 || n > 10", "!(n < 0)", "!(n > 10)"],
  ["!(n < 0 || n > 10)", "n > 10"],
  ["!(n >= 0 && n <= 10)", "n > 1", "n < 9"],
  ["n > 0 && n < 0"],
  ['s === ""', "s.length > 0"],
  ['s === "abc"', 's.startsWith("b")'],
  ['s === "a"', 's === "b"'],
  ["n === 1.5", "Number.isInteger(n)"],
  ["Math.max(1, 2) === 1"],
  ["n === m", "n !== m"],
  ["n >= 7", "n <= 7", "n !== 7", "n !== 8"],
  ["n >= 0", "n <= 0", "n !== -0"],
  ["n < m", "!(n < m)"],
  ["n > 0", "n === m", "m < 0"],
];

const POSSIBLE: string[][] = [
  [],
  ["n > 5"],
  ["n >= 5", "n <= 5"],
  // NaN is neither.
  ["!(n < 0)", "!(n >= 0)"],
  ["!(n < m)", "!(n >= m)"],
  ["n !== n"],
  // Arithmetic rounds.
  ["n > 0", "n + 1e20 <= 1e20"],
  ["n > 0", "m > 0", "n * m <= 0"],
  ["n === 0.1", "n + 0.2 !== 0.3"],
  // -0 is 0.
  ["n === 0", "1 / n < 0"],
  ["n === 0", "n === -0"],
  ["n === -0", "n === 0 || n === 1"],
  ["n < 0 || n > 10"],
  ["n < 0 || n > 10", "n > 5"],
  ["s.length > 0"],
  // A string is compared as text.
  ['s > "10"', 's < "9"'],
  ["n == null"],
  // A name is not its text.
  ["n === 3", "m === 4"],
  ["unknown(n)", "!unknown(m)"],
];

describe("facts that contradict each other", () => {
  it.each(IMPOSSIBLE.map((f) => [f.join(", "), f] as const))("%s", (_, f) => {
    expect(contradict(facts(...f))).toBe(true);
    expect(contradict(facts(...[...f].reverse()))).toBe(true);
  });

  it.each(POSSIBLE.map((f) => [f.join(", "), f] as const))("not: %s", (_, f) => {
    expect(contradict(facts(...f))).toBe(false);
    expect(contradict(facts(...[...f].reverse()))).toBe(false);
  });

  it("for random facts, only when no numbers make them all true", () => {
    let seed = 0x5eed;
    const random = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return (seed >> 8) % n;
    };
    const pick = <T>(xs: readonly T[]): T => xs[random(xs.length)];
    const TERMS = ["n", "m", "0", "1", "-1", "2", "n + m", "n - 1", "n % 2", "-m", "NaN"];
    const OPS = ["<", "<=", ">", ">=", "===", "!=="];
    const atom = (): string => `${pick(TERMS)} ${pick(OPS)} ${pick(TERMS)}`;
    const VALUES = [-Infinity, -2, -1, -0.5, -0, 0, 0.5, 1, 2, 3, 1e20, Infinity, NaN];
    const wrong: string[] = [];
    let found = 0;
    for (let i = 0; i < 4000; i++) {
      const said = Array.from({ length: 1 + random(3) }, () =>
        pick([
          atom,
          atom,
          () => `!(${atom()})`,
          () => `${atom()} || ${atom()}`,
          () => `!(${atom()} && ${atom()})`,
        ])()
      );
      if (!contradict(facts(...said))) continue;
      found++;
      const all = new Function("n", "m", `return ${said.map((s) => `(${s})`).join(" && ")};`);
      if (VALUES.some((n) => VALUES.some((m) => all(n, m)))) wrong.push(said.join(", "));
    }
    expect(wrong).toEqual([]);
    expect(found).toBeGreaterThan(500);
  });
});

describe("which facts were needed", () => {
  it("leaves out the rest, and the later of two that do", () => {
    const given = facts("m > 0", "n > 5", "n > 4", "n < 3");
    expect(neededFor(given, contradict).map((f) => f.predicate)).toEqual(["n > 5", "n < 3"]);
  });
});
