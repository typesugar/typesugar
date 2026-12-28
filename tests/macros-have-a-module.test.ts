/**
 * Every macro entry of typesugar's packages loads: the registry refuses a
 * macro that doesn't say its `module` (TS9707), and that stops the entry.
 *
 * And every macro whose function only works when it is expanded says so
 * (`mustExpand`), so that using it as a value is an error (TS9236).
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

/** The file that `import module` runs. */
function runtimeOf(module: string): string {
  const dir = path.join(packages, module.replace("@typesugar/", ""));
  const { exports } = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf-8"));
  return path.join(dir, exports["."].import.default);
}

/** The macros that can also be used as a value: the function does the same job when it runs. */
const WORK_AT_RUN_TIME = [
  "@typesugar/contracts ensures",
  "@typesugar/contracts laws",
  "@typesugar/contracts old",
  "@typesugar/contracts requires",
  "@typesugar/core config.when",
  "@typesugar/core debugOnly",
  "@typesugar/core invariant",
  "@typesugar/core unreachable",
  "@typesugar/fusion fused",
  "@typesugar/graph stateMachine",
  "@typesugar/parser grammar",
  "@typesugar/sql sql",
  "@typesugar/sql sql$",
  "@typesugar/testing assert",
  "@typesugar/testing assertSnapshot",
  "@typesugar/testing assertType",
  "@typesugar/testing forAll",
  "@typesugar/testing testCases",
  "@typesugar/testing typeAssert",
  "@typesugar/type-system newtypeCtor",
  "@typesugar/type-system opaqueModule",
  "@typesugar/type-system packExists",
  "@typesugar/type-system unsafeRefine",
  "@typesugar/type-system unwrap",
  "@typesugar/type-system useExists",
  "@typesugar/type-system wrap",
  "@typesugar/units units",
  "typesugar compose",
  "typesugar pipe",
];

describe("the macros of typesugar's packages", () => {
  it.each(entries)("%s's load", async (_, entry) => {
    await import(entry);
  });

  it("are all there", () => {
    expect(entries.length).toBeGreaterThan(15);
    expect(globalRegistry.getAll().length).toBeGreaterThan(50);
  });

  it("say so if their function has to be expanded", async () => {
    const usable: string[] = [];
    for (const macro of globalRegistry.getAll()) {
      const { kind, module, name, exportName, mustExpand } = macro;
      if (kind === "derive" || kind === "labeled-block" || kind === "type" || mustExpand) continue;
      if (kind === "attribute" && macro.form === "retired") continue; // works nowhere
      let exported: any = await import(runtimeOf(module));
      for (const part of (exportName ?? name).split(".")) exported = exported?.[part];
      // One that is only a tag, as `@codec`, has no function.
      if (typeof exported === "function") usable.push(`${module} ${exportName ?? name}`);
    }
    expect(
      [...new Set(usable)].sort(),
      "does it do the macro's job when it runs? Then add it here. If not, its macro needs `mustExpand: true`"
    ).toEqual(WORK_AT_RUN_TIME);
  });
});
