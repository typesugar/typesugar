/**
 * The `import "typesugar/required";` guard.
 *
 * A file that relies on macros is ordinary TypeScript, so a build that skips
 * the transformer compiles it and it misbehaves at run time. The guard makes
 * that build fail: the module it names has type declarations and no
 * JavaScript, so a bundler or Node can't resolve it. The transformer removes
 * the import, so it only survives in a file that was not transformed.
 *
 * A file is guarded when it has the import, or when it loads (at run time)
 * another source file of the project that is guarded: that file fails for it.
 * So the import is only needed at the leaves of the import graph.
 *
 * The guard is recognised by its module specifier, written in the file's own
 * import: no table, and nothing a macro generates, is involved. Everything
 * here reads the program's own (user-written) nodes.
 */

import * as ts from "typescript";
import { collectValueReferences, commentPlaceholderFor } from "./import-resolution.js";
import { isProjectSource, resolveModuleFileName } from "@typesugar/core";

/** The import to write in an application. */
export const REQUIRED_GUARD_MODULE = "typesugar/required";

/**
 * Every specifier of the guard. `@typesugar/core/required` is the same thing
 * for a package that can't depend on `typesugar`, such as `@typesugar/std`,
 * which `typesugar` itself depends on.
 */
const GUARD_MODULES: ReadonlySet<string> = new Set([
  REQUIRED_GUARD_MODULE,
  "@typesugar/core/required",
]);

/** The specifier of the guard that `sourceFile` can resolve, if any. */
export function resolvableGuardModule(
  program: ts.Program,
  sourceFile: ts.SourceFile
): string | undefined {
  return [...GUARD_MODULES].find((m) => resolveModuleFileName(program, m, sourceFile));
}

/** Does `sourceFile` have a guard import of its own? */
export function hasRequiredGuard(sourceFile: ts.SourceFile): boolean {
  return sourceFile.statements.some(isRequiredGuardImport);
}

/** Whether `specifier` names the guard module. */
export function isRequiredGuardModule(specifier: string): boolean {
  return GUARD_MODULES.has(specifier);
}

function isRequiredGuardImport(stmt: ts.Statement): stmt is ts.ImportDeclaration {
  return (
    ts.isImportDeclaration(stmt) &&
    stmt.importClause === undefined &&
    ts.isStringLiteral(stmt.moduleSpecifier) &&
    isRequiredGuardModule(stmt.moduleSpecifier.text)
  );
}

/**
 * `statements` without the guard import (its leading comments stay). When it
 * was the file's only module syntax, an `export {}` keeps the file a module.
 */
export function removeRequiredGuard(
  factory: ts.NodeFactory,
  statements: ts.Statement[]
): ts.Statement[] {
  if (!statements.some(isRequiredGuardImport)) return statements;
  const out = statements.map((stmt) =>
    isRequiredGuardImport(stmt) ? commentPlaceholderFor(factory, stmt) : stmt
  );
  if (!out.some(isModuleSyntax)) {
    out.push(
      factory.createExportDeclaration(undefined, false, factory.createNamedExports([]), undefined)
    );
  }
  return out;
}

function isModuleSyntax(stmt: ts.Statement): boolean {
  return (
    ts.isImportDeclaration(stmt) ||
    ts.isExportDeclaration(stmt) ||
    ts.isExportAssignment(stmt) ||
    (ts.isImportEqualsDeclaration(stmt) && ts.isExternalModuleReference(stmt.moduleReference)) ||
    (ts.canHaveModifiers(stmt) &&
      !!ts.getModifiers(stmt)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword))
  );
}

/**
 * Whether running `sourceFile` untransformed fails on a guard: its own, or
 * that of a project source file it loads, directly or not. Packages don't
 * count: what they publish is already transformed.
 */
export function isCoveredByRequiredGuard(sourceFile: ts.SourceFile, program: ts.Program): boolean {
  if (hasRequiredGuard(sourceFile)) return true;
  const file = program.getSourceFile(sourceFile.fileName);
  return file !== undefined && coveredFiles(program).has(file);
}

/** Per program, its covered files (a program's files and imports never change). */
const coveredByProgram = new WeakMap<ts.Program, ReadonlySet<ts.SourceFile>>();

/**
 * The guarded files of `program` and every file that loads one, found by
 * walking the import graph backwards from the guarded files, once.
 */
function coveredFiles(program: ts.Program): ReadonlySet<ts.SourceFile> {
  const cached = coveredByProgram.get(program);
  if (cached) return cached;
  const files = program.getSourceFiles().filter((f) => isProjectSource(program, f));
  const covered = new Set(files.filter(hasRequiredGuard));
  if (covered.size > 0) {
    const loadedBy = new Map<ts.SourceFile, ts.SourceFile[]>();
    for (const file of files) {
      for (const target of loadedFiles(file, program)) {
        if (!isProjectSource(program, target)) continue;
        const importers = loadedBy.get(target);
        if (importers) importers.push(file);
        else loadedBy.set(target, [file]);
      }
    }
    // A Set is iterated in insertion order, additions included.
    for (const file of covered) {
      for (const importer of loadedBy.get(file) ?? []) covered.add(importer);
    }
  }
  coveredByProgram.set(program, covered);
  return covered;
}

