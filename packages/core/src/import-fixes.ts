/**
 * The fix that imports a typesugar export a file uses without importing it.
 *
 * Which module: one the file already imports, else `typesugar`, else the
 * export index's order. A module is only named when it resolves from the file
 * (a package the project doesn't have is no fix) and, when it is already in
 * the program, when the checker says it exports the name.
 */

import * as ts from "typescript";
import {
  importEdit,
  type DiagnosticFix,
  type FixEdit,
  type ImportName,
} from "./diagnostic-data.js";
import { getSuggestionsForSymbol } from "./import-suggestions.js";
import { resolveModuleFileName } from "./typeclass-ref.js";

const UMBRELLA = "typesugar";

function imports(sourceFile: ts.SourceFile, module: string): boolean {
  return sourceFile.statements.some(
    (s) =>
      ts.isImportDeclaration(s) &&
      ts.isStringLiteral(s.moduleSpecifier) &&
      s.moduleSpecifier.text === module
  );
}

/** The modules `name` can be imported from in `sourceFile`, the best first. */
export function modulesExporting(
  program: ts.Program,
  sourceFile: ts.SourceFile,
  name: string
): string[] {
  const indexed = getSuggestionsForSymbol(name).map((s) => s.module);
  // Only names the index knows are typesugar's: `typesugar` may re-export
  // more of them than it has rows for.
  if (indexed.length === 0) return [];
  const candidates = [...new Set([UMBRELLA, ...indexed])];
  candidates.sort((a, b) => Number(imports(sourceFile, b)) - Number(imports(sourceFile, a)));
  return candidates.filter((module) => {
    const fileName = resolveModuleFileName(program, module, sourceFile);
    if (!fileName) return false;
    const file = program.getSourceFile(fileName);
    const symbol = file && program.getTypeChecker().getSymbolAtLocation(file);
    if (!symbol) return indexed.includes(module);
    return program
      .getTypeChecker()
      .getExportsOfModule(symbol)
      .some((e) => e.name === name);
  });
}

/** Does a source file of the project itself export something called `name`? */
function projectExports(program: ts.Program, name: string): boolean {
  const checker = program.getTypeChecker();
  return program.getSourceFiles().some((sf) => {
    if (sf.isDeclarationFile || program.isSourceFileFromExternalLibrary(sf)) return false;
    const module = checker.getSymbolAtLocation(sf);
    const exported = module && checker.tryGetMemberInModuleExports(name, module);
    if (!exported) return false;
    const target =
      exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
    return (target.declarations ?? []).some((d) => !d.getSourceFile().isDeclarationFile);
  });
}

/**
 * The fix that imports `names` into `sourceFile`: undefined unless each has a
 * module to come from. Preferred and safe unless something else could be
 * meant: the project exports the name itself, or several packages do.
 */
export function addImportFix(
  program: ts.Program,
  sourceFile: ts.SourceFile,
  names: readonly ImportName[]
): DiagnosticFix | undefined {
  const byModule = new Map<string, ImportName[]>();
  let ambiguous = names.some((n) => projectExports(program, n.name));
  for (const n of names) {
    const [module, ...others] = modulesExporting(program, sourceFile, n.name);
    if (!module) return undefined;
    // Two packages with a name of their own, neither in use here yet.
    if (others.length > 0 && module !== UMBRELLA && !imports(sourceFile, module)) ambiguous = true;
    const list = byModule.get(module);
    if (list) list.push(n);
    else byModule.set(module, [n]);
  }
  const edits: FixEdit[] = [];
  for (const [module, list] of byModule) {
    const edit = importEdit(sourceFile, module, list);
    if (edit) edits.push(edit);
  }
  if (edits.length === 0) return undefined;
  const what = [...byModule]
    .map(([module, list]) => `${list.map((n) => n.name).join(", ")} from "${module}"`)
    .join(" and ");
  return {
    id: "add-import",
    description: `Import ${what}`,
    preferred: !ambiguous,
    safe: !ambiguous,
    edits,
  };
}
