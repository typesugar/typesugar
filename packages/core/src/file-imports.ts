/**
 * Which files of a program import which others, as far as a file can get hold of a declaration: by an
 * import, and from a file that declares something for all. For what a rebuild has to look at again,
 * which is more (references, what a comment names), there is `ModuleGraph` in the transformer.
 */

import * as ts from "typescript";
import { addToList } from "./lists.js";
import { collectedFrom, fileImported } from "./program-internals.js";
import { declaresForOthers } from "./project-source.js";
import { getOrCreateWeak } from "./weak-cache.js";

type Files = readonly ts.SourceFile[];

export interface FileImports {
  /** The files of the program, without TypeScript's own. */
  readonly files: Files;
  /** Those that declare something for every other one. */
  readonly globals: Files;
  readonly importsOf: (file: ts.SourceFile) => Files;
  /** `start`, and all that import one of them, also through others. */
  readonly whoSee: (start: Files) => ReadonlySet<ts.SourceFile>;
}

const known = new WeakMap<ts.Program, FileImports>();

export function fileImportsOf(program: ts.Program): FileImports {
  return getOrCreateWeak(known, program, () => findImports(program));
}

function findImports(program: ts.Program): FileImports {
  const files = program.getSourceFiles().filter((f) => !program.isSourceFileDefaultLibrary(f));
  const globals = files.filter(declaresForOthers);
  const imports = new Map<ts.SourceFile, ts.SourceFile[]>();
  const importers = new Map<ts.SourceFile, ts.SourceFile[]>();
  for (const file of files) {
    for (const specifier of collectedFrom(file).imports ?? []) {
      const imported = fileImported(program, file, specifier);
      if (!imported) continue;
      addToList(imports, file, imported);
      addToList(importers, imported, file);
    }
  }
  const whoSee = (start: Files) => {
    const found = new Set(start);
    // A set also gives what is added while it is gone through.
    for (const file of found) {
      if (globals.includes(file)) return new Set(files);
      importers.get(file)?.forEach((importer) => found.add(importer));
    }
    return found;
  };
  return { files, globals, importsOf: (file) => imports.get(file) ?? [], whoSee };
}
