/**
 * Which files are checked in a program that has what the derives make (`checkSource` in
 * strict-check.ts), since the source as written lacks it.
 */

import * as ts from "typescript";
import * as path from "path";
import { fileImportsOf, isProjectSource } from "@typesugar/core";
import { usesDerivedValue } from "@typesugar/macros";

/**
 * The files (absolute paths) whose errors TypeScript can't tell from the source as written: those
 * that use a value which a derive makes, `Point.Eq` or the constructor `Circle`, of this file or
 * another, and all that import such a file, directly or through others. What it exports can have a
 * type made from that value: `export const origin = () => Point(0, 0)`.
 *
 * All files, if one of these declares something that others see without an import.
 */
export function filesWithDerivedValues(program: ts.Program): ReadonlySet<string> {
  const { files, whoSee } = fileImportsOf(program);
  const project = files.filter((file) => isOfProject(program, file));
  const found = whoSee(project.filter((file) => usesDerivedValue(program, file)));
  return new Set(project.filter((f) => found.has(f)).map((f) => path.resolve(f.fileName)));
}

/** Is `file` one of the project's own: also a `.d.ts`, which can import and declare what others use? */
function isOfProject(program: ts.Program, file: ts.SourceFile): boolean {
  if (isProjectSource(program, file)) return true;
  return file.isDeclarationFile && !program.isSourceFileFromExternalLibrary(file);
}
