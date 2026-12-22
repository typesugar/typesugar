/**
 * What a build says of a call is true (PEP-069 Wave 6): in random functions, run
 * on every input, a call reported as breaking a `requires` never meets it, and
 * one that nothing is said of never breaks it. See `helpers/random-programs.ts`.
 */

import { describe, it, expect } from "vitest";
import { judgeRandomCalls } from "./helpers/random-programs.js";

describe("what is said of a call is so whenever it runs", () => {
  it.each([
    { seed: 0x5eed, functions: 300, arrays: false },
    { seed: 0xca11, functions: 200, arrays: true },
  ])(
    "for random functions on every input: %o",
    async (options) => {
      const calls = await judgeRandomCalls(options);
      expect(calls.filter((c) => c.said === "broken" && c.met > 0)).toEqual([]);
      expect(calls.filter((c) => c.said === "nothing" && c.broken > 0)).toEqual([]);
      // Not vacuous.
      expect(calls.filter((c) => c.said === "broken" && c.broken > 0).length).toBeGreaterThan(20);
      expect(calls.filter((c) => c.said === "nothing" && c.met > 0).length).toBeGreaterThan(20);
    },
    120_000
  );
});