/** The files of the program that running `file` loads directly. */
function loadedFiles(file: ts.SourceFile, program: ts.Program): ts.SourceFile[] {
  const checker = program.getTypeChecker();
  const verbatim = !!program.getCompilerOptions().verbatimModuleSyntax;
  return loadedSpecifiers(file, verbatim).flatMap(
    // The program's own node, so the checker can be asked about it.
    (s) => checker.getSymbolAtLocation(s)?.declarations?.find(ts.isSourceFile) ?? []
  );
}

/**
 * Which of `uncovered` (program files reported by TS9705) to give the import,
 * so that every one of them is covered, with as few as possible: the leaves,
 * and one file of a cycle.
 */
export function filesToGuard(
  uncovered: ReadonlySet<ts.SourceFile>,
  program: ts.Program
): Set<ts.SourceFile> {
  const importers = new Map([...uncovered].map((f) => [f, [] as ts.SourceFile[]]));
  for (const file of uncovered) {
    for (const target of loadedFiles(file, program)) importers.get(target)?.push(file);
  }
  /** `file` and what loads it, directly or not, each after its own importers. */
  const loadersOf = (file: ts.SourceFile, seen: Set<ts.SourceFile>): ts.SourceFile[] => {
    const done: ts.SourceFile[] = [];
    if (seen.has(file)) return done;
    seen.add(file);
    const stack = [{ file, next: [...importers.get(file)!] }];
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      const importer = top.next.pop();
      if (!importer) {
        done.push(stack.pop()!.file);
      } else if (!seen.has(importer)) {
        seen.add(importer);
        stack.push({ file: importer, next: [...importers.get(importer)!] });
      }
    }
    return done;
  };
  // Last finished first: a file comes before the files that only load it, so
  // the first one not yet covered is a leaf, or in a cycle that loads no other.
  const visited = new Set<ts.SourceFile>();
  const order = [...uncovered].flatMap((f) => loadersOf(f, visited)).reverse();
  const chosen = new Set<ts.SourceFile>();
  const covered = new Set<ts.SourceFile>();
  for (const file of order) {
    if (loadersOf(file, covered).length > 0) chosen.add(file);
  }
  return chosen;
}

/**
 * Per file, its loaded specifiers: programs share unchanged files, so a watch
 * rebuild scans only the edited ones. One cache per `verbatimModuleSyntax`.
 */
const specifiersByFile = {
  verbatim: new WeakMap<ts.SourceFile, ts.Expression[]>(),
  elided: new WeakMap<ts.SourceFile, ts.Expression[]>(),
};

/** The module specifiers `file` loads when it runs, types-only ones left out. */
function loadedSpecifiers(file: ts.SourceFile, verbatim: boolean): ts.Expression[] {
  const cache = verbatim ? specifiersByFile.verbatim : specifiersByFile.elided;
  const cached = cache.get(file);
  if (cached) return cached;
  let valueNames: Set<string> | undefined;
  /** An import used only in types is dropped from the JavaScript. */
  const isUsed = (name: ts.Identifier): boolean => {
    if (verbatim) return true;
    valueNames ??= collectValueReferences(file.statements);
    return valueNames.has(name.text);
  };
  const specifiers: ts.Expression[] = [];
  for (const stmt of file.statements) {
    if (ts.isImportDeclaration(stmt)) {
      if (isLoadedImport(stmt.importClause, verbatim, isUsed))
        specifiers.push(stmt.moduleSpecifier);
    } else if (ts.isImportEqualsDeclaration(stmt)) {
      // `import l = require("./leaf")`
      if (
        !stmt.isTypeOnly &&
        ts.isExternalModuleReference(stmt.moduleReference) &&
        (isUsed(stmt.name) || !!ts.getModifiers(stmt)?.length)
      ) {
        specifiers.push(stmt.moduleReference.expression);
      }
    } else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier) {
      if (isLoadedExport(stmt, verbatim)) specifiers.push(stmt.moduleSpecifier);
    }
  }
  cache.set(file, specifiers);
  return specifiers;
}

function isLoadedImport(
  clause: ts.ImportClause | undefined,
  verbatim: boolean,
  isUsed: (name: ts.Identifier) => boolean
): boolean {
  if (!clause) return true;
  if (clause.isTypeOnly) return false;
  // `import { type T } from "m"` is kept as `import {} from "m"`.
  if (verbatim) return true;
  if (clause.name && isUsed(clause.name)) return true;
  const bindings = clause.namedBindings;
  if (!bindings) return false;
  if (ts.isNamespaceImport(bindings)) return isUsed(bindings.name);
  return bindings.elements.some((el) => !el.isTypeOnly && isUsed(el.name));
}

function isLoadedExport(stmt: ts.ExportDeclaration, verbatim: boolean): boolean {
  if (stmt.isTypeOnly) return false;
  const clause = stmt.exportClause;
  if (verbatim || !clause || ts.isNamespaceExport(clause)) return true;
  // `export { type T } from "m"` is dropped from the JavaScript.
  return clause.elements.some((el) => !el.isTypeOnly);
}
