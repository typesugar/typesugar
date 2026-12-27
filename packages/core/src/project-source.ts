import * as ts from "typescript";
import { collectedFrom, isAlsoGlobal } from "./program-internals.js";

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
  // `declare global` and `declare module`: a program lists them, for the files it has.
  const { moduleAugmentations = file.statements.filter(isAugmentation) } = collectedFrom(file);
  // An empty file, as an editor makes a new one, is a script that declares nothing. Its text says so
  // without parsing it.
  const isDeclaring = isScript(file) && /\S/.test(file.text);
  return isDeclaring || moduleAugmentations.length > 0 || isAlsoGlobal(file);
}

export function isScript(file: ts.SourceFile): boolean {
  // The types leave out the mark of a CommonJS file.
  const { commonJsModuleIndicator } = file as { commonJsModuleIndicator?: ts.Node } & ts.SourceFile;
  return !ts.isExternalModule(file) && !commonJsModuleIndicator && !file.fileName.endsWith(".json");
}

const isAugmentation = (s: ts.Statement): boolean =>
  ts.isModuleDeclaration(s) &&
  (ts.isStringLiteral(s.name) || (s.flags & ts.NodeFlags.GlobalAugmentation) !== 0);
