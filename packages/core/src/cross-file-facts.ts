/**
 * Which files were expanded with facts from another file, and whether a program
 * may do that (PEP-069 Wave 4).
 *
 * A check goes because a function in another file promises something. Edit that
 * file, and the check may have to come back, though TypeScript sees no reason to
 * emit the caller again: an `ensures:` block is not part of a function's type.
 * So a host that keeps output from one program to the next must expand such a
 * file again when anything it was made from has changed, and says that it does
 * with {@link followCrossFileFacts}. Under one that hasn't said so (`tsc
 * --incremental` with ts-patch), a file is expanded without these facts.
 *
 * The record is per `ts.Program`, in one store for every build of these
 * packages: the contract macros write it, the transformer reads it.
 */

import type * as ts from "typescript";
import { sharedAcrossBuilds } from "./shared-state.js";

interface CrossFileFacts {
  followed: boolean;
  /** By name of the expanded file: is one of the files its facts came from a declaration file? */
  readonly users: Map<string, { fromDeclarations: boolean }>;
}

const byProgram = sharedAcrossBuilds("crossFileFacts@1", () => {
  return new WeakMap<ts.Program, CrossFileFacts>();
});

function factsOf(program: ts.Program): CrossFileFacts {
  let facts = byProgram.get(program);
  if (!facts) byProgram.set(program, (facts = { followed: false, users: new Map() }));
  return facts;
}

/** The host of `program` expands a file again when a file its facts came from has changed. */
export function followCrossFileFacts(program: ts.Program): void {
  factsOf(program).followed = true;
}

/** May a file of `program` be expanded with facts from another? */
export function canUseCrossFileFacts(program: ts.Program): boolean {
  // `tsc --build` sets `tscBuild`, which the types leave out, and always
  // keeps a record of what it emitted.
  const options: ts.CompilerOptions & { tscBuild?: unknown } = program.getCompilerOptions();
  const keepsOutput =
    options.incremental || options.composite || options.watch || options.tscBuild || false;
  return !keepsOutput || factsOf(program).followed;
}

/** `user` is being expanded with a fact that `source` states. */
export function recordCrossFileFact(
  program: ts.Program,
  user: ts.SourceFile,
  source: ts.SourceFile
): void {
  if (user === source) return;
  const { users } = factsOf(program);
  const known = users.get(user.fileName);
  const fromDeclarations = source.isDeclarationFile || known?.fromDeclarations === true;
  users.set(user.fileName, { fromDeclarations });
}

/** What `file` was expanded with from other files; undefined for nothing. */
export function crossFileFactsUsedIn(
  program: ts.Program,
  file: ts.SourceFile
): { readonly fromDeclarations: boolean } | undefined {
  return byProgram.get(program)?.users.get(file.fileName);
}
