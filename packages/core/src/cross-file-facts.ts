/**
 * What the expansion of a file read in other files, and whether a program may
 * use facts from them (PEP-069).
 *
 * A check goes because a function in another file promises something, or a type
 * there has a `@refinement` tag; a call is an error because the function
 * requires something. Edit that file, and the output may have to change, though
 * TypeScript sees no reason to emit the reader again: neither a contract block
 * nor a JSDoc tag is part of a type. So every read of such a thing is recorded
 * here, and a host that keeps output from one program to the next expands the
 * reader again when what it read may say something else.
 *
 * Two hosts do: the pipeline, whose cached results name the files behind the
 * facts they used (`pipeline.ts`), and `typesugar watch` (`cross-file-emit.ts`).
 * They say so with {@link followCrossFileFacts}. Under one that hasn't (`tsc
 * --incremental` with ts-patch), a caller gets no facts from another file.
 *
 * Shape (CLAUDE.md "Resolving things a macro just generated"): a log, not a
 * lookup. Nothing decides what a name means from it. Each fact is still derived
 * from its declaration, and this keeps which declarations were read. It is per
 * `ts.Program`, in one store for every build of these packages: the contract
 * macros write it, the transformer reads it.
 */

import type * as ts from "typescript";
import { sharedAcrossBuilds } from "./shared-state.js";
import { resolveModuleFileName } from "./typeclass-ref.js";

/** What the expansion of one file read in others: the names of those files, unless a member says otherwise. */
export interface CrossFileReads {
  /** They say something the output, or an error, rests on. */
  readonly used: ReadonlySet<string>;
  /**
   * They declare something that was looked at, and only another declaration there
   * could matter: a called function without a `requires:`, one that never returns, or
   * an import or export that says which module a name can be imported from.
   */
  readonly seen: ReadonlySet<string>;
  /**
   * The modules of packages that were looked up by name ({@link packageModule}), whether the
   * program has them or not: an import in any file can bring one in.
   */
  readonly packages: ReadonlySet<string>;
  /**
   * The names, as in an import, that {@link packageModule} was asked for and that led nowhere:
   * such a package may be installed, or linked, later.
   */
  readonly missing: ReadonlySet<string>;
  /**
   * A macro changed the file, or reported something in it. That can rest on any type
   * the checker gave it, of anything the file imports, directly or not.
   */
  readonly isExpanded: boolean;
}

interface RecordedReads {
  readonly used: Set<string>;
  readonly seen: Set<string>;
  readonly packages: Set<string>;
  readonly missing: Set<string>;
  isExpanded: boolean;
}

interface CrossFileFacts {
  followed: boolean;
  /** The file being expanded. A program's files are expanded one at a time. */
  reader?: ts.SourceFile;
  readonly byReader: Map<string, RecordedReads>;
}

const byProgram = sharedAcrossBuilds("crossFileFacts@5", () => {
  return new WeakMap<ts.Program, CrossFileFacts>();
});

function factsOf(program: ts.Program): CrossFileFacts {
  let facts = byProgram.get(program);
  if (!facts) byProgram.set(program, (facts = { followed: false, byReader: new Map() }));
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

/** From here on, what is read in other files is read for the expansion of `reader`. */
export function startCrossFileReads(program: ts.Program, reader: ts.SourceFile): void {
  factsOf(program).reader = reader;
}

/**
 * Record that the file being expanded read `source`. "used": it rests on what
 * `source` says. "seen": only another declaration there could matter ({@link CrossFileReads.seen}).
 */
export function recordCrossFileRead(
  program: ts.Program,
  source: ts.SourceFile,
  as: "used" | "seen"
): void {
  const { reader } = factsOf(program);
  if (!reader || reader === source) return;
  readsOf(program, reader)[as].add(source.fileName);
}

/**
 * The module that `name`, a package or an entry of one, is for `from`, the file being expanded:
 * to read what it exports, though no import of `from` may lead there. Undefined if the program
 * doesn't have it.
 */
export function packageModule(
  program: ts.Program,
  name: string,
  from: ts.SourceFile
): ts.SourceFile | undefined {
  const resolved = resolveModuleFileName(program, name, from);
  const file = resolved === undefined ? undefined : program.getSourceFile(resolved);
  // What an installed package says changes only with what is installed, which is compared anyway.
  if (file && !isInstalled(file)) recordCrossFileRead(program, file, "used");
  const { reader } = factsOf(program);
  if (reader) {
    const reads = readsOf(program, reader);
    if (resolved === undefined) reads.missing.add(name);
    else reads.packages.add(file?.fileName ?? resolved);
  }
  return file;
}

const isInstalled = ({ fileName }: ts.SourceFile): boolean => fileName.includes("/node_modules/");

/** Record that a macro changed `file`, or reported something in it. */
export function recordExpanded(program: ts.Program, file: ts.SourceFile): void {
  readsOf(program, file).isExpanded = true;
}

function readsOf(program: ts.Program, { fileName }: ts.SourceFile): RecordedReads {
  const { byReader } = factsOf(program);
  let reads = byReader.get(fileName);
  if (!reads) {
    reads = {
      used: new Set(),
      seen: new Set(),
      packages: new Set(),
      missing: new Set(),
      isExpanded: false,
    };
    byReader.set(fileName, reads);
  }
  return reads;
}

/** What the expansion of `file` read in other files, or undefined if nothing. */
export function crossFileReadsOf(
  program: ts.Program,
  file: ts.SourceFile
): CrossFileReads | undefined {
  return byProgram.get(program)?.byReader.get(file.fileName);
}
