/**
 * Which files are checked in a program that has what the derives make (`checkSource` in
 * strict-check.ts), since the source as written lacks it.
 */

import * as ts from "typescript";
import * as path from "path";
import { isProjectSource } from "@typesugar/core";
import type { HiddenDiagnostic } from "@typesugar/transformer-core";
import { namesOfDerivedValues, usesDerivedValue } from "@typesugar/macros";

/** "Module has no exported member", which hides the import of a constructor that a derive makes. */
const NOT_EXPORTED: ReadonlySet<number> = new Set([2305, 2614, 2724]);

/**
 * The files (absolute paths) whose errors TypeScript can't tell from the source as written: those
 * that use a value which a derive makes, `Point.Eq` or the constructor `Circle`, of this file or
 * another, and all that import such a file, directly or through others. What it exports can have a
 * type made from that value: `export const origin = () => Point(0, 0)`.
 *
 * All files, if one of these declares something that others see without an import.
 */
export function filesWithDerivedValues(
  suppressed: readonly HiddenDiagnostic[],
  program: ts.Program
): ReadonlySet<string> {
  const names = namesOfDerivedValues(program);
  if (names.size === 0) return new Set();
  const checker = program.getTypeChecker();
  const project = program.getSourceFiles().filter((file) => isProjectSource(program, file));
  const importing = new Set(
    suppressed
      .filter(({ rule, diagnostic: { code } }) => {
        return rule === "DerivedDeclarationReference" && NOT_EXPORTED.has(code);
      })
      .map(({ diagnostic }) => diagnostic.file)
  );
  const found = new Set(
    project.filter((file) => importing.has(file) || usesDerivedValue(checker, file, names))
  );
  if (found.size === 0) return new Set();
  const importers = importersOf(checker, project);
  // Those added on the way are looked at as well.
  for (const file of found) {
    for (const importer of importers.get(file) ?? []) found.add(importer);
  }
  const files = [...found].some(declaresForOthers) ? project : [...found];
  return new Set(files.map((file) => path.resolve(file.fileName)));
}

/** Is there something in `file` for files that don't import it: a script, or a `declare global`? */
function declaresForOthers(file: ts.SourceFile): boolean {
  if (!ts.isExternalModule(file)) return true;
  return file.statements.some(
    (s) =>
      ts.isModuleDeclaration(s) &&
      // `declare module "./shapes.js"` too
      (ts.isStringLiteral(s.name) || (s.flags & ts.NodeFlags.GlobalAugmentation) !== 0)
  );
}

/** Of each file, those of `files` that import or export from it. */
function importersOf(
  checker: ts.TypeChecker,
  files: readonly ts.SourceFile[]
): Map<ts.SourceFile, Set<ts.SourceFile>> {
  const importers = new Map<ts.SourceFile, Set<ts.SourceFile>>();
  for (const file of files) {
    for (const specifier of specifiersIn(file)) {
      for (const module of modulesOf(checker, specifier)) {
        const known = importers.get(module);
        if (known) known.add(file);
        else importers.set(module, new Set([file]));
      }
    }
  }
  return importers;
}

/** The module names in `file`, as the program collected them: that of `import("./a.js")` too. */
function specifiersIn(file: ts.SourceFile): readonly ts.StringLiteralLike[] {
  return (file as { imports?: readonly ts.StringLiteralLike[] }).imports ?? [];
}

function modulesOf(checker: ts.TypeChecker, specifier: ts.Expression): ts.SourceFile[] {
  return (checker.getSymbolAtLocation(specifier)?.declarations ?? []).filter(ts.isSourceFile);
}
