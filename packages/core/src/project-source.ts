import * as ts from "typescript";

type Externals = Pick<ts.Program, "isSourceFileFromExternalLibrary">;

/**
 * Is `file` source that `program` checks with the project, so that its macros have to be
 * expanded: the project's own files, and those of a package linked into `node_modules` (a
 * workspace package). TypeScript calls the linked ones external, but gives them their real
 * path (unless `preserveSymlinks` is set), which is outside `node_modules`.
 */
export function isProjectSource(program: Externals, file: ts.SourceFile): boolean {
  if (file.isDeclarationFile) return false;
  return (
    !program.isSourceFileFromExternalLibrary(file) ||
    !file.fileName.split(/[\\/]/).includes("node_modules")
  );
}

/** Is `file` the source of a linked package? TypeScript emits nothing for it. */
export function isLinkedSource(program: Externals, file: ts.SourceFile): boolean {
  return isProjectSource(program, file) && program.isSourceFileFromExternalLibrary(file);
}

/** Does `file` declare something for files that don't import it: globals, or a part of another module? */
export function declaresForOthers(file: ts.SourceFile): boolean {
  // The types leave out the mark of a CommonJS file.
  const { commonJsModuleIndicator } = file as { commonJsModuleIndicator?: ts.Node } & ts.SourceFile;
  if (commonJsModuleIndicator || file.fileName.endsWith(".json")) return false;
  const isPart = (s: ts.Statement): boolean =>
    ts.isNamespaceExportDeclaration(s) || // `export as namespace Lib`
    (ts.isModuleDeclaration(s) &&
      (ts.isStringLiteral(s.name) || (s.flags & ts.NodeFlags.GlobalAugmentation) !== 0));
  return !ts.isExternalModule(file) || file.statements.some(isPart);
}
