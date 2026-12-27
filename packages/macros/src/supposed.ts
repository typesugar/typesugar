/**
 * A lookup asked as if the file had another line: a message only gives a line
 * to write when this says that it does what the message promises (`advice.ts`).
 *
 * `InstanceScanner` and the import map read what is supposed, so every lookup
 * sees the line as it would read it. What they keep by program is kept by
 * {@link keptBy} instead, so no answer outlives the supposition.
 */

import * as ts from "typescript";
import { sharedAcrossBuilds } from "@typesugar/core";
import type { ScannedInstance } from "./instance-scanner.js";

/** An instance that the file would import by name. */
export interface ImportedName {
  /** What the file calls it. */
  readonly name: string;
  readonly module: string;
  /** `import name from`. */
  readonly isDefault?: boolean;
}

export interface Supposed {
  /** The file with the line. */
  readonly file: ts.SourceFile;
  /** A constant that it declares, with a tag. */
  readonly declares?: ScannedInstance;
  readonly imports?: readonly ImportedName[];
  /** A constant that has the `@impl` tag, in any file, or that has none. */
  readonly tag?: { readonly on: ts.Node; readonly isThere: boolean };
}

/** Shared by the two builds of this package: a derive's strategies can be the other one's (F20). */
const state = sharedAcrossBuilds("supposed@1", () => ({
  now: undefined as Supposed | undefined,
}));

/** Runs `ask` as if `line` had been followed. */
export function supposing<T>(line: Supposed, ask: () => T): T {
  const outer = state.now;
  state.now = line;
  try {
    return ask();
  } finally {
    state.now = outer;
  }
}

export function supposed(): Supposed | undefined {
  return state.now;
}

/** What the answers of a lookup are kept by: the program, or what is supposed of it. */
export function keptBy(program: ts.Program): object {
  return state.now ?? program;
}
