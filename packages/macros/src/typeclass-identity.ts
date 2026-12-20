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
import { isSyntheticNode } from "@typesugar/core";

/**
 * The typeclass an instance lookup is for. `symbol` is the typeclass's
 * declaration ({@link followTypeclassSymbol}); an instance matches when its
 * own typeclass is that symbol. `name` is what messages call it
 * ({@link typeclassKeyName}).
 *
 * A reference without a `symbol` matches instances by name. Only callers
 * that do not know the declaration yet pass one: operator and method sugar,
 * which know the activated typeclass only by its marker's name until
 * PEP-060 item 13 wave 2, and derivation strategies, registered by name
 * until wave 3. Likewise an instance whose typeclass the scanner could not
 * resolve (an `@impl TC<T>` tag naming a type that is not in scope at the
 * declaration) is matched by name. Waves 2 and 3 remove both.
 */
export interface TypeclassRef {
  readonly name: string;
  readonly symbol?: ts.Symbol;
}

/** A typeclass reference, or a bare name (a reference with no declaration). */
export type TypeclassArg = string | TypeclassRef;

/** {@link TypeclassArg} as a {@link TypeclassRef}. */
export function typeclassRefOf(tc: TypeclassArg): TypeclassRef {
  return typeof tc === "string" ? { name: tc } : tc;
}

/**
 * Whether an instance whose typeclass is `instance` (its declaration, if the
 * scanner resolved one, and its name) is an instance of `wanted`: by symbol
 * when both sides have one, else by name (see {@link TypeclassRef}).
 */
export function isSameTypeclass(
  instance: { readonly typeclassName: string; readonly typeclass?: ts.Symbol },
  wanted: TypeclassRef
): boolean {
  if (wanted.symbol && instance.typeclass) return instance.typeclass === wanted.symbol;
  return instance.typeclassName === wanted.name;
}

/** {@link isSameTypeclass} for two references. */
export function sameTypeclassRef(a: TypeclassRef, b: TypeclassRef): boolean {
  if (a.symbol && b.symbol) return a.symbol === b.symbol;
  return a.name === b.name;
}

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

/** {@link resolveTypeclassSymbol} from a symbol already looked up (import aliases followed). */
export function followTypeclassSymbol(
  checker: ts.TypeChecker,
  symbol: ts.Symbol | undefined
): ts.Symbol | undefined {
  let sym = symbol;
  if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
  if (!sym || !(sym.flags & ts.SymbolFlags.Type)) return undefined;
  // `type Clone<A> = std.Clone<A>` → std's `Clone` (bounded: aliases of aliases).
  for (let i = 0; i < 8 && sym.flags & ts.SymbolFlags.TypeAlias; i++) {
    const t = checker.getDeclaredTypeOfSymbol(sym);
    const next: ts.Symbol | undefined =
      t.aliasSymbol && t.aliasSymbol !== sym ? t.aliasSymbol : t.symbol;
    const named = ts.SymbolFlags.Interface | ts.SymbolFlags.Class | ts.SymbolFlags.TypeAlias;
    if (!next || next === sym || !(next.flags & named)) break;
    sym = next;
  }
  return sym;
}

/**
 * The typeclass a name written at `location` denotes (`Eq` in an
 * `@impl Eq<Point>` tag, or a `@derive(Eq)` argument): the type that name
 * means in scope there, followed as {@link followTypeclassSymbol}, with the
 * name it is keyed by. A dotted name (`Std.Eq`) resolves its first segment in
 * scope and the rest as exports of that namespace. Undefined when the name
 * means no type there, or `location` is synthetic (the checker cannot answer
 * for it, CLAUDE.md). Throws when the checker does; callers warn and degrade.
 */
