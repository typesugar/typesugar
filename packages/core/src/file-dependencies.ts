/**
 * Files a macro read while expanding (PEP-067 Wave 1).
 *
 * A macro that reads a file other than TypeScript source (`includeStr`, a
 * comptime `fs.readFile`, a schema provider's schema) makes the expansion
 * depend on that file. The host records the reads made during one file's
 * transform and adds them to that file's dependencies, so the pipeline cache,
 * the bundler's watch list and the language service all re-expand the file
 * when the read file changes.
 *
 * This is live state read within the same pass (the safe shape in CLAUDE.md's
 * "Resolving things a macro just generated"): a read is recorded as it happens,
 * not found later by scanning source.
 *
 * Expansion is synchronous, so "the transform in progress" is well defined:
 * `collectFileDependencies` installs a set for the duration of its callback
 * and restores the previous one afterwards (a nested transform, such as the
 * pipeline's out-of-project pipeline, collects into its own set).
 */

import * as path from "path";

/**
 * The collecting set lives on globalThis, as `globalRegistry` does, so the
 * ESM and CJS copies of @typesugar/core (the transformer and a macro package
 * loaded through `createRequire`) record into the same set.
 */
const CURRENT_KEY = Symbol.for("typesugar.fileDependencies.current");
const state = globalThis as { [CURRENT_KEY]?: Set<string> };

/**
 * Record that the expansion in progress read `absolutePath`. Does nothing
 * when no host is collecting (a direct `ts.transform` with no pipeline).
 */
export function recordFileDependency(absolutePath: string): void {
  state[CURRENT_KEY]?.add(path.normalize(absolutePath));
}

/**
 * Run `fn` and return the files that macros recorded as read while it ran.
 */
export function collectFileDependencies<T>(fn: () => T): { result: T; files: Set<string> } {
  const previous = state[CURRENT_KEY];
  const files = new Set<string>();
  state[CURRENT_KEY] = files;
  try {
    return { result: fn(), files };
  } finally {
    state[CURRENT_KEY] = previous;
  }
}
