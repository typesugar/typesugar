/**
 * The instances that `summon`, `implicit()` and a derive find, against a judge
 * that has none of the engine's code (see `instance-judge.ts`). The seed is
 * fixed, so each run has the same programs.
 */
import { describe, expect, it } from "vitest";
import { casesFor, disagreements, Judge, kindsOf } from "./instance-judge.js";

describe("the engine and the judge agree", () => {
  it.each([
    { strict: true, count: 1200, seed: 1 },
    // `string | null` is `string` to the checker.
    { strict: false, count: 300, seed: 2 },
  ])(
    "on $count programs with strict: $strict",
    ({ strict, count, seed }) => {
      const judge = new Judge({ strict });
      const cases = casesFor(judge, count, seed);
      const kinds = new Set(cases.flatMap((c) => kindsOf(judge, c)));
      expect([...kinds].sort()).toEqual([
        "TS9052",
        "TS9053",
        "companion",
        "generic",
        "no instance",
        "one instance",
        "std's own",
      ]);
      const all = [];
      for (let i = 0; i < count; i += 300) {
        all.push(...disagreements(judge, cases.slice(i, i + 300)));
      }
      expect(all).toEqual([]);
    },
    60_000
  );
});
