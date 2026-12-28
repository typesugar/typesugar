/**
 * What a `ts.Program` knows of its files that its public API has no question for. None of it needs
 * a file to be parsed, or a checker.
 */

import * as ts from "typescript";

/**
 * What TypeScript collected from a file to make a program: the specifiers of its imports,
 * re-exports, `import(...)` types and calls, the names in the `declare module` and `declare
 * global` of a module, and the modules that a declaration file which is a script declares.
 * Undefined for a file that is in no program. `identifiers` are the names in it, by the parser.
 */
export const collectedFrom = (file: ts.SourceFile) =>
  file as {
    readonly imports?: readonly ts.StringLiteralLike[];
    readonly moduleAugmentations?: readonly (ts.StringLiteral | ts.Identifier)[];
    readonly ambientModuleNames?: readonly string[];
    readonly identifiers?: ReadonlyMap<string, string>;
  };

/**
 * Has a file an `export as namespace X`? One that isn't parsed yet (transformer's lazy-file.ts) says
 * so itself.
 */
export function isAlsoGlobal(file: ts.SourceFile): boolean {
  const { isAlsoGlobal: known } = file as { readonly isAlsoGlobal?: boolean };
  return known ?? file.statements.some(ts.isNamespaceExportDeclaration);
}

/** The names of the modules that a script declares. TypeScript only collects a declaration file's. */
export function modulesDeclaredIn(file: ts.SourceFile): readonly string[] {
  if (file.isDeclarationFile) return collectedFrom(file).ambientModuleNames ?? [];
  if (ts.isExternalModule(file)) return []; // There it adds to a module.
  return file.statements.flatMap((s) =>
    ts.isModuleDeclaration(s) && ts.isStringLiteral(s.name) ? s.name.text : []
  );
}

/** The name of the file that `program` resolved an import in `file` to; it may not have loaded it. */
export function fileNameImported(
  program: ts.Program,
  file: ts.SourceFile,
  specifier: ts.StringLiteralLike
): string | undefined {
  const { getResolvedModuleFromModuleSpecifier: resolve } = program as unknown as {
    getResolvedModuleFromModuleSpecifier(
      specifier: ts.StringLiteralLike,
      file: ts.SourceFile
    ): ts.ResolvedModuleWithFailedLookupLocations | undefined;
  };
  return resolve(specifier, file)?.resolvedModule?.resolvedFileName;
}

/**
 * The file that `program` read for `fileName`, if it did. Of a package that is installed twice,
 * TypeScript reads one copy, and only that one has imports: a file in the other leads to it.
 */
export function fileRead(program: ts.Program, fileName: string): ts.SourceFile | undefined {
  const file = program.getSourceFile(fileName);
  const { redirectInfo } = (file ?? {}) as { redirectInfo?: { redirectTarget: ts.SourceFile } };
  return redirectInfo?.redirectTarget ?? file;
}

/** The file that an import in `file` leads to in `program`. */
export function fileImported(
  program: ts.Program,
  file: ts.SourceFile,
  specifier: ts.StringLiteralLike
): ts.SourceFile | undefined {
  return fileRead(program, fileNameImported(program, file, specifier) ?? "");
}

/**
 * What `program` reads files by: those that its caller has only in memory are there too. Without
 * `directoryExists`, which may know only the disk; module resolution does without it.
 */
export function hostOf(program: ts.Program): ts.ModuleResolutionHost {
  const { fileExists, readFile, realpath } = program as unknown as ts.ModuleResolutionHost;
  return { fileExists, readFile, realpath };
}
