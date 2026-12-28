/**
 * Which files of a program can have a function with an implicit parameter. Whether a parameter is one
 * is a question to the checker about its type, for which a declaration file has to be parsed, and a
 * program has hundreds of those.
 *
 * It goes by imports: a file that has `implicit` or `Implicit` under another name gets it from one
 * that names it, also through others, or from one that declares globals.
 */

import * as ts from "typescript";
import { declaringFileOf, fileImportsOf, getOrCreateWeak } from "@typesugar/core";

const known = new WeakMap<ts.Program, ReadonlySet<ts.SourceFile>>();

/** Can `file` have a function with an implicit parameter? */
export function mayDeclareImplicits(program: ts.Program, file: ts.SourceFile): boolean {
  const { files, whoSee } = fileImportsOf(program);
  return getOrCreateWeak(known, program, () => whoSee(files.filter(namesImplicit))).has(file);
}

/** Can the function with `signature` have one? Ask this before reading its declaration: that parses the file. */
export function mayTakeImplicits(program: ts.Program, signature: ts.Signature): boolean {
  const file = declaringFileOf(signature);
  return !file || mayDeclareImplicits(program, file);
}

const naming = new WeakMap<ts.SourceFile, boolean>();

/** A declaration file has no defaults, so there it is the type, or `implicit` exported again. */
const namesImplicit = (file: ts.SourceFile): boolean =>
  getOrCreateWeak(naming, file, () =>
    (file.isDeclarationFile ? /\bImplicit\b|\bimplicit as\b/ : /\b[Ii]mplicit\b/).test(file.text)
  );
