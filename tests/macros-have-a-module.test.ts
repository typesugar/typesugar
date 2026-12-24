/**
 * Every macro entry of typesugar's packages loads: the registry refuses a
 * macro that doesn't say its `module` (TS9707), and that stops the entry.
 */

import * as fs from "fs";
import * as path from "path";
import { describe, expect, it } from "vitest";
import { globalRegistry } from "@typesugar/core";

const packages = path.join(__dirname, "../packages");

/** The file that each package's `typesugar.macros` names, as `import` finds it. */
const entries = fs.readdirSync(packages).flatMap((name): [string, string][] => {
  const dir = path.join(packages, name);
  const file = path.join(dir, "package.json");
  if (!fs.existsSync(file)) return [];
  const { typesugar, exports } = JSON.parse(fs.readFileSync(file, "utf-8"));
  // A facade names another package, which is in the list itself.
  if (!typesugar?.macros?.startsWith(".")) return [];
  const entry = exports[typesugar.macros];
  return [[name, path.join(dir, entry.import?.default ?? entry)]];
});

describe("the macros of typesugar's packages", () => {
  it.each(entries)("%s's load", async (_, entry) => {
    await import(entry);
  });

  it("are all there", () => {
    expect(entries.length).toBeGreaterThan(15);
    expect(globalRegistry.getAll().length).toBeGreaterThan(50);
  });
});
