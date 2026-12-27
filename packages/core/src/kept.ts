/**
 * What was found about one file of a program, for the program after an edit that the file can't
 * see (`typesugar watch`, a bundler's rebuild).
 *
 * This is not a registry: nothing is looked up that `find` couldn't find again. The key is a file
 * of the program and what is asked about it, and an answer only goes to the next program when
 * neither the file nor anything it imports, directly or not, is another.
 */

import type * as ts from "typescript";
import { sharedAcrossBuilds } from "./shared-state.js";

/**
 * Gives `find()`, or what it gave before an edit. `find` has to be about `fileName` and what that
 * file can see, and give nothing that belongs to a checker (types, symbols): the next program has
 * another. `what` tells apart what is found about a file.
 */
export type Keep = <T>(what: string, fileName: string, find: () => T) => T;

// Macros are loaded as CommonJS, and ask the core of that build.
const keepers = sharedAcrossBuilds(
  "keepers@1",
  () => new WeakMap<ts.Program, { keep: Keep; sees: Sees }>()
);

/** Is `to` a file that `from` names, so that nothing about `from` is kept once `to` is another? */
export type Sees = (from: ts.SourceFile, to: ts.SourceFile) => boolean;

/** For who makes programs one after another, and knows which files an edit changes something for. */
export function registerKeep(program: ts.Program, keep: Keep, sees: Sees): void {
  keepers.set(program, { keep, sees });
}

/** What a program that nobody keeps anything for has. */
const findAgain: Keep = (_what, _fileName, find) => find();

export const keepFor = (program: ts.Program | undefined): Keep =>
  (program && keepers.get(program)?.keep) ?? findAgain;

/** The last thing noted under a name about a file. For who finds it out over several steps. */
export interface Noted<T> {
  last?: T;
}

/**
 * As {@link keepFor}, for an answer that isn't there when it is asked for: the finder writes it to
 * `last` when it is. For a program that nothing is kept for, that is lost, and found again.
 */
export const notedFor =
  <T>(program: ts.Program | undefined) =>
  (what: string, fileName: string): Noted<T> =>
    keepFor(program)(what, fileName, () => ({}));

/** For an answer that rests on `to` by what a comment in `from` says. */
export const isSeenBy = (program: ts.Program, from: ts.SourceFile, to: ts.SourceFile): boolean =>
  from === to || (keepers.get(program)?.sees(from, to) ?? false);
