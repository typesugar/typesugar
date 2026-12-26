/**
 * Which files use a value that a derive makes, so that the source as written can't be checked
 * without it (`checkSource` in strict-check.ts).
 */

import * as ts from "typescript";
import * as path from "path";
import {
  commentDirectives,
  forEachDescendant,
  isErrorType,
  isProjectSource,
} from "@typesugar/core";
import type { HiddenDiagnostic } from "@typesugar/transformer-core";
import { usesDerivedValue } from "@typesugar/macros";

/**
 * The files (absolute paths) that use a value which a derive makes: `Point.Eq`, or the constructor
 * `Circle`, of this file or another. As written it isn't there, so `checkSource` takes their errors
 * from a program that has it. And those that import something made from one, whose type isn't known
 * as written either: `export const origin = () => Point(0, 0)`.
 *
 * Such a use is an error as written, so only a file with one is looked at, or with a directive that
 * could accept one, or where the name of a type is a value too. What is derived for `Point` is an
 * error beside `const Point = 1`, and hides a `Point` from further out: `new Map()` in a file with a
 * `Map` of its own. When the import or export of one is the error, the DerivedDeclarationReference
 * rule hides it.
 */
export function filesWithDerivedValues(
  suppressed: readonly HiddenDiagnostic[],
  reported: readonly ts.Diagnostic[],
  program: ts.Program
): ReadonlySet<string> {
  const checker = program.getTypeChecker();
  const hidden = suppressed.filter((s) => s.rule === "DerivedDeclarationReference");
  const known = new Set(hidden.map((s) => s.diagnostic.file));
  const withErrors = new Set(
    [...reported, ...suppressed.map((s) => s.diagnostic)].map((d) => d.file)
  );
  const project = program.getSourceFiles().filter((file) => isProjectSource(program, file));
  const mayUseOne = (file: ts.SourceFile): boolean =>
    withErrors.has(file) || commentDirectives(file).length > 0 || namesTypeAndValue(file);
  const found = new Set(
    project.filter(
      (file) => known.has(file) || (mayUseOne(file) && usesDerivedValue(checker, file))
    )
  );
  if (found.size === 0) return new Set();

  let importers: ReadonlyMap<ts.SourceFile, ReadonlySet<ts.SourceFile>> | undefined;
  const withoutErrorType = new Set<ts.Type>();
  // Those added on the way are looked at as well: `export * from "./origin.js"`.
  for (const file of found) {
    const untyped = exportsWithErrorType(checker, file, withoutErrorType);
    if (untyped.size === 0) continue;
    importers ??= importersOf(checker, project);
    for (const importer of importers.get(file) ?? []) {
      if (!found.has(importer) && importsOneOf(checker, importer, file, untyped)) {
        found.add(importer);
      }
    }
  }
  return new Set([...found].map((file) => path.resolve(file.fileName)));
}

/** How often one type may be inside another of the same declaration. TypeScript's own limit is 3. */
const MAX_NESTED = 3;

/** Does `file` read or declare a value with the name of a type that it declares? */
function namesTypeAndValue(file: ts.SourceFile): boolean {
  const types = new Set<string>();
  const addTypes = ({ statements }: ts.SourceFile | ts.ModuleBlock): void => {
    for (const statement of statements) {
      if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) {
        types.add(statement.name.text);
      } else if (ts.isModuleDeclaration(statement)) {
        let { body } = statement;
        while (body && ts.isModuleDeclaration(body)) ({ body } = body);
        if (body && ts.isModuleBlock(body)) addTypes(body);
      }
    }
  };
  addTypes(file);
  if (types.size === 0) return false;
  let isFound = false;
  forEachDescendant(file, (node) => {
    if (isFound) return false;
    if (!ts.isIdentifier(node) || !types.has(node.text)) return;
    const { parent } = node;
    if (ts.isInterfaceDeclaration(parent) || ts.isTypeAliasDeclaration(parent)) return;
    isFound = !ts.isPartOfTypeNode(node);
  });
  return isFound;
}

/** Of each file, those of `files` that import or export from it. */
function importersOf(
  checker: ts.TypeChecker,
  files: readonly ts.SourceFile[]
): Map<ts.SourceFile, Set<ts.SourceFile>> {
  const importers = new Map<ts.SourceFile, Set<ts.SourceFile>>();
  for (const file of files) {
    for (const specifier of specifiersIn(file)) {
      for (const module of modulesOf(checker, specifier)) {
        const known = importers.get(module);
        if (known) known.add(file);
        else importers.set(module, new Set([file]));
      }
    }
  }
  return importers;
}

/** The module names in `file`, as the program collected them: that of `import("./a.js")` too. */
function specifiersIn(file: ts.SourceFile): readonly ts.StringLiteralLike[] {
  return (file as { imports?: readonly ts.StringLiteralLike[] }).imports ?? [];
}

