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
  typeclassModuleOf,
  type TypeclassRef,
} from "@typesugar/core";

// The identity itself lives in @typesugar/core (its syntax-activation scan
// needs it); re-exported here for the macros that resolve instances.
export { followTypeclassSymbol, typeclassKeyName, sameTypeclassRef, type TypeclassRef };

/** A typeclass reference, or a bare name (a reference with no declaration). */
export type TypeclassArg = string | TypeclassRef;

/** {@link TypeclassArg} as a {@link TypeclassRef}. */
export function typeclassRefOf(tc: TypeclassArg): TypeclassRef {
  return typeof tc === "string" ? { name: tc } : tc;
}

/**
 * Whether an instance whose typeclass is `instance` (its declaration, if the
 * scanner resolved one, and its name) is an instance of `wanted`: by symbol
 * when both sides have one; a `(module, name)` reference against a resolved
 * instance by the declaration's own module and name; else by name (see
 * {@link TypeclassRef}: only references made without a declaration lack one).
 */
export function isSameTypeclass(
  instance: { readonly typeclassName: string; readonly typeclass?: ts.Symbol },
  wanted: TypeclassRef
): boolean {
  if (wanted.symbol && instance.typeclass) return instance.typeclass === wanted.symbol;
  if (instance.typeclassName !== wanted.name) return false;
  if (wanted.module && instance.typeclass) {
    return typeclassModuleOf(instance.typeclass) === wanted.module;
  }
  return true;
}

/**
 * std's do-notation typeclasses, by `(module, name)`: `let:`/`yield:` and
 * `par:` look up instances of these declarations (an fp or user typeclass that
 * is also called `FlatMap` is a different typeclass). An instance whose
 * `@impl` tag names a `FlatMap` the scanner can't resolve still matches by
 * name until PEP-060 item 13 wave 3.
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
 * Whether every declaration of `symbol` is in a default lib file
 * (`lib.dom.d.ts`, `lib.es5.d.ts`, …, which carry `no-default-lib`): a global
 * a name in scope falls through to, never a typeclass.
 */
export function isDeclaredOnlyInDefaultLib(symbol: ts.Symbol): boolean {
  const decls = symbol.declarations;
  return !!decls?.length && decls.every((d) => d.getSourceFile().hasNoDefaultLib);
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
