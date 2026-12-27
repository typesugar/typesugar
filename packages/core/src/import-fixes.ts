/**
 * The fix that imports a typesugar export a file uses without importing it.
 *
 * All there is to go on is a name nothing declares, so candidates come from
 * the export index, or the loaded packages, by that bare name (listed in CLAUDE.md): it only words a
 * suggestion. It is applied unasked only where the file and the project give
 * no other meaning to the name (see {@link addImportFixes}).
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
import { rewrittenArgumentCount, takesExtensionCall } from "./extension-receiver.js";
import { getSuggestionsForSymbol } from "./import-suggestions.js";
import {
  packageNameOfSourceFile,
  resolveModuleFileName,
  resolveModuleInProgram,
} from "./typeclass-ref.js";

const UMBRELLA = "typesugar";

function imports(sourceFile: ts.SourceFile, module: string): boolean {
  return sourceFile.statements.some(
    (s) =>
      ts.isImportDeclaration(s) &&
      ts.isStringLiteral(s.moduleSpecifier) &&
      s.moduleSpecifier.text === module
  );
}

const indexedModules = (name: string): string[] =>
  getSuggestionsForSymbol(name).map((s) => s.module);

/** The typesugar packages with a file in the program. */
function loadedPackages(program: ts.Program): string[] {
  const names = program.getSourceFiles().flatMap((sf) => packageNameOfSourceFile(sf) ?? []);
  return [...new Set(names)].filter(isTypesugarName);
}

/** The modules `name` can be imported from in `sourceFile`, the best first. */
export function modulesExporting(
  program: ts.Program,
  sourceFile: ts.SourceFile,
  name: string
): string[] {
  const indexed = indexedModules(name);
  // The index has only the best-known names: for another, the typesugar
  // packages the program has loaded.
  if (indexed.length === 0) indexed.push(...loadedPackages(program));
  const candidates = [...new Set([UMBRELLA, ...indexed])];
  candidates.sort((a, b) => Number(imports(sourceFile, b)) - Number(imports(sourceFile, a)));
  return candidates.filter((module) => {
    const fileName = resolveModuleFileName(program, module, sourceFile);
    if (!fileName) return false;
    const file = program.getSourceFile(fileName);
    const symbol = file && program.getTypeChecker().getSymbolAtLocation(file);
    if (!symbol) return indexedModules(name).includes(module);
    return program
      .getTypeChecker()
      .getExportsOfModule(symbol)
      .some((e) => e.name === name);
  });
}

/** The files of the project itself, its `.d.ts` files included. */
function ownFiles(program: ts.Program): ts.SourceFile[] {
  return program
    .getSourceFiles()
    .filter(
      (sf) =>
        !program.isSourceFileFromExternalLibrary(sf) &&
        !program.isSourceFileDefaultLibrary(sf) &&
        !sf.fileName.includes("/node_modules/")
    );
}

/** The files of the project itself, which a fix may edit. */
function projectFiles(program: ts.Program): ts.SourceFile[] {
  return ownFiles(program).filter((sf) => !sf.isDeclarationFile);
}

/** The specifiers of the modules `sf` imports from or re-exports from. */
function moduleSpecifiers(sf: ts.SourceFile): ts.StringLiteral[] {
  return sf.statements.flatMap((s) => {
    const specifier =
      ts.isImportDeclaration(s) || ts.isExportDeclaration(s)
        ? s.moduleSpecifier
        : ts.isImportEqualsDeclaration(s) && ts.isExternalModuleReference(s.moduleReference)
          ? s.moduleReference.expression
          : undefined;
    return specifier && ts.isStringLiteral(specifier) ? [specifier] : [];
  });
}

const isTypesugarName = (name: string): boolean => /^(typesugar|@typesugar)(\/|$)/.test(name);

/** Is `sf` a file of a typesugar package? */
function isTypesugarFile(sf: ts.SourceFile): boolean {
  const name = packageNameOfSourceFile(sf);
  return name !== undefined && isTypesugarName(name);
}

/**
 * The modules other than typesugar's that `name` could be meant from: the
 * project's own files (`types.d.ts` too), and every module one of them imports or re-exports
 * from, that export `name`, `export *` included. One that passes on
 * typesugar's own export gives the name no other meaning. As specifiers for
 * `from`; undefined for a file no specifier could be found for.
 */
