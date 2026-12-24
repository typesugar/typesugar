/**
 * Which directories a macro may read files from.
 *
 * The checks are lexical: symlinks are not resolved (see F2 in
 * docs/SECURITY-REVIEW.md).
 */

import * as path from "path";
import type * as ts from "typescript";

/** `target` is `root` itself or lies beneath it (no string-prefix tricks). */
export function isWithinDirectory(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
}

/** A filesystem root ("/", "C:\\") is never a meaningful project root. */
function isFilesystemRoot(dir: string): boolean {
  return dir === "" || path.parse(dir).root === dir;
}

/**
 * Directories that count as "the project": the directory of the tsconfig the
 * program was built from, and the program's current directory. Either may be
 * missing or meaningless (single-file transforms use cwd "/"), in which case
 * the source file's own directory is the only root.
 */
export function projectRoots(program: ts.Program, sourceDir: string): string[] {
  const roots: string[] = [];
  const configFilePath = program.getCompilerOptions().configFilePath;
  if (typeof configFilePath === "string" && configFilePath) {
    roots.push(path.normalize(path.dirname(path.resolve(configFilePath))));
  }
  const cwd = path.normalize(program.getCurrentDirectory());
  if (!isFilesystemRoot(cwd)) roots.push(cwd);
  const usable = roots.filter((r) => !isFilesystemRoot(r));
  return usable.length > 0 ? usable : [path.normalize(sourceDir)];
}
