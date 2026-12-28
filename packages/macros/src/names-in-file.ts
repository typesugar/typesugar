/**
 * What the top of a file calls a typeclass or an instance, for a line that a message
 * says to write there: its own name, an import's (`import { Eq as Equal }`), or
 * `lib.Eq` for what a namespace has. Compared by symbol, never by the name that the
 * declaration has.
 */

import * as ts from "typescript";
import { aliased, importOf, topLevelNames, typeclassRefOfSymbol } from "@typesugar/core";
import { nameOf, type PlacedInstance } from "./instance-lookup.js";
import { importedModules, type AskingContext } from "./instance-resolver.js";

import { typeclassArguments } from "./type-arguments.js";
import { sameTypeclassRef, type TypeclassRef } from "./typeclass-identity.js";

const { Alias, Namespace, Type, Value } = ts.SymbolFlags;

/** The name at the top of the file for what `isIt`, a type or a value (`meaning`). */
function nameInFile(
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

/** A typeclass as a line can write it, with the module to import it from first, if the file has no name for it. */
export interface TypeclassName {
  readonly name: string;
  readonly module?: string;
}

/** How the top of the file can write `typeclass`. Undefined if nothing that it can import has it. */
export function typeclassNameIn(
  ctx: AskingContext,
  typeclass: TypeclassRef
): TypeclassName | undefined {
  const { typeChecker: checker, program, sourceFile } = ctx;
  const isIt = (symbol: ts.Symbol): boolean => {
    const ref = typeclassRefOfSymbol(checker, symbol);
    return !!ref && sameTypeclassRef(ref, typeclass) && takesTheSame(checker, symbol, ref);
  };
  const own = nameInFile(ctx, Type, isIt);
  if (own) return { name: own };
  // A name that the file, or the host, has for something else would hide that.
  const free = ({ name }: ts.Symbol): string | undefined =>
    name !== "default" && !checker.resolveName(name, sourceFile, Type | Value | Namespace, false)
      ? name
      : undefined;
  // `import "@typesugar/std/syntax/eq/ops"` is there for what it does, though it has the type too.
  for (const { module, specifier } of importedModules(ctx).filter((m) => m.namedImports.length)) {
    const exported = checker.getExportsOfModule(module).find((e) => isIt(e) && free(e));
    if (exported) return { name: exported.name, module: specifier };
  }
  return typeclass.symbol && importOf(program, checker, sourceFile, typeclass.symbol, free);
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

/** What the file calls `instance`: {@link nameOf}, or `lib.ordPoint` with `import * as lib`. */
export function instanceNameIn(ctx: AskingContext, instance: PlacedInstance): string {
  const { typeChecker: checker } = ctx;
  const { exportName, importSpecifier } = instance.resolved;
  const [base, ...rest] = exportName.split(".");
  const from =
    instance.place > 2 && importedModules(ctx).find((m) => m.specifier === importSpecifier);
  const target = from
    ? aliased(checker, checker.tryGetMemberInModuleExports(base, from.module))
    : undefined;
  const name = target && nameInFile(ctx, Value, (s) => aliased(checker, s) === target);
  return name ? [name, ...rest].join(".") : nameOf(instance);
}
