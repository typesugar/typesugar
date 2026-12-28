/**
 * Can a type node from the checker's node builder be written at a place in a
 * file? Used where generated code writes a type the checker computed: the
 * annotations declaration emit adds (transformer's declaration-annotations.ts).
 */

import * as ts from "typescript";
import { symbolOfPrintedName } from "./checker-internals.js";

/**
 * Does every name `node` uses, resolved at `scope`, mean the symbol the
 * builder meant?
 *
 * The builder writes a symbol it can't reach from `scope` by its bare name
 * anyway (a class local to another function is `L`; a class expression's
 * constructor is `typeof Cls`). Such a type is not valid there.
 *
 * Each entity name's leftmost identifier is resolved by the checker
 * (`resolveName`) at `scope`, and compared by identity, after alias and
 * export-symbol resolution, with the symbol the builder wrote (`symbol` on
 * the identifiers it creates, an internal property: when it is absent, the
 * name must at least resolve). `self` is never accepted (`const Cls: typeof
 * Cls` is circular). `ownTypeParameters` resolve first (a function's own type
 * parameters, in scope in its return type though `scope` is outside it).
 * `hiddenValues` are names that mean another value once the type is written
 * there (a macro makes them parameters): neither `typeof x` nor `[x]` may read one.
 * Names the type node binds itself (type parameters of a function type,
 * mapped and `infer` types) are not looked up. `import("…")` types are
 * module-qualified and portable-type-node.ts has made them valid already.
 */
export function isTypeNodeNameableAt(
  checker: ts.TypeChecker,
  node: ts.TypeNode,
  scope: ts.Node,
  options: {
    readonly ownTypeParameters?: ReadonlyMap<string, ts.Symbol>;
    readonly self?: ts.Symbol;
    readonly hiddenValues?: ReadonlySet<string>;
  } = {}
): boolean {
  const bound = new Set<string>();
  const collectBound = (n: ts.Node): void => {
    if (ts.isTypeParameterDeclaration(n)) bound.add(n.name.text);
    ts.forEachChild(n, collectBound);
  };
  collectBound(node);
  const self = options.self ? canonicalSymbol(checker, options.self) : undefined;

  const resolves = (id: ts.Identifier, meaning: ts.SymbolFlags): boolean => {
    const name = id.text;
    if (bound.has(name)) return true;
    const resolved =
      options.ownTypeParameters?.get(name) ?? checker.resolveName(name, scope, meaning, false);
    if (!resolved) return false;
    const actual = canonicalSymbol(checker, resolved);
    if (self && actual === self) return false;
    const meant = symbolOfPrintedName(id);
    return !meant || canonicalSymbol(checker, meant) === actual;
  };

  let ok = true;
  const visit = (n: ts.Node): void => {
    if (!ok) return;
    if (ts.isImportTypeNode(n)) {
      n.typeArguments?.forEach(visit);
      return;
    }
    if (ts.isTypeReferenceNode(n)) {
      const qualified = !ts.isIdentifier(n.typeName);
      if (
        !resolves(
          leftmostIdentifier(n.typeName),
          qualified ? ts.SymbolFlags.Namespace : ts.SymbolFlags.Type
        )
      ) {
        ok = false;
        return;
      }
    } else if (ts.isComputedPropertyName(n)) {
      let key = n.expression;
      while (ts.isPropertyAccessExpression(key)) key = key.expression;
      if (ts.isIdentifier(key) && options.hiddenValues?.has(key.text)) {
        ok = false;
        return;
      }
    } else if (ts.isTypeQueryNode(n)) {
      if (
        options.hiddenValues?.has(leftmostIdentifier(n.exprName).text) ||
        !resolves(leftmostIdentifier(n.exprName), ts.SymbolFlags.Value | ts.SymbolFlags.Namespace)
      ) {
        ok = false;
        return;
      }
    } else if (ts.isExpressionWithTypeArguments(n) && ts.isIdentifier(n.expression)) {
      if (!resolves(n.expression, ts.SymbolFlags.Type | ts.SymbolFlags.Namespace)) {
        ok = false;
        return;
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return ok;
}

/** `A` in `A.B.C`. */
export function leftmostIdentifier(name: ts.EntityName): ts.Identifier {
  return ts.isIdentifier(name) ? name : leftmostIdentifier(name.left);
}

/** `symbol` with aliases followed and a local symbol mapped to its export. */
export function canonicalSymbol(checker: ts.TypeChecker, symbol: ts.Symbol): ts.Symbol {
  const aliased = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  return checker.getExportSymbolOfSymbol(aliased);
}
