/**
 * The instances that typesugar wrote into calls, in the text that a program was made from
 * (transformer-core's function-calls.ts), for the lookup of instances: that has to answer as for the
 * user's own text. The rest of what is written is in transformer-core's written-calls.ts, and the
 * imports for it are told from the user's by `writtenImportsOf` of `@typesugar/core`.
 *
 * Known in every round of function-calls.ts, and kept by SourceFile, as `watch` and the editor go on
 * with those of an earlier program.
 */

import * as ts from "typescript";

/** How many arguments of a call are such instances, by where the function's name starts. */
type InstanceCounts = ReadonlyMap<number, number>;

const added = new WeakMap<ts.SourceFile, InstanceCounts>();

export function recordAddedInstances(file: ts.SourceFile, counts: InstanceCounts): void {
  added.set(file, counts);
}

/** For `to`, which has the text of `from` and more in it: `placeOf` says where a place of `from` is there. */
export function moveAddedInstances(
  from: ts.SourceFile,
  to: ts.SourceFile,
  placeOf: (start: number) => number
): void {
  const counts = [...(added.get(from) ?? [])];
  recordAddedInstances(to, new Map(counts.map(([start, count]) => [placeOf(start), count])));
}

/** How many of the arguments of a call are instances that typesugar wrote. */
export function addedInstances(file: ts.SourceFile, name: ts.Identifier): number {
  return added.get(file)?.get(name.getStart(file)) ?? 0;
}
