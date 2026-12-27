/** Where the imports of a program's files lead, as TypeScript found it when it made the program. */

import * as ts from "typescript";

type Specifier = ts.StringLiteralLike;

/** What TypeScript has of these, and doesn't declare. */
interface ProgramInternals {
  getResolvedModule(
    file: ts.SourceFile,
    name: string,
    mode: ts.ResolutionMode
  ): { readonly resolvedModule?: ts.ResolvedModule } | undefined;
}

/** The module names in `file`: of imports and re-exports, `import("…")` as a type or a value, and `require`. */
export function importsOf(file: ts.SourceFile): readonly Specifier[] {
  return (file as unknown as { readonly imports: readonly Specifier[] }).imports;
}

/** The name of the file that `specifier` in `file` leads to. */
export function importedFile(
  program: ts.Program,
  file: ts.SourceFile,
  specifier: Specifier
): string | undefined {
  const mode = program.getModeForUsageLocation(file, specifier);
  const internal = program as unknown as ProgramInternals;
  return internal.getResolvedModule(file, specifier.text, mode)?.resolvedModule?.resolvedFileName;
}
