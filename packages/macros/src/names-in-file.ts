/**
 * What the top of a file calls a typeclass or an instance, for a line that a message
 * says to write there: its own name, an import's (`import { Eq as Equal }`), or
 * `lib.Eq` for what a namespace has. Compared by symbol, never by the name that the
 * declaration has.
 */

import * as ts from "typescript";
import {
  aliased,
  importOf,
  modulesExporting,
  resolveModuleInProgram,
  topLevelNames,
  typeclassRefOfSymbol,
} from "@typesugar/core";
import { isDefaultExport, nameOf, type PlacedInstance } from "./instance-lookup.js";
import { importedModules, type AskingContext } from "./instance-resolver.js";
import type { ImportedName } from "./supposed.js";
import { typeclassArguments } from "./type-arguments.js";
import { sameTypeclassRef, type TypeclassRef } from "./typeclass-identity.js";

const { Alias, Namespace, Type, Value } = ts.SymbolFlags;

/** What a line can call something: `lib.Eq`. */
export interface WrittenName {
  readonly text: string;
  /** What to import first, if the file has no name for it. */
  readonly from?: ImportedName;
}

/** The name at the top of the file for what `isIt`, a type or a value (`meaning`). */
function ownNameFor(
  { typeChecker: checker, sourceFile }: AskingContext,
  meaning: ts.SymbolFlags,
  isIt: (symbol: ts.Symbol) => boolean
): string | undefined {
  const names = [...topLevelNames(sourceFile)];
  const read = (name: string, as: ts.SymbolFlags): ts.Symbol | undefined => {
    const symbol = checker.resolveName(name, sourceFile, as | Alias, false);
    // `import type * as lib` has no values.
    const isTypeOnly = symbol?.declarations?.some(ts.isTypeOnlyImportOrExportDeclaration);
    return meaning === Value && isTypeOnly ? undefined : symbol;
  };
  const own = names.find((name) => {
    const symbol = read(name, meaning);
    return !!symbol && isIt(symbol);
  });
  if (own) return own;
  for (const name of names) {
    const namespace = aliased(checker, read(name, Namespace));
    if (!namespace || !(namespace.flags & Namespace)) continue;
    const member = checker.getExportsOfModule(namespace).find(isIt);
    if (member) return `${name}.${member.name}`;
  }
  return undefined;
}

/** How the top of the file can write `typeclass`. Undefined if nothing that it can import has it. */
export function typeclassNameIn(
  ctx: AskingContext,
  typeclass: TypeclassRef
): WrittenName | undefined {
  const { typeChecker: checker, program, sourceFile } = ctx;
  const isIt = (symbol: ts.Symbol): boolean => {
    const ref = typeclassRefOfSymbol(checker, symbol);
    return !!ref && sameTypeclassRef(ref, typeclass) && takesTheSame(checker, symbol, ref);
  };
  const own = ownNameFor(ctx, Type, isIt);
  if (own) return { text: own };
  // A name that the file, or the host, has for something else would hide that.
  const free = ({ name }: ts.Symbol): string | undefined =>
    name !== "default" && !checker.resolveName(name, sourceFile, Type | Value | Namespace, false)
      ? name
      : undefined;
  const imported = (name: string, module: string): WrittenName => ({
    text: name,
    from: { name, module, typeOnly: true },
  });
  const modules = [
    ...modulesExporting(program, sourceFile, typeclass.name),
    ...importedModules(ctx).map((m) => m.specifier),
  ];
  for (const module of modules) {
    const file = resolveModuleInProgram(program, module, sourceFile);
    const symbol = file && checker.getSymbolAtLocation(file);
    const exported = symbol && checker.getExportsOfModule(symbol).find((e) => isIt(e) && !!free(e));
    if (exported) return imported(exported.name, module);
  }
  const from = typeclass.symbol && importOf(program, checker, sourceFile, typeclass.symbol, free);
  return from && imported(from.name, from.module);
}

/** False for `type EqPoint = Eq<Point>`, which isn't the typeclass, only an application of it. */
function takesTheSame(checker: ts.TypeChecker, symbol: ts.Symbol, typeclass: TypeclassRef) {
  const target = aliased(checker, symbol);
  if (target === typeclass.symbol) return true;
  const alias = target.declarations?.find(ts.isTypeAliasDeclaration);
  if (!alias) return true;
  const own = (alias.typeParameters ?? []).map((p) => checker.getTypeAtLocation(p));
  const given = typeclassArguments(checker, checker.getDeclaredTypeOfSymbol(target), typeclass);
  return own.length === given.length && own.every((param, i) => param === given[i]);
}

/**
 * How the file can write `instance`: its {@link nameOf}, or `lib.ordPoint` with `import * as lib`.
 * Undefined if nothing that it can import has it.
 */
export function instanceNameIn(
  ctx: AskingContext,
  instance: PlacedInstance
): WrittenName | undefined {
  const { typeChecker: checker } = ctx;
  if (instance.place <= 2) return { text: nameOf(instance) };
  const { exportName, importSpecifier } = instance.resolved;
  const [base, ...rest] = exportName.split(".");
  const module = importedModules(ctx).find((m) => m.specifier === importSpecifier)?.module;
  const target = module && aliased(checker, checker.tryGetMemberInModuleExports(base, module));
  const own = target && ownNameFor(ctx, Value, (s) => aliased(checker, s) === target);
  if (own) return { text: [own, ...rest].join(".") };
  const from = importedName(instance);
  return from && { text: nameOf(instance), from };
}

/** What to import to have the name of `instance`. */
export function importedName(instance: PlacedInstance): ImportedName | undefined {
  const { exportName, importSpecifier: module } = instance.resolved;
  if (!module) return undefined;
  if (isDefaultExport(instance.resolved))
    return { name: nameOf(instance), module, isDefault: true };
  return { name: exportName.split(".")[0], module };
}
