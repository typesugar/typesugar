/**
 * Proving from `forall` changes no behaviour (PEP-069 Wave 5): random functions
 * that test the elements of arrays do the same with proving on and off. See
 * `helpers/random-programs.ts`.
 */

import { describe, it, expect } from "vitest";
import { compareRandomPrograms } from "./helpers/random-programs.js";

describe("a function about arrays does the same with proving on and off", () => {
  it("for random functions on every input", async () => {
    const removed = await compareRandomPrograms({ seed: 0x5eed, functions: 500, arrays: true });
    // Not vacuous: a test of every element removed checks of an element, and of them all.
    const byEach = removed.filter((c) => c.trusts?.some((t) => /forall/.test(t.predicate ?? "")));
    const ofAll = byEach.filter((c) => /forall/.test(c.condition));
    expect(byEach.length - ofAll.length).toBeGreaterThan(20);
    expect(ofAll.length).toBeGreaterThan(40);
    // Some because of the elements' refined type.
    const byType = removed.filter((c) => c.trusts?.some((t) => t.source === "refined-element"));
    expect(byType.length).toBeGreaterThan(10);
  }, 120_000);
});
