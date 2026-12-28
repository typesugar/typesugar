/**
 * Every macro entry of typesugar's packages loads: the registry refuses a
 * macro that doesn't say its `module` (TS9707), and that stops the entry.
 */

import { describe, expect, it } from "vitest";
import { globalRegistry } from "@typesugar/core";
import { macroEntries as entries } from "./helpers/macro-entries.js";

describe("the macros of typesugar's packages", () => {
  it.each(entries)("%s's load", async (_, entry) => {
    await import(entry);
  });

  it("are all there", () => {
    expect(entries.length).toBeGreaterThan(15);
    expect(globalRegistry.getAll().length).toBeGreaterThan(50);
  });
});
