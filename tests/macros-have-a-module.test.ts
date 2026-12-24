/**
 * Every macro that typesugar's packages register says its `module`: without
 * one, only its name identifies it (TS9707, which other packages get too).
 */

import * as fs from "fs";
import * as path from "path";
import { expect, it } from "vitest";
import { globalRegistry } from "@typesugar/core";

const packages = path.join(__dirname, "../packages");

/** The files that the packages' `typesugar.macros` name, as `import` finds them. */
function macroEntries(): string[] {
  return fs.readdirSync(packages).flatMap((name) => {
    const dir = path.join(packages, name);
    const file = path.join(dir, "package.json");
    if (!fs.existsSync(file)) return [];
    const { typesugar, exports } = JSON.parse(fs.readFileSync(file, "utf-8"));
    // A facade names another package, which is in the list itself.
    if (!typesugar?.macros?.startsWith(".")) return [];
    const entry = exports[typesugar.macros];
    return [path.join(dir, entry.import?.default ?? entry)];
  });
}

it("every macro of typesugar's packages has a module", async () => {
  const entries = macroEntries();
  expect(entries.length).toBeGreaterThan(15);
  for (const entry of entries) await import(entry);
  const macros = globalRegistry.getAll();
  expect(macros.length).toBeGreaterThan(50);
  // A labeled block has a `syntaxModule` instead.
  const without = macros.filter((m) => m.module === undefined && m.kind !== "labeled-block");
  expect(without.map((m) => `${m.kind} ${m.name}`)).toEqual([]);
});
