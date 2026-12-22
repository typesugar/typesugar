/**
 * The fix that imports a typesugar export a file uses without importing it.
 *
 * All there is to go on is a name nothing declares, so candidates come from
 * the export index by that bare name (listed in CLAUDE.md): it only words a
 * suggestion. It is applied unasked only where the file and the project give
 * no other meaning to the name (see {@link addImportFix}).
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

/** Does the file import anything from typesugar? */
function usesTypesugar(sourceFile: ts.SourceFile): boolean {
  return sourceFile.statements.some(
    (s) =>
      ts.isImportDeclaration(s) &&
      ts.isStringLiteral(s.moduleSpecifier) &&
      /^(typesugar|@typesugar)(\/|$)/.test(s.moduleSpecifier.text)
  );
}

/** Does a source file of the project import `name`, or something as `name`, from elsewhere? */
function importedFromElsewhere(
  program: ts.Program,
  name: string,
  modules: readonly string[]
): boolean {
  return program.getSourceFiles().some((sf) => {
    if (sf.isDeclarationFile || program.isSourceFileFromExternalLibrary(sf)) return false;
    return sf.statements.some((s) => {
      if (ts.isImportEqualsDeclaration(s)) return s.name.text === name;
      if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier)) return false;
      const clause = s.importClause;
      const named = clause?.namedBindings;
      if (clause?.name?.text === name) return true;
      if (!named) return false;
      if (ts.isNamespaceImport(named)) return named.name.text === name;
      const ours = modules.includes(s.moduleSpecifier.text);
      return named.elements.some((e) => {
        const exported = (e.propertyName ?? e.name).text;
        return exported === name ? !ours : e.name.text === name;
      });
    });
  });
}

/**
 * The fix that imports `names` into `sourceFile`: undefined unless each has a
 * module to come from. Preferred unless something else could be meant: the
 * project exports the name itself or imports it from elsewhere, or several
 * packages export it. Safe when, besides, the file already uses typesugar.
 */
export function addImportFix(
  program: ts.Program,
  sourceFile: ts.SourceFile,
  names: readonly ImportName[]
): DiagnosticFix | undefined {
  const byModule = new Map<string, ImportName[]>();
  let ambiguous = names.some((n) => projectExports(program, n.name));
  for (const n of names) {
    const modules = modulesExporting(program, sourceFile, n.name);
    const [module, ...others] = modules;
    if (!module) return undefined;
    if (importedFromElsewhere(program, n.name, modules)) ambiguous = true;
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
    safe: !ambiguous && usesTypesugar(sourceFile),
    edits,
  };
}
