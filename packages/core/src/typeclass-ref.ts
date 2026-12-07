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
 * Outside a program (the built-in seeds, a host without module resolution
 * such as the playground) a typeclass is named by `(module, name)`: the
 * package that declares it and its declared name.
 *
 * @packageDocumentation
 */

import * as ts from "typescript";

/**
 * A typeclass. `symbol` is its declaration ({@link followTypeclassSymbol});
 * `name` is what messages call it ({@link typeclassKeyName}); `module`, for a
 * reference with no declaration, is the package that declares it.
 *
 * A reference without a `symbol` matches by `(module, name)` when both sides
 * name a module, else by name. Only references made where the checker has no
 * declaration lack one: a syntax marker imported in a host that can't resolve
 * the module (the playground), the built-in seeds, derivation strategies
 * (until PEP-060 item 13 wave 3), and an instance whose typeclass the scanner
 * could not resolve.
 */
export interface TypeclassRef {
  readonly name: string;
  readonly symbol?: ts.Symbol;
  readonly module?: string;
}

/** Whether `a` and `b` are the same typeclass (see {@link TypeclassRef}). */
export function sameTypeclassRef(a: TypeclassRef, b: TypeclassRef): boolean {
  if (a.symbol && b.symbol) return a.symbol === b.symbol;
  if (a.name !== b.name) return false;
  return !a.module || !b.module || a.module === b.module;
}

/**
 * A set of typeclasses compared as {@link sameTypeclassRef}: by declaration,
 * or by `(module, name)` for a reference with none. Iterates in insertion
 * order.
 */
export class TypeclassRefSet implements Iterable<TypeclassRef> {
  private readonly refs: TypeclassRef[] = [];

  constructor(refs: Iterable<TypeclassRef> = []) {
    for (const r of refs) this.add(r);
  }

  /** Add `ref`, unless the same typeclass is already in the set. */
  add(ref: TypeclassRef): this {
    if (!this.has(ref)) this.refs.push(ref);
    return this;
  }

  has(ref: TypeclassRef): boolean {
    return this.refs.some((r) => sameTypeclassRef(r, ref));
  }

  get size(): number {
    return this.refs.length;
  }

  [Symbol.iterator](): Iterator<TypeclassRef> {
    return this.refs[Symbol.iterator]();
  }
}

/**
 * The typeclass a symbol denotes: an import alias is followed to its target,
 * and a type alias that forwards to another named type
 * (`type Clone<A> = std.Clone<A>`) to that type. Undefined when the symbol is
 * not a type. Throws when the checker does (callers warn and degrade).
 */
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

/** `{ name, symbol }` for a symbol followed from `start`, or undefined when it is not a type. */
export function typeclassRefOfSymbol(
  checker: ts.TypeChecker,
  start: ts.Symbol | undefined
): TypeclassRef | undefined {
  const tc = followTypeclassSymbol(checker, start);
  return tc ? { name: typeclassKeyName(checker, start, tc), symbol: tc } : undefined;
}

const packageNameCache = new Map<string, string | null>();

/**
 * The `name` of the nearest package.json at or above `dir`, if any. Undefined
 * in a host with no file system (the playground).
 */
export function packageNameAt(dir: string): string | undefined {
  if (!ts.sys?.fileExists) return undefined;
  const seen: string[] = [];
  let d = dir;
  for (;;) {
    const cached = packageNameCache.get(d);
    if (cached !== undefined) {
      for (const s of seen) packageNameCache.set(s, cached);
      return cached ?? undefined;
    }
    seen.push(d);
    const pj = `${d}/package.json`;
    if (ts.sys.fileExists(pj)) {
      let name: string | null = null;
      try {
        const parsed = JSON.parse(ts.sys.readFile(pj) ?? "{}") as { name?: unknown };
        if (typeof parsed.name === "string") name = parsed.name;
      } catch {
        name = null; // an unreadable package.json names no package
      }
      for (const s of seen) packageNameCache.set(s, name);
      return name ?? undefined;
    }
    const parent = d.replace(/\/[^/]*$/, "");
    if (!parent || parent === d) {
      for (const s of seen) packageNameCache.set(s, null);
      return undefined;
    }
    d = parent;
  }
}

/**
 * The module that declares a typeclass, for matching it against a
 * `(module, name)` registration: the nearest package.json's name above its
 * declaration, or the declaration's file path outside any package.
 */
export function typeclassModuleOf(symbol: ts.Symbol): string | undefined {
  const file = symbol.declarations?.[0]?.getSourceFile().fileName;
  if (!file) return undefined;
  return packageNameAt(file.slice(0, file.lastIndexOf("/"))) ?? file;
}