export function resolveTypeclassNameAt(
  checker: ts.TypeChecker,
  name: string,
  location: ts.Node
): TypeclassRef | undefined {
  if (isSyntheticNode(location)) return undefined;
  const [first, ...rest] = name.split(".");
  let sym: ts.Symbol | undefined = checker.resolveName(
    first,
    location,
    rest.length > 0
      ? ts.SymbolFlags.Namespace | ts.SymbolFlags.Alias
      : ts.SymbolFlags.Type | ts.SymbolFlags.Alias,
    false
  );
  for (const part of rest) {
    if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
    sym = sym?.exports?.get(ts.escapeLeadingUnderscores(part));
  }
  const start = sym;
  const tc = followTypeclassSymbol(checker, start);
  // `resolveName` falls through to globals: a tag naming a typeclass the file
  // doesn't import (`@impl Range<Span>`) would otherwise resolve to lib.dom's
  // `Range`. A type declared only by the default lib is not a typeclass the
  // file names; it counts as unresolved.
  if (!tc || isDeclaredOnlyInDefaultLib(tc)) return undefined;
  return { name: typeclassKeyName(checker, start, tc), symbol: tc };
}

/**
 * Whether every declaration of `symbol` is in a default lib file: a global a
 * name in scope falls through to, never a typeclass.
 */
export function isDeclaredOnlyInDefaultLib(symbol: ts.Symbol): boolean {
  const decls = symbol.declarations;
  return !!decls?.length && decls.every((d) => isDefaultLibFile(d.getSourceFile()));
}

/**
 * A TypeScript lib file (`lib.dom.d.ts`, `lib.es5.d.ts`, …). TypeScript 5
 * marks them `no-default-lib`; TypeScript 6 dropped that directive, so a lib
 * file is also recognised as what it is: a global declaration script (no
 * imports or exports) named `lib.<name>.d.ts`. The program isn't at hand
 * here (`program.isSourceFileDefaultLibrary` only knows the root lib file
 * anyway), and in the playground there is no lib directory to compare with.
 */
function isDefaultLibFile(sf: ts.SourceFile): boolean {
  if (sf.hasNoDefaultLib) return true;
  if (!sf.isDeclarationFile || ts.isExternalModule(sf)) return false;
  return /(?:^|[\\/])lib(?:\.[\w-]+)*\.d\.ts$/.test(sf.fileName);
}

/**
 * The name a typeclass is keyed by in messages and generated names, for the
 * typeclass {@link followTypeclassSymbol} resolved from `start`: its
 * declaration's own name, except when a `.d.ts` bundler renamed the
 * declaration to avoid a clash and re-exported it under the real name.
 * @typesugar/sql's dist declares `interface Read$1<A>` and exports
 * `Read$1 as Read` (its legacy `meta.ts` also declares a `Read`). The renamed
 * name is recognised only through the export specifier on the alias chain
 * from `start` that really is this declaration (`Read$1 as Read`, in a
 * declaration file), not by the spelling alone.
 */
export function typeclassKeyName(
  checker: ts.TypeChecker,
  start: ts.Symbol | undefined,
  resolved: ts.Symbol
): string {
  const own = resolved.name;
  const renamed = /^(.+)\$\d+$/.exec(own);
  if (!renamed) return own;
  if (!resolved.declarations?.length) return own;
  if (!resolved.declarations.every((d) => d.getSourceFile().isDeclarationFile)) return own;
  let sym = start;
  for (let i = 0; i < 16 && sym && sym.flags & ts.SymbolFlags.Alias; i++) {
    for (const d of sym.declarations ?? []) {
      if (
        ts.isExportSpecifier(d) &&
        d.getSourceFile().isDeclarationFile &&
        d.propertyName &&
        ts.isIdentifier(d.propertyName) &&
        d.propertyName.text === own &&
        ts.isIdentifier(d.name) &&
        d.name.text === renamed[1]
      ) {
        return renamed[1];
      }
    }
    sym = checker.getImmediateAliasedSymbol(sym);
  }
  return own;
}

/**
 * The typeclass a type reference names (`Eq` in `: Eq<Point>` or
 * `derived<Eq<Point>>()`), by identity, with its key name; `{ name }` as
 * written when the checker resolves no type there. Throws when the checker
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
  return tc ? { name: typeclassKeyName(checker, start, tc), symbol: tc } : { name: written };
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
