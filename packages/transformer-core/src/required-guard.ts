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
  const start = program.getSourceFile(sourceFile.fileName) ?? sourceFile;
  const seen = new Set<ts.SourceFile>([start]);
  // A Set is iterated in insertion order, additions included.
  for (const file of seen) {
    if (file.statements.some(isRequiredGuardImport)) return true;
    for (const loaded of loadedSourceFiles(file, program)) seen.add(loaded);
  }
  return false;
}

/** The project source files `file` loads when it runs. */
function loadedSourceFiles(file: ts.SourceFile, program: ts.Program): ts.SourceFile[] {
  const checker = program.getTypeChecker();
  const verbatim = !!program.getCompilerOptions().verbatimModuleSyntax;
  let valueNames: Set<string> | undefined;
  /** An import used only in types is dropped from the JavaScript. */
  const isUsed = (name: ts.Identifier): boolean => {
    if (verbatim) return true;
    valueNames ??= collectValueReferences(file.statements);
    return valueNames.has(name.text);
  };
  const files: ts.SourceFile[] = [];
  for (const stmt of file.statements) {
    let specifier: ts.Expression | undefined;
    if (ts.isImportDeclaration(stmt)) {
      if (isLoadedImport(stmt.importClause, isUsed)) specifier = stmt.moduleSpecifier;
    } else if (ts.isExportDeclaration(stmt) && !stmt.isTypeOnly) {
      specifier = stmt.moduleSpecifier;
    }
    if (!specifier) continue;
    // The program's own node, so the checker can be asked about it.
    const target = checker.getSymbolAtLocation(specifier)?.declarations?.find(ts.isSourceFile);
    if (target && !target.isDeclarationFile && !program.isSourceFileFromExternalLibrary(target)) {
      files.push(target);
    }
  }
  return files;
}

function isLoadedImport(
  clause: ts.ImportClause | undefined,
  isUsed: (name: ts.Identifier) => boolean
): boolean {
  if (!clause) return true;
  if (clause.isTypeOnly) return false;
  if (clause.name && isUsed(clause.name)) return true;
  const bindings = clause.namedBindings;
  if (!bindings) return false;
  if (ts.isNamespaceImport(bindings)) return isUsed(bindings.name);
  return bindings.elements.some((el) => !el.isTypeOnly && isUsed(el.name));
}