function otherModulesExporting(
  program: ts.Program,
  from: ts.SourceFile,
  name: string
): Array<string | undefined> {
  const checker = program.getTypeChecker();
  const modules = new Map<ts.Symbol, string | undefined>();
  const own = ownFiles(program);
  for (const sf of own) {
    const symbol = checker.getSymbolAtLocation(sf);
    if (symbol && sf !== from) modules.set(symbol, relativeSpecifier(program, from, sf));
  }
  const self = checker.getSymbolAtLocation(from);
  for (const specifier of own.flatMap(moduleSpecifiers)) {
    const module = checker.getSymbolAtLocation(specifier);
    if (!module || module === self || modules.has(module)) continue;
    // Another file's relative path (into node_modules, say) is not this one's.
    modules.set(module, /^[./]/.test(specifier.text) ? undefined : specifier.text);
  }
  const found: Array<string | undefined> = [];
  for (const [module, specifier] of modules) {
    const exported = checker.tryGetMemberInModuleExports(name, module);
    if (!exported) continue;
    const target =
      exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
    const files = (target.declarations ?? []).map((d) => d.getSourceFile());
    if (files.length > 0 && files.every(isTypesugarFile)) continue;
    found.push(specifier);
  }
  return found;
}

/** How `from` imports the project file `target`, with an extension where one is needed. */
function relativeSpecifier(
  program: ts.Program,
  from: ts.SourceFile,
  target: ts.SourceFile
): string | undefined {
  const a = from.fileName.split("/").slice(0, -1);
  const b = target.fileName.split("/");
  let same = 0;
  while (same < a.length && same < b.length - 1 && a[same] === b[same]) same++;
  const up = a.length - same;
  const file = b
    .slice(same)
    .join("/")
    .replace(/\.d\.([cm]?ts)$/, ".$1");
  const base = (up === 0 ? "./" : "../".repeat(up)) + file;
  const withJs = base.replace(/\.([cm]?)tsx?$/, ".$1js");
  const bare = base.replace(/\.[cm]?[jt]sx?$/, "");
  const extensions = projectFiles(program).some((sf) =>
    moduleSpecifiers(sf).some((s) => /^\..*\.[cm]?js$/.test(s.text))
  );
  return (extensions ? [withJs, bare] : [bare, withJs]).find(
    (s) => resolveModuleFileName(program, s, from) === target.fileName
  );
}

/** Does the file import anything from typesugar? */
function usesTypesugar(sourceFile: ts.SourceFile): boolean {
  return sourceFile.statements.some(
    (s) =>
      ts.isImportDeclaration(s) &&
      ts.isStringLiteral(s.moduleSpecifier) &&
      isTypesugarName(s.moduleSpecifier.text)
  );
}

/** Does a file of the project import something as `name` that isn't typesugar's `name`? */
function namesSomethingElse(program: ts.Program, name: string): boolean {
  return ownFiles(program).some((sf) =>
    sf.statements.some((s) => {
      if (ts.isImportEqualsDeclaration(s)) return s.name.text === name;
      if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier)) return false;
      const clause = s.importClause;
      const named = clause?.namedBindings;
      if (clause?.name?.text === name) return true;
      if (!named) return false;
      if (ts.isNamespaceImport(named)) return named.name.text === name;
      return named.elements.some((e) => {
        const exported = (e.propertyName ?? e.name).text;
        if (exported !== name) return e.name.text === name;
        // From a module that doesn't resolve, there are no exports to compare.
        return (
          !isTypesugarName((s.moduleSpecifier as ts.StringLiteral).text) &&
          !program.getTypeChecker().getSymbolAtLocation(s.moduleSpecifier)
        );
      });
    })
  );
}

/**
 * The fixes that import `names` into `sourceFile`, typesugar's first: none
 * unless each has a module to come from. The first is preferred unless
 * something else could be meant: another module of the project, or one that it
 * uses, exports the name ({@link otherModulesExporting}), something else is
 * imported under it, several packages export it, or the index doesn't have it. Safe when, besides, the
 * file already uses typesugar. The other modules' fixes follow, for a person
 * to choose. A single name whose `module` is known has the one fix.
 */
