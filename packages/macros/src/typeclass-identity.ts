/**
 * Typeclass identity (PEP-060 item 13).
 *
 * Inside a program, a typeclass is the declaration a reference to it resolves
 * to through the checker: imports, renamed imports (`Eq as Equal`) and type
 * aliases that forward to another type (`typesugar`'s
 * `type Ord<A> = import("@typesugar/std").Ord<A>`) are followed, and the
 * result is compared by symbol. Two typeclasses that share a name but are
 * declared in different modules are different typeclasses; one reached
 * through a re-export is the same one. Never decided by a name (CLAUDE.md
 * "Deciding what a type is: by identity, not by name").
 *
 * @packageDocumentation
 */

import * as ts from "typescript";
import {
  isSyntheticNode,
  followTypeclassSymbol,
  typeclassKeyName,
  sameTypeclassRef,
  isDeclaredOnlyInDefaultLib,
  resolveModuleInProgram,
  unresolvedImportRef,
  typeclassPackageOfSpecifier,
  packageModule,
  packageNameOfSourceFile,
  type MacroContext,
  type TypeclassRef,
} from "@typesugar/core";

// The identity itself lives in @typesugar/core (its syntax-activation scan
// needs it); re-exported here for the macros that resolve instances.
export {
  followTypeclassSymbol,
  typeclassKeyName,
  sameTypeclassRef,
  isDeclaredOnlyInDefaultLib,
  type TypeclassRef,
};

/** A typeclass reference, or a bare name (a reference with no declaration). */
export type TypeclassArg = string | TypeclassRef;

/** {@link TypeclassArg} as a {@link TypeclassRef}. */
export function typeclassRefOf(tc: TypeclassArg): TypeclassRef {
  return typeof tc === "string" ? { name: tc } : tc;
}

/**
 * Whether an instance whose typeclass is `instance` (its declaration, if the
 * scanner resolved one, and its name) is an instance of `wanted`: the
 * instance's typeclass as a reference, compared by {@link sameTypeclassRef}
 * (by declaration; a `(module, name)` reference by the declaration's module
 * and name; else by name).
 */
export function isSameTypeclass(
  instance: {
    readonly typeclassName: string;
    readonly typeclass?: ts.Symbol;
    readonly typeclassModule?: string;
  },
  wanted: TypeclassRef
): boolean {
  return sameTypeclassRef(instanceTypeclassRef(instance), wanted);
}

/** An instance's typeclass as a {@link TypeclassRef}. */
export function instanceTypeclassRef(instance: {
  readonly typeclassName: string;
  readonly typeclass?: ts.Symbol;
  readonly typeclassModule?: string;
}): TypeclassRef {
  return {
    name: instance.typeclassName,
    symbol: instance.typeclass,
    module: instance.typeclass ? undefined : instance.typeclassModule,
  };
}

/** std's typeclasses that have to agree on which values are equal, by `(module, name)`. */
export const STD_EQ = { module: "@typesugar/std", name: "Eq" } satisfies TypeclassRef;
export const STD_HASH = { module: "@typesugar/std", name: "Hash" } satisfies TypeclassRef;

/**
 * std's do-notation typeclasses, by `(module, name)`: `seq:`/`yield:` and
 * `par:` look up instances of these declarations (an fp or user typeclass that
 * is also called `FlatMap` is a different typeclass).
 */
export const STD_FLATMAP: TypeclassRef = { module: "@typesugar/std", name: "FlatMap" };
export const STD_PAR_COMBINE: TypeclassRef = { module: "@typesugar/std", name: "ParCombine" };

/**
 * The typeclass a type reference's name denotes, by identity: the checker
 * follows imports, renames (`Eq as Equal`) and type aliases that forward to
 * another type to the typeclass's own declaration. Undefined when the name is
 * not a type here. Throws when the checker does (callers warn and degrade);
 * the caller skips synthetic nodes (CLAUDE.md).
 */
export function resolveTypeclassSymbol(
  checker: ts.TypeChecker,
  typeName: ts.EntityName
): ts.Symbol | undefined {
  return followTypeclassSymbol(checker, checker.getSymbolAtLocation(typeName));
}

