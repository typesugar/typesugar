/**
 * Which files of a program can have a function with an implicit parameter. Whether a parameter is one
 * is a question to the checker about its type, for which a declaration file has to be parsed, and a
 * program has hundreds of those.
 *
 * It goes by imports: a file that has `implicit` or `Implicit` under another name gets it from one
 * that names it, also through others. Not followed yet: a global alias of the type, which
 * another file has without an import (`declare global { type Given<T> = Implicit<T> }`). A call of
 * such a function gets no instance, and nothing says so.
 */

import * as ts from "typescript";
import { addToList, collectedFrom, fileImported, getOrCreateWeak } from "@typesugar/core";

type Files = ReadonlySet<ts.SourceFile>;

const known = new WeakMap<ts.Program, Files>();

/** Can `file` have a function with an implicit parameter? */
export function mayDeclareImplicits(program: ts.Program, file: ts.SourceFile): boolean {
  return getOrCreateWeak(known, program, () => findFiles(program)).has(file);
}

function findFiles(program: ts.Program): Files {
  const importers = new Map<ts.SourceFile, ts.SourceFile[]>();
  const found = new Set<ts.SourceFile>();
  for (const file of program.getSourceFiles()) {
    if (program.isSourceFileDefaultLibrary(file)) continue;
    if (namesImplicit(file)) found.add(file);
    for (const specifier of collectedFrom(file).imports ?? []) {
      const imported = fileImported(program, file, specifier);
      if (imported) addToList(importers, imported, file);
    }
  }
  // A set also gives what is added while it is gone through.
  for (const file of found) importers.get(file)?.forEach((importer) => found.add(importer));
  return found;
}

const naming = new WeakMap<ts.SourceFile, boolean>();

/** A declaration file has no defaults, so there it is the type, or `implicit` exported again. */
const namesImplicit = (file: ts.SourceFile): boolean =>
  getOrCreateWeak(naming, file, () =>
    (file.isDeclarationFile ? /\bImplicit\b|\bimplicit as\b/ : /\b[Ii]mplicit\b/).test(file.text)
  );
