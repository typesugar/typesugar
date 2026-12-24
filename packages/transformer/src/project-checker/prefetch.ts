/**
 * Asks the usual questions about a file in a few messages, before the first macro
 * asks about it: the symbol of every name, the type of every expression, the
 * signature of every call, and what each alias stands for.
 */

import * as ts from "typescript";
import type { Api, Node7, Symbol7, Sync } from "./api.js";
import type { Nodes } from "./nodes.js";
import type { Questions } from "./questions.js";

const { SyntaxKind } = ts;

export function prefetch(
  file: ts.SourceFile,
  api: Api,
  checker7: Sync.Checker,
  nodes: Nodes,
  questions: Questions
): void {
  const { names, expressions, calls } = usualNodes(file);
  const known = (all: readonly ts.Node[]) =>
    all.flatMap((node) => {
      const node7 = nodes.of(node);
      return node7 ? [node7] : [];
    });

  const named = known(names);
  const symbols = questions.send("getSymbolAtLocation", () => checker7.getSymbolAtLocation(named));
  give("getSymbolAtLocation", named, symbols);

  const typed = known(expressions);
  const types = questions.send("getTypeAtLocation", () => checker7.getTypeAtLocation(typed));
  give("getTypeAtLocation", typed, types);

  const called = known(calls);
  const signatures = questions.send("getResolvedSignature", () =>
    api.process.batch(...called.map((node) => checker7.getResolvedSignature.gen(node)))
  );
  give("getResolvedSignature", called, signatures);

  const aliases = [...new Set(symbols)].filter(
    (symbol): symbol is Symbol7 =>
      !!symbol &&
      ((symbol.flags as number) & ts.SymbolFlags.Alias) !== 0 &&
      !questions.has("getAliasedSymbol", [symbol])
  );
  const targets = questions.send("getAliasedSymbol", () =>
    api.process.batch(...aliases.map((symbol) => checker7.getAliasedSymbol.gen(symbol)))
  );
  give("getAliasedSymbol", aliases, targets);

  function give(method: string, about: readonly (Node7 | Symbol7)[], answers: readonly unknown[]) {
    about.forEach((of, i) => questions.give(method, [of], answers[i]));
  }
}

function usualNodes(file: ts.SourceFile): Record<"names" | "expressions" | "calls", ts.Node[]> {
  const names: ts.Node[] = [];
  const expressions: ts.Node[] = [];
  const calls: ts.Node[] = [];
  const visit = (node: ts.Node, isInType: boolean): void => {
    const { kind, parent } = node;
    const isType = isInType || ts.isTypeNode(node);
    const isSpecifier =
      kind === SyntaxKind.StringLiteral &&
      (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent));
    if (isSpecifier || ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
      names.push(node);
    }
    if (!isType && ts.isExpression(node) && hasOwnType(node)) expressions.push(node);
    if (ts.isCallExpression(node)) calls.push(node);
    ts.forEachChild(node, (child) => visit(child, isType));
  };
  ts.forEachChild(file, (child) => visit(child, false));
  return { names, expressions, calls };
}

/** Is it more than a name that is being declared, or the `x` of `a.x`, whose type is that of `a.x`? */
function hasOwnType(node: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(node) || ts.isOmittedExpression(node)) return false;
  if (!ts.isIdentifier(node)) return true;
  const { parent } = node;
  const { isDeclarationName } = ts as unknown as { isDeclarationName(node: ts.Node): boolean };
  return (
    !isDeclarationName(node) &&
    !ts.isImportSpecifier(parent) &&
    !(ts.isPropertyAccessExpression(parent) && parent.name === node)
  );
}