/** `import("module").Name` (or `.Ns.Name`) as written in a tag. */
const IMPORT_TYPE_NAME =
  /^import\(\s*["']([^"']+)["']\s*\)\.([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)$/;

/**
 * The typeclass a name written at `location` denotes (`Eq` in an
 * `@impl Eq<Point>` tag, or a `@derive(Eq)` argument): the type that name
 * means in scope there, followed as {@link followTypeclassSymbol}, with the
 * name it is keyed by. A dotted name (`Std.Eq`) resolves its first segment in
 * scope and the rest as exports of that namespace; `import("mod").Eq` names
 * the export of a module, resolved from `location`'s file through `program`
 * (without a program, or in a host that can't resolve it, it is `(module,
 * name)`, as an import from an unresolved module is: {@link
 * unresolvedImportRef}). Undefined when the name means no type there, or `location` is synthetic (the checker cannot answer
 * for it, CLAUDE.md). Throws when the checker does; callers warn and degrade.
 */
export function resolveTypeclassNameAt(
  checker: ts.TypeChecker,
  name: string,
  location: ts.Node,
  program?: ts.Program
): TypeclassRef | undefined {
  if (isSyntheticNode(location)) return undefined;
  const imported = IMPORT_TYPE_NAME.exec(name);
  let sym: ts.Symbol | undefined;
  let rest: string[];
  if (imported) {
    // `import("@typesugar/std").Destructure`: the module, resolved from the
    // tag's file the way the program resolves its imports, then its export.
    // A library's `.d.ts` names a typeclass this way, because declaration
    // emit drops an import that only a JSDoc tag uses.
    const file = program && resolveModuleInProgram(program, imported[1], location.getSourceFile());
    rest = imported[2].split(".");
    if (file) {
      const head = rest.shift()!;
      const moduleSymbol = checker.getSymbolAtLocation(file);
      sym = moduleSymbol && checker.tryGetMemberInModuleExports(head, moduleSymbol);
    } else if (imported[1].startsWith(".")) {
      // A relative module that isn't there: a bundled `.d.ts` (tsup,
      // rollup-plugin-dts) merges the library's files into one and leaves
      // specifiers in comments alone. The typeclass is then declared in the
      // bundle itself, so the name is read in the tag's own scope, as a bare
      // tag's is (by declaration, below).
      sym = resolveFirstSegment(checker, rest, location);
    } else {
      // A host that can't resolve the module (the playground): `(module,
      // name)`, as for an unresolved import ({@link unresolvedImportRef}).
      const module = rest.length === 1 ? typeclassPackageOfSpecifier(imported[1]) : undefined;
      return module ? { name: rest[0], module } : undefined;
    }
  } else {
    rest = name.split(".");
    sym = resolveFirstSegment(checker, rest, location);
  }
  for (const part of rest) {
    if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
    sym = sym?.exports?.get(ts.escapeLeadingUnderscores(part));
  }
  const start = sym;
  const tc = followTypeclassSymbol(checker, start);
  // An import from a module the host can't resolve: `(module, name)`.
  if (!tc) return unresolvedImportRef(checker, start);
  // `resolveName` falls through to globals: a tag naming a typeclass the file
  // doesn't import (`@impl Range<Span>`) would otherwise resolve to lib.dom's
  // `Range`. A type declared only by the default lib is not a typeclass the
  // file names; it counts as unresolved.
  if (isDeclaredOnlyInDefaultLib(tc)) return undefined;
  return { name: typeclassKeyName(checker, start, tc), symbol: tc };
}

/**
 * The typeclass that a derivation strategy names, `(module, name)`, with its declaration: the
 * lookup of instances needs that to know which are the typeclass's own package's. `key` itself
 * where the file being expanded can't import the package, or that doesn't export the typeclass,
 * and in the package itself: its name may lead to its built files, not to the declaration here.
 */
export function typeclassOfKey(
  { typeChecker: checker, program, sourceFile }: MacroContext,
  key: TypeclassRef & { readonly module: string }
): TypeclassRef {
  if (packageNameOfSourceFile(sourceFile) === key.module) return key;
  const file = packageModule(program, key.module, sourceFile);
  const module = file && checker.getSymbolAtLocation(file);
  const exported = module && checker.tryGetMemberInModuleExports(key.name, module);
  const symbol = followTypeclassSymbol(checker, exported);
  return symbol ? { name: typeclassKeyName(checker, exported, symbol), symbol } : key;
}

/**
 * The symbol the first of `parts` names in scope at `location` (a namespace
 * when more parts follow, else a type), removing it from `parts`.
 */
function resolveFirstSegment(
  checker: ts.TypeChecker,
  parts: string[],
  location: ts.Node
): ts.Symbol | undefined {
  const first = parts.shift()!;
  return checker.resolveName(
    first,
    location,
    parts.length > 0
      ? ts.SymbolFlags.Namespace | ts.SymbolFlags.Alias
      : ts.SymbolFlags.Type | ts.SymbolFlags.Alias,
    false
  );
}

/**
 * The typeclass a type reference names (`Eq` in `: Eq<Point>` or
 * `derived<Eq<Point>>()`), by identity, with its key name; `(module, name)`
 * for an import from a module the host can't resolve; `{ name }` as written
 * when the checker resolves no type there. Throws when the checker
 * does.
 */
export function typeclassRefFromTypeName(
  checker: ts.TypeChecker,
  typeName: ts.EntityName
): TypeclassRef {
  const written = ts.isIdentifier(typeName) ? typeName.text : typeName.right.text;
  if (isSyntheticNode(typeName)) return { name: written };
  const start = checker.getSymbolAtLocation(typeName);
  const tc = followTypeclassSymbol(checker, start);
  if (tc) return { name: typeclassKeyName(checker, start, tc), symbol: tc };
  return unresolvedImportRef(checker, start) ?? { name: written };
}

/**
 * What `typeclass` extends for the same type (`Monoid<A> extends Semigroup<A>`), directly or not. Not
 * `Codec<A> extends Eq<A[]>`: a `Codec<P>` is no `Eq<P>`.
 */
export function extendedTypeclasses(
  checker: ts.TypeChecker,
  { symbol }: TypeclassRef
): readonly TypeclassRef[] {
  const type = symbol && checker.getDeclaredTypeOfSymbol(symbol);
  if (!type?.isClassOrInterface()) return [];
  return checker.getBaseTypes(type).flatMap((base) => {
    const [own] = checker.getTypeArguments(base as ts.TypeReference);
    if (!own || own !== type.typeParameters?.[0]) return [];
    const typeclass = { name: base.symbol.name, symbol: base.symbol };
    return [typeclass, ...extendedTypeclasses(checker, typeclass)];
  });
}

const symbolKeys = new WeakMap<ts.Symbol, string>();
let nextSymbolKey = 0;

/**
 * A string that is the same for two references exactly when
 * {@link sameTypeclassRef} holds for references with a declaration: a key for
 * caches that must not serve one typeclass's entry for a same-named other.
 * Unique per declaration (a counter per symbol), not derived from the name.
 */
export function typeclassCacheKey(ref: TypeclassRef): string {
  if (!ref.symbol) return `name:${ref.name}`;
  let key = symbolKeys.get(ref.symbol);
  if (!key) symbolKeys.set(ref.symbol, (key = `decl:${nextSymbolKey++}`));
  return key;
}

/**
 * `@impl` tags already reported as naming no typeclass in scope,
 * per program: the `@impl` macro and the instance scanner both read a file's
 * own tags, and the user is told once per build. Keyed by program, then by
 * the tag's statement, both weakly: a watch or language-service rebuild that
 * reuses an unchanged SourceFile (and so its nodes) has a new program, and
 * warns again, as the instance is still skipped.
 */
const reportedUnresolvedTags = new WeakMap<ts.Program, WeakSet<ts.Node>>();

/** True the first time `statement`'s unresolved tag is reported in `program`. */
export function firstUnresolvedTagReport(program: ts.Program, statement: ts.Node): boolean {
  let reported = reportedUnresolvedTags.get(program);
  if (!reported) {
    reported = new WeakSet();
    reportedUnresolvedTags.set(program, reported);
  }
  if (reported.has(statement)) return false;
  reported.add(statement);
  return true;
}

/** The warning for an `@impl` tag whose typeclass is no type in scope. */
export function unresolvedTagMessage(tag: string, typeclassName: string): string {
  return (
    `its @${tag} tag names '${typeclassName}', which is not a type in scope there, so it is ` +
    `not an instance; import (or \`import type\`) the typeclass the tag names`
  );
}
