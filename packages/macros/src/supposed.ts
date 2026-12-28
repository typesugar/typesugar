/**
 * A lookup asked as if the file were different. With another line: a message only
 * gives a line to write when this says that it does what the message promises
 * (`advice.ts`). Or with no value that lacks a tag ({@link withoutTags}).
 *
 * `InstanceScanner` and the import map read what is supposed, so every lookup
 * sees the line as it would read it. What they keep by program is kept by
 * {@link keptBy} instead, so no answer outlives the supposition.
 */

import * as ts from "typescript";
import { getOrCreateWeak, sharedAcrossBuilds } from "@typesugar/core";
import type { ScannedInstance } from "./instance-scanner.js";

/** An instance that the file would import by name. */
export interface ImportedName {
  /** What the file calls it. */
  readonly name: string;
  readonly module: string;
  /** `import name from`. */
  readonly isDefault?: boolean;
  /** `import type { name }`. */
  readonly typeOnly?: boolean;
}

export interface Supposed {
  /** The file with the line. */
  readonly file?: ts.SourceFile;
  /** A constant that it declares, with a tag. */
  readonly declares?: ScannedInstance;
  readonly imports?: readonly ImportedName[];
  /** A constant that has the `@impl` tag, in any file, or that has none. */
  readonly tag?: { readonly on: ts.Node; readonly isThere: boolean };
  /** A value needs no tag: {@link withoutTags}. */
  readonly withoutTags?: true;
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

const untagged = new WeakMap<object, Supposed>();

/**
 * Runs `ask` as typesugar 0.5 looked instances up: a type annotation is enough
 * for one. To say what lacks a tag, and for TS9054. What is supposed already stays so.
 */
export function withoutTags<T>(program: ts.Program, ask: () => T): T {
  if (!isTagNeeded()) return ask();
  // One for each program, or for what is supposed of it, so that its answers are found again.
  const kept = keptBy(program);
  const make = (): Supposed => ({ ...state.now, withoutTags: true });
  return supposing(getOrCreateWeak(untagged, kept, make), ask);
}

/** False in {@link withoutTags}. */
export function isTagNeeded(): boolean {
  return !state.now?.withoutTags;
}

/** What the answers of a lookup are kept by: the program, or what is supposed of it. */
export function keptBy(program: ts.Program): object {
  return state.now ?? program;
}