export function addImportFixes(
  program: ts.Program,
  sourceFile: ts.SourceFile,
  names: readonly ImportName[]
): DiagnosticFix[] {
  // The program's own file: a file parsed for its text alone has no module
  // format, and resolves a package's CommonJS types under NodeNext.
  const from = program.getSourceFile(sourceFile.fileName) ?? sourceFile;
  const others = names.map((n) => otherModulesExporting(program, from, n.name));
  let ambiguous =
    others.some((o) => o.length > 0) || names.some((n) => namesSomethingElse(program, n.name));
  const byModule = new Map<string, ImportName[]>();
  for (const n of names) {
    const [module, ...rest] = n.module ? [n.module] : modulesExporting(program, from, n.name);
    if (!module) return [];
    // A name the index doesn't know may be any word.
    if (!n.module && indexedModules(n.name).length === 0) ambiguous = true;
    // Two packages with a name of their own, neither in use here yet.
    if (rest.length > 0 && module !== UMBRELLA && !imports(sourceFile, module)) ambiguous = true;
    const list = byModule.get(module);
    if (list) list.push(n);
    else byModule.set(module, [n]);
  }
  const edits: FixEdit[] = [];
  for (const [module, list] of byModule) {
    const edit = importEdit(sourceFile, module, list);
    if (edit) edits.push(edit);
  }
  if (edits.length === 0) return [];
  const what = [...byModule]
    .map(([module, list]) => `${list.map((n) => n.name).join(", ")} from "${module}"`)
    .join(" and ");
  const fix: DiagnosticFix = {
    id: "add-import",
    description: `Import ${what}`,
    preferred: !ambiguous,
    safe: !ambiguous && usesTypesugar(sourceFile),
    edits,
  };
  if (names.length > 1 || names[0].module) return [fix];
  return [fix, ...importsFrom(sourceFile, names[0], others[0])];
}

/**
 * Would the call of `method` be one of `module`'s function, if the file imported that? By which of its
 * signatures; none is known of a module that the program doesn't have.
 */
export function extensionIfImported(
  program: ts.Program,
  method: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  module: string
): { signature?: ts.Signature } | undefined {
  // The rewrite takes `x.f()` only, not `x["f"]()`, `(x.f)()` or `super.f()`.
  if (!ts.isPropertyAccessExpression(method)) return undefined;
  const { parent: call, expression: receiver, name } = method;
  if (!ts.isCallExpression(call) || call.expression !== method) return undefined;
  if (receiver.kind === ts.SyntaxKind.SuperKeyword) return undefined;
  const checker = program.getTypeChecker();
  if (nameInFile(checker, name.text, method)) return undefined;

  const value = checker.getNonNullableType(checker.getTypeAtLocation(receiver));
  // As written, `any` has no type yet. Each of these would fit any function.
  if (value.flags & (ts.TypeFlags.Any | ts.TypeFlags.Never | ts.TypeFlags.Void)) return undefined;
  const from = resolveModuleInProgram(program, module, method.getSourceFile());
  if (!from) return {};
  const exports = checker.getSymbolAtLocation(from);
  const extension = exports && checker.tryGetMemberInModuleExports(name.text, exports);
  if (!extension) return undefined;
  const count = rewrittenArgumentCount(call);
  const signature = checker
    .getTypeOfSymbolAtLocation(extension, method)
    .getCallSignatures()
    .find((sig) => takesExtensionCall(checker, sig, value, count, method));
  return signature && { signature };
}

/** What the file calls `name` at `at`: an import, a parameter, a type. Nothing global. */
export function nameInFile(
  checker: ts.TypeChecker,
  name: string,
  at: ts.Node
): ts.Symbol | undefined {
  const { Value, Type, Namespace, Alias } = ts.SymbolFlags;
  return checker.resolveName(name, at, Value | Type | Namespace | Alias, /* excludeGlobals */ true);
}

/** The advice to import an extension, beside the fix that does it. */
export const extensionImportHint = (name: string, module: string): string =>
  `Add \`import { ${name} } from "${module}"\` to call its '${name}' as a method.`;

/** A fix to review per module: import `name` from it. */
function importsFrom(
  sourceFile: ts.SourceFile,
  name: ImportName,
  modules: ReadonlyArray<string | undefined>
): DiagnosticFix[] {
  return modules.flatMap((module) => {
    const edit = module === undefined ? undefined : importEdit(sourceFile, module, [name]);
    if (!edit) return [];
    const description = `Import ${name.name} from "${module}"`;
    return [{ id: "add-import", description, preferred: false, safe: false, edits: [edit] }];
  });
}
