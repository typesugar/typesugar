import type * as ts from "typescript";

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
