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

type Files = readonly ts.SourceFile[];

/** Whether a file declares such a function, and what it saw then: its own imports, and the global files. */
interface Answer {
  readonly declares: boolean;
  readonly imports: Files;
  readonly globals: Files;
  /** When it was made. One that rests on a later answer is out of date: its file wasn't there for that. */
  readonly round: number;
}

/** Kept from program to program: a dev server makes one for each file that it loads. */
const answers = new WeakMap<ts.SourceFile, Answer>();
let rounds = 0;

function findFiles(program: ts.Program): FilesThatMayAsk {
  const files = program.getSourceFiles().filter((f) => !program.isSourceFileDefaultLibrary(f));
  const globals = files.filter(declaresGlobally);
  const imports = new Map(files.map((file) => [file, importedFiles(program, file)]));
  const importers = new Map<ts.SourceFile, ts.SourceFile[]>(files.map((file) => [file, []]));
  imports.forEach((all, file) => all.forEach((imported) => importers.get(imported)?.push(file)));
  /** `start`, and all who see one of them, also through others. */
  const whoSee = (start: Files): ReadonlySet<ts.SourceFile> => {
    const found = new Set(start);
    // A set also gives what is added while it is gone through.
    for (const file of found) {
      if (globals.includes(file)) return new Set(files);
      importers.get(file)!.forEach((importer) => found.add(importer));
    }
    return found;
  };

  const changed = files.filter((file) => {
    const answer = answers.get(file);
    return (
      !answer ||
      !isSame(answer.imports, imports.get(file)!) ||
      !isSame(answer.globals, globals) ||
      [...answer.imports, ...globals].some((seen) => (answers.get(seen)?.round ?? 0) > answer.round)
    );
  });
  const round = ++rounds;
  const checker = program.getTypeChecker();
  for (const file of whoSee(changed)) {
    const declares = takesDecidingInstance(checker, functionsToAsk(file));
    answers.set(file, { declares, imports: imports.get(file)!, globals, round });
  }
  const found = whoSee(files.filter((file) => answers.get(file)!.declares));
  return (file) => found.has(file);
}

const isSame = (a: Files, b: Files): boolean =>
  a === b || (a.length === b.length && a.every((file, i) => file === b[i]));

function importedFiles(program: ts.Program, file: ts.SourceFile): Files {
  return importsOf(file).flatMap((specifier) => {
    const name = importedFile(program, file, specifier);
    return (name !== undefined && program.getSourceFile(name)) || [];
  });
}

/** Has `file` something for files that don't import it: a script, `declare global`, `declare module`, `export as namespace`? */
function declaresGlobally(file: ts.SourceFile): boolean {
  if (!ts.isExternalModule(file)) return true;
  return file.statements.some(
    (st) =>
      ts.isNamespaceExportDeclaration(st) ||
      (ts.isModuleDeclaration(st) &&
        (ts.isStringLiteral(st.name) || !!(st.flags & ts.NodeFlags.GlobalAugmentation)))
  );
}

const functionsOf = new WeakMap<ts.SourceFile, readonly ts.SignatureDeclaration[]>();

/** The functions of `file` that can have an implicit parameter, as far as their syntax says. */
function functionsToAsk(file: ts.SourceFile): readonly ts.SignatureDeclaration[] {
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
