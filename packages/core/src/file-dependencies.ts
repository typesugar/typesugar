/**
 * What a macro read while expanding, apart from the program (PEP-067 Wave 1, PEP-075).
 *
 * A macro that reads a file other than TypeScript source (`includeStr`, a
 * comptime `fs.readFile`, a schema provider's schema) makes the expansion
 * depend on that file. The host records the reads made during one file's
 * transform and adds them to that file's dependencies, so the pipeline cache,
 * the bundler's watch list and the language service all re-expand the file
 * when the read file changes.
 *
 * Some reads aren't of a file's text: whether a file is there, what a folder
 * holds, an environment variable. Their answers are recorded, and a kept
 * expansion is used again only while they are the same ({@link answerNow}).
 * One that can't be asked again, such as the time, is recorded as such
 * ({@link recordNotCacheable}), and the expansion isn't kept.
 *
 * This is live state read within the same pass (the safe shape in CLAUDE.md's
 * "Resolving things a macro just generated"): a read is recorded as it happens,
 * not found later by scanning source.
 *
 * Expansion is synchronous, so "the transform in progress" is well defined:
 * `collectFileDependencies` installs a record for the duration of its callback
 * and restores the previous one afterwards (a nested transform, such as the
 * pipeline's out-of-project pipeline, collects into its own).
 */

import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import type * as ts from "typescript";
import { hashFileOnDisk } from "./file-hash.js";

/**
 * The collecting record lives on globalThis, as `globalRegistry` does, so the
 * ESM and CJS copies of @typesugar/core (the transformer and a macro package
 * loaded through `createRequire`) record into the same one.
 */
const CURRENT_KEY = Symbol.for("typesugar.fileDependencies.current");
const state = globalThis as { [CURRENT_KEY]?: Collecting };

/** Questions about the world that can be asked again, by another process. */
const QUESTIONS = {
  /** Is there a file or folder of this name? */
  exists: (file: string) => fs.existsSync(file),
  /** What is in this folder, and what kind of thing is each? */
  list: (folder: string) =>
    fs
      .readdirSync(folder, { withFileTypes: true })
      .map((d) => [d.name, d.isFile(), d.isDirectory(), d.isSymbolicLink()]),
  /** The file's size, mode and times, without when it was last read. */
  stat: (file: string) => {
    const { size, mode, mtimeMs, ctimeMs, birthtimeMs } = fs.statSync(file);
    return [size, mode, mtimeMs, ctimeMs, birthtimeMs];
  },
  /** The file's bytes, for one that isn't a dependency to watch. */
  bytes: (file: string) => hashFileOnDisk(file),
  env: (name: string) => process.env[name],
  /** The names of all environment variables. */
  envNames: () => Object.keys(process.env),
} satisfies Record<string, (name: string) => unknown>;

export type Question = keyof typeof QUESTIONS;

/** What was asked, and the hash of the answer: an environment variable can be a secret. */
export type RecordedAnswer = readonly [question: Question, name: string, answer: string];

/** The hash of the answer to `question` about `name` now. A failure is an answer too. */
export function answerNow(question: Question, name: string): string {
  let answer: unknown;
  try {
    answer = QUESTIONS[question](name) ?? null;
  } catch (error) {
    answer = { failed: (error as { code?: unknown }).code ?? String(error) };
  }
  return crypto.createHash("sha256").update(JSON.stringify(answer)).digest("hex").slice(0, 16);
}

/** An import: the file it is in, its specifier, the file it leads to, if any, and its module format. */
export type ResolvedImport = readonly [
  file: string,
  specifier: string,
  leadsTo: string | null,
  mode: ts.ResolutionMode,
];

/** What the macros read during one transform. */
export interface ExpansionReads {
  /** Files whose text or bytes were read. */
  readonly files: Set<string>;
  readonly answers: readonly RecordedAnswer[];
  /** Imports that weren't written, and that something was decided by. */
  readonly imports: readonly ResolvedImport[];
  /** Every file of the project was looked at, such as for a list of its modules. */
  readonly ofWholeProject: boolean;
  /** What each of them imports from a package or a declaration file was looked at. */
  readonly ofProjectImports: boolean;
  /** What was read that can't be asked again, if anything. */
  readonly notCacheable: readonly string[];
}

interface Collecting {
  readonly files: Set<string>;
  readonly onFirstRead?: (absolutePath: string) => void;
  // Optional: an older copy of this package may have made the record.
  readonly answers?: Map<string, RecordedAnswer>;
  readonly notCacheable?: Set<string>;
  readonly imports?: Map<string, ResolvedImport>;
  ofWholeProject?: boolean;
  ofProjectImports?: boolean;
}

/**
 * Record that the expansion in progress reads `absolutePath`. Call it before
 * the read, so that a host which notes the file's state here (`onFirstRead`)
 * notes no newer one than the macro saw. Does nothing when no host is
 * collecting (a direct `ts.transform` with no pipeline).
 */
export function recordFileDependency(absolutePath: string): void {
  const current = state[CURRENT_KEY];
  const file = path.normalize(absolutePath);
  if (!current || current.files.has(file)) return;
  current.files.add(file);
  current.onFirstRead?.(file);
}

/**
 * Record that the expansion in progress asks `question` about `name`: an
 * absolute path, or an environment variable. Call it before asking, so that no
 * newer answer is recorded than the macro saw.
 */
export function recordAnswer(question: Question, name: string): void {
  const answers = state[CURRENT_KEY]?.answers;
  const key = `${question} ${name}`;
  if (!answers || answers.has(key)) return;
  answers.set(key, [question, name, answerNow(question, name)]);
}

/** Record that the expansion in progress asks where an import that `file` may not have leads to. */
export function recordImport(
  file: string,
  specifier: string,
  leadsTo: string | undefined,
  mode: ts.ResolutionMode
): void {
  const to = leadsTo === undefined ? null : path.normalize(leadsTo);
  state[CURRENT_KEY]?.imports?.set(`${mode} ${specifier} ${file}`, [file, specifier, to, mode]);
}

/**
 * Record that the expansion in progress looks at every file of the project. "imports": only at
 * which files there are, and what each imports from a package or a declaration file.
 */
export function recordProjectRead(of: "texts" | "imports" = "texts"): void {
  const current = state[CURRENT_KEY];
  if (!current) return;
  if (of === "imports") current.ofProjectImports = true;
  else current.ofWholeProject = true;
}

/**
 * Record that the expansion in progress rests on something that can't be asked
 * again, so that it isn't kept.
 * @param reason - what it is, for the verbose log: "the time"
 */
export function recordNotCacheable(reason: string): void {
  state[CURRENT_KEY]?.notCacheable?.add(reason);
}

/**
 * Run `fn` and return what macros recorded as read while it ran.
 * `onFirstRead` is called for each file as it is first recorded.
 */
export function collectFileDependencies<T>(
  fn: () => T,
  onFirstRead?: (absolutePath: string) => void
): ExpansionReads & { result: T } {
  const previous = state[CURRENT_KEY];
  const answers = new Map<string, RecordedAnswer>();
  const notCacheable = new Set<string>();
  const imports = new Map<string, ResolvedImport>();
  const current: Collecting = { files: new Set(), onFirstRead, answers, notCacheable, imports };
  state[CURRENT_KEY] = current;
  try {
    const result = fn();
    return {
      result,
      files: current.files,
      answers: [...answers.values()],
      imports: [...imports.values()],
      ofWholeProject: !!current.ofWholeProject,
      ofProjectImports: !!current.ofProjectImports,
      notCacheable: [...notCacheable],
    };
  } finally {
    state[CURRENT_KEY] = previous;
  }
}
