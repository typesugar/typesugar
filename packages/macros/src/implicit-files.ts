/**
 * Which files of a program can have a function with an implicit parameter. Whether a parameter is one
 * is a question to the checker about its type, for which a declaration file has to be parsed, and a
 * program has hundreds of those.
 *
 * It goes by imports: a file that has `implicit` or `Implicit` under another name gets it from one
 * that names it, also through others, or from one that declares globals.
 */

import * as ts from "typescript";
import {
  fileImportsOf,
  forEachDescendant,
  getOrCreateWeak,
  keepFor,
  type MacroContext,
} from "@typesugar/core";
import { isImplicitParameter, isNamedType } from "./implicit-names.js";

const known = new WeakMap<ts.Program, ReadonlySet<ts.SourceFile>>();

/** Can `file` have a function with an implicit parameter? */
export function mayDeclareImplicits(program: ts.Program, file: ts.SourceFile): boolean {
  const { files, whoSee } = fileImportsOf(program);
  return getOrCreateWeak(known, program, () => whoSee(files.filter(namesImplicit))).has(file);
}

const naming = new WeakMap<ts.SourceFile, boolean>();

/** A declaration file has no defaults, so there it is the type, or `implicit` exported again. */
const namesImplicit = (file: ts.SourceFile): boolean =>
  getOrCreateWeak(naming, file, () =>
    (file.isDeclarationFile ? /\bImplicit\b|\bimplicit as\b/ : /\b[Ii]mplicit\b/).test(file.text)
  );

const programsWithImplicits = new WeakMap<ts.Program, boolean>();

/**
 * Does any function of the program have a parameter that a call gets an instance for? If none does,
 * which function each call calls needn't be asked.
 *
 * Derived from the declarations, per program: a macro adds no such parameter. What is found about a
 * file is kept for the next program while it can't see a change.
 */
export function programHasImplicits({
  program,
  typeChecker: checker,
}: Pick<MacroContext, "program" | "typeChecker">): boolean {
  return getOrCreateWeak(programsWithImplicits, program, () => {
    const files = program.getSourceFiles().filter((file) => mayDeclareImplicits(program, file));
    return files.some((file) =>
      keepFor(program)("implicit parameters", file.fileName, () =>
        possibleParameters(file).some((param) => isImplicitParameter(param, checker))
      )
    );
  });
}

const possible = new WeakMap<ts.SourceFile, readonly ts.ParameterDeclaration[]>();

/** What a file's functions take whose default calls something, or whose type names one. */
const possibleParameters = (file: ts.SourceFile): readonly ts.ParameterDeclaration[] =>
  getOrCreateWeak(possible, file, () => {
    const found: ts.ParameterDeclaration[] = [];
    forEachDescendant(file, (node) => {
      if (!ts.isParameter(node)) return;
      const { initializer, type } = node;
      const isPossible =
        (initializer && has(initializer, ts.isCallExpression)) || (type && has(type, isNamedType));
      if (isPossible) found.push(node);
    });
    return found;
  });

/** Is `node`, or something in it, `one`? */
export const has = (node: ts.Node, one: (n: ts.Node) => boolean): boolean =>
  one(node) || ts.forEachChild(node, (child) => has(child, one)) === true;
