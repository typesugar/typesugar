/**
 * Proving changes no behaviour (PEP-069 Waves 3 and 4): random functions do the
 * same with proving on and off. See `helpers/random-programs.ts`; the ones about
 * arrays are in `quantifiers-same-behaviour.e2e.test.ts`.
 */

import { describe, it, expect } from "vitest";
import { compareRandomPrograms } from "./helpers/random-programs.js";

describe("a function does the same with proving on and off", () => {
  it("for random functions on every input", async () => {
    const removed = await compareRandomPrograms({ seed: 0x5eed, functions: 400, arrays: false });
    // Not vacuous: the prover did remove checks, of both kinds.
    expect(removed.filter((c) => c.kind === "assert").length).toBeGreaterThan(100);
    expect(removed.filter((c) => c.kind === "ensures").length).toBeGreaterThan(5);
    // Of these, some about the properties that hold a number or a string.
    expect(removed.filter((c) => /\b[mw]\.v\b/.test(c.condition)).length).toBeGreaterThan(5);
    // Some because of what a function called says of its result.
    const byCallee = removed.filter((c) => c.trusts?.some((t) => t.source === "callee-ensures"));
    expect(byCallee.length).toBeGreaterThan(20);
    // The takers whose callers are checked, and those alone.
    expect(removed.filter((c) => c.kind === "requires").length).toBeGreaterThan(0);
  }, 120_000);
});
