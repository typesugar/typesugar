/**
 * What typesugar wrote in the text that a program was made from (transformer-core's
 * function-calls.ts), for the lookup of instances: that has to answer as for the user's own text.
 * The rest of what is written is in transformer-core's written-calls.ts.
 *
 * Known in every round of function-calls.ts, and kept by SourceFile, as `watch` and the editor go on
 * with those of an earlier program.
 */

import type * as ts from "typescript";

export interface AddedText {
  /** How many arguments of a call are instances (deciding-instances.ts), by where the function's name starts. */
  readonly instances: ReadonlyMap<number, number>;
  /** Where the imports are that a written call needs. */
  readonly imports?: ts.TextRange;
}

const added = new WeakMap<ts.SourceFile, AddedText>();

export function recordAddedText(file: ts.SourceFile, text: AddedText): void {
  added.set(file, text);
}

/** How many of the arguments of a call are instances that typesugar wrote. */
export function addedInstances(file: ts.SourceFile, name: ts.Identifier): number {
  return added.get(file)?.instances.get(name.getStart(file)) ?? 0;
}

/** Did typesugar write this import? It doesn't bring an instance nearer. */
export function isAddedImport(file: ts.SourceFile, node: ts.ImportDeclaration): boolean {
  const range = added.get(file)?.imports;
  return !!range && range.pos <= node.getStart(file) && node.end <= range.end;
}