function modulesOf(checker: ts.TypeChecker, specifier: ts.Expression): ts.SourceFile[] {
  return (checker.getSymbolAtLocation(specifier)?.declarations ?? []).filter(ts.isSourceFile);
}

/** Does `file` import or export one of `symbols` of `module`, or all that is in it? */
function importsOneOf(
  checker: ts.TypeChecker,
  file: ts.SourceFile,
  module: ts.SourceFile,
  symbols: ReadonlySet<ts.Symbol>
): boolean {
  return specifiersIn(file).some((specifier) => {
    if (!modulesOf(checker, specifier).includes(module)) return false;
    const names = namesFrom(specifier.parent);
    if (!names) return true;
    return names.some((name) => {
      const symbol = resolved(checker, name);
      return !!symbol && symbols.has(symbol);
    });
  });
}

/** The names that a declaration imports or exports. Undefined if it is the module as a whole. */
function namesFrom(declaration: ts.Node): readonly ts.Node[] | undefined {
  if (ts.isExportDeclaration(declaration)) {
    const { exportClause } = declaration;
    if (!exportClause || !ts.isNamedExports(exportClause)) return undefined;
    return exportClause.elements.map((element) => element.name);
  }
  if (!ts.isImportDeclaration(declaration)) return undefined;
  const { name, namedBindings } = declaration.importClause ?? {};
  if (namedBindings && !ts.isNamedImports(namedBindings)) return undefined;
  const named = namedBindings?.elements.map((element) => element.name) ?? [];
  return name ? [name, ...named] : named;
}

/** The symbol of `name`, or of what it stands for if it is imported or exported again. */
function resolved(checker: ts.TypeChecker, name: ts.Node | ts.Symbol): ts.Symbol | undefined {
  const symbol = "kind" in name ? checker.getSymbolAtLocation(name) : name;
  if (!symbol || !(symbol.flags & ts.SymbolFlags.Alias)) return symbol;
  return checker.getAliasedSymbol(symbol);
}

/** What `file` exports with a type that the checker couldn't tell. `clean` keeps the others' types. */
function exportsWithErrorType(
  checker: ts.TypeChecker,
  file: ts.SourceFile,
  clean: Set<ts.Type>
): Set<ts.Symbol> {
  const untyped = new Set<ts.Symbol>();
  const module = checker.getSymbolAtLocation(file);
  if (!module) return untyped;
  for (const exported of checker.getExportsOfModule(module)) {
    const symbol = resolved(checker, exported)!;
    const types: ts.Type[] = [];
    if (symbol.flags & ts.SymbolFlags.Value) types.push(checker.getTypeOfSymbol(symbol));
    if (symbol.flags & ts.SymbolFlags.Type) types.push(checker.getDeclaredTypeOfSymbol(symbol));
    const seen = new Set<ts.Type>();
    if (types.some((type) => holdsErrorType(checker, type, seen, clean))) untyped.add(symbol);
    else for (const type of seen) clean.add(type);
  }
  return untyped;
}

/** `within`: the declarations of the instantiated types around `type`. */
function holdsErrorType(
  checker: ts.TypeChecker,
  type: ts.Type,
  seen: Set<ts.Type>,
  clean: ReadonlySet<ts.Type>,
  within: readonly ts.Symbol[] = []
): boolean {
  if (isErrorType(type)) return true;
  if (seen.has(type) || clean.has(type)) return false;
  seen.add(type);
  let around = within;
  const isInner = (t: ts.Type): boolean => holdsErrorType(checker, t, seen, clean, around);
  if (type.isUnionOrIntersection()) return type.types.some(isInner);
  if (type.aliasTypeArguments?.some(isInner)) return true;
  if (!(type.flags & ts.TypeFlags.Object)) return false;
  const { objectFlags, symbol } = type as ts.ObjectType;
  const { Reference, Tuple, Mapped, Instantiated } = ts.ObjectFlags;
  if (objectFlags & Reference) {
    const reference = type as ts.TypeReference;
    if (checker.getTypeArguments(reference).some(isInner)) return true;
    if (reference.target.objectFlags & Tuple) return false;
    if (reference.target !== type) return isInner(reference.target);
  }
  if (!(objectFlags & (Mapped | Instantiated))) {
    // Types are written out in a declaration file, unless they are made from this program's.
    const declarations = symbol?.declarations ?? [];
    const isDeclared = declarations.every((d) => d.getSourceFile().isDeclarationFile);
    if (declarations.length > 0 && isDeclared) return false;
  } else if (symbol) {
    // `type List<T> = { next: List<T[]> }` has no end.
    if (within.filter((s) => s === symbol).length === MAX_NESTED) return false;
    around = [...within, symbol];
  }
  const signatures = [...type.getCallSignatures(), ...type.getConstructSignatures()];
  const members = [...type.getProperties(), ...signatures.flatMap((s) => s.parameters)];
  return (
    signatures.some((s) => isInner(s.getReturnType())) ||
    members.some((m) => isInner(checker.getTypeOfSymbol(m)))
  );
}
