#!/usr/bin/env tsx
/**
 * How many types TypeScript makes for each encoding of a type constructor. See the README.
 *
 * Usage: pnpm tsx tests/benchmarks/hkt-perf/measure.ts
 */
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const tsc = join(here, "../../../node_modules/.bin/tsc");

for (const encoding of ["preprocessed", "typesugar-encoding", "effect-encoding"]) {
  const args = ["--noEmit", "--extendedDiagnostics", "-p", join(here, encoding)];
  // Throws on a type error: a program that isn't checked to the end can't be compared.
  const output = execFileSync(tsc, args, { encoding: "utf8" });
  const [types, instantiations] = ["Types", "Instantiations"].map((name) =>
    Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(output)![1]).toLocaleString("en")
  );
  console.log(`${encoding}: ${types} types, ${instantiations} instantiations`);
}
