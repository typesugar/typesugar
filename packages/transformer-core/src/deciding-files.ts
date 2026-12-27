/**
 * The files of a program that can call a function which takes an instance for its types
 * (`takesDecidingInstance`). To ask for the function of each call, TypeScript works out the type of
 * nearly everything in a file, so a file that can't have such a call isn't asked.
 *
 * It goes by imports, not by names. A file only gets hold of a function that it declares, or that a
 * file declares which it imports, or which that one imports, and so on: also of one under another
 * name, of a member of an object, or of a type that a call gives.
 */

import * as ts from "typescript";
import { forEachDescendant } from "@typesugar/core";
import { takesDecidingInstance } from "@typesugar/macros";
import { importedFile, importsOf } from "./module-imports.js";

type FilesThatMayAsk = (file: ts.SourceFile) => boolean;

const known = new WeakMap<ts.Program, FilesThatMayAsk>();

export function filesThatMayAsk(program: ts.Program): FilesThatMayAsk {
  let may = known.get(program);
  if (!may) known.set(program, (may = findFiles(program)));
  return may;
}

function findFiles(program: ts.Program): FilesThatMayAsk {
  const checker = program.getTypeChecker();
  const declare = program
    .getSourceFiles()
    .filter((file) => takesDecidingInstance(checker, functionsToAsk(program, file)));
  if (declare.length === 0) return () => false;
  const importers = importersIn(program);
  const found = new Set(declare);
  // A set also gives what is added while it is gone through.
  for (const file of found) {
    if (declaresGlobally(file)) return () => true;
    importers.get(file)?.forEach((importer) => found.add(importer));
  }
  return (file) => found.has(file);
}

/** The files that import each file. */
function importersIn(program: ts.Program): ReadonlyMap<ts.SourceFile, readonly ts.SourceFile[]> {
  const importers = new Map<ts.SourceFile, ts.SourceFile[]>();
  for (const file of program.getSourceFiles()) {
    for (const specifier of importsOf(file)) {
      const name = importedFile(program, file, specifier);
      const imported = name === undefined ? undefined : program.getSourceFile(name);
      if (!imported) continue;
      const all = importers.get(imported);
      if (all) all.push(file);
      else importers.set(imported, [file]);
    }
  }
  return importers;
}

/** Has `file` something for files that don't import it: `declare global`, `declare module`, or a script? */
function declaresGlobally(file: ts.SourceFile): boolean {
  if (!ts.isExternalModule(file)) return true;
  return file.statements.some(
    (st) =>
      ts.isModuleDeclaration(st) &&
      (ts.isStringLiteral(st.name) || !!(st.flags & ts.NodeFlags.GlobalAugmentation))
  );
}

const functionsOf = new WeakMap<ts.SourceFile, readonly ts.SignatureDeclaration[]>();

/** The functions of `file` that can have an implicit parameter, as far as their syntax says. */
function functionsToAsk(
  program: ts.Program,
  file: ts.SourceFile
): readonly ts.SignatureDeclaration[] {
  if (program.isSourceFileDefaultLibrary(file)) return [];
  let functions = functionsOf.get(file);
  if (!functions) {
    const found: ts.SignatureDeclaration[] = [];
    forEachDescendant(file, (node) => {
      if (ts.isFunctionLike(node) && node.parameters.some(canBeImplicit)) found.push(node);
    });
    functionsOf.set(file, (functions = found));
  }
  return functions;
}

/** Has it a default (`= implicit()`), or a type like `Implicit<…>`? Not by the name, which an import can change. */
function canBeImplicit({ initializer, type }: ts.ParameterDeclaration): boolean {
  return initializer !== undefined || (type !== undefined && hasTypeArguments(type));
}

function hasTypeArguments(type: ts.TypeNode): boolean {
  if (ts.isParenthesizedTypeNode(type)) return hasTypeArguments(type.type);
  if (ts.isUnionTypeNode(type)) return type.types.some(hasTypeArguments);
  return (ts.isTypeReferenceNode(type) || ts.isImportTypeNode(type)) && !!type.typeArguments;
}
