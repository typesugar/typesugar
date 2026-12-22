/**
 * Uses of a package's exports in one file, however the file reaches them:
 * `unsafeRefine`, `import { unsafeRefine as u }`, `TS.unsafeRefine`,
 * `TS["unsafeRefine"]`, `const { unsafeRefine } = TS`, a dynamic `import()`, or
 * a project's own re-export of any of these.
 *
 * Decided by the declaration each name or property resolves to (CLAUDE.md
 * "Deciding what a type is: by identity, not by name"), not by the forms an
 * import can take: a property of a module object is the module's export,
 * whatever expression the object came from.
 */

import * as ts from "typescript";
import { isSyntheticNode } from "./ast-utils.js";
import { declaredExportOfSymbol } from "./package-identity.js";

export class ImportedUses {
  /** Names imported by themselves that are one of the exports. */
  private readonly named = new Set<string>();
  private readonly found = new Map<ts.Symbol, string | undefined>();

  /** True when the file imports nothing, so that no name in it can be one. */
  readonly isEmpty: boolean;

  constructor(
    private readonly checker: ts.TypeChecker,
    file: ts.SourceFile,
    private readonly module: string,
    private readonly exports: ReadonlySet<string>
  ) {
    // What the program resolved, `import()` calls included.
    const { imports } = file as { imports?: readonly unknown[] };
    this.isEmpty = imports?.length === 0;
    for (const statement of file.statements) {
      if (!ts.isImportDeclaration(statement) || !statement.importClause) continue;
      const { name, namedBindings } = statement.importClause;
      const names = [
        ...(name ? [name] : []),
        ...(namedBindings && ts.isNamedImports(namedBindings)
          ? namedBindings.elements.map((e) => e.name)
          : []),
      ];
      for (const local of names) {
        if (this.exportOf(checker.getSymbolAtLocation(local))) this.named.add(local.text);
      }
    }
  }

  /**
   * The export that `node` reads, called or not; undefined for anything else.
   * A destructuring (`const { unsafeRefine: u } = TS`) reads it at the binding.
   */
  at(node: ts.Node): string | undefined {
    if (isSyntheticNode(node)) return undefined;
    if (ts.isIdentifier(node)) {
      return this.named.has(node.text) && isRead(node)
        ? this.exportOf(this.checker.getSymbolAtLocation(node))
        : undefined;
    }
    if (ts.isPropertyAccessExpression(node)) {
      return this.exportOf(this.checker.getSymbolAtLocation(node.name));
    }
    if (ts.isElementAccessExpression(node)) {
      return ts.isStringLiteralLike(node.argumentExpression)
        ? this.exportOf(this.checker.getSymbolAtLocation(node.argumentExpression))
        : undefined;
    }
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const name = node.propertyName ?? node.name;
      if (node.dotDotDotToken || !(ts.isIdentifier(name) || ts.isStringLiteralLike(name))) {
        return undefined;
      }
      const from = this.checker.getTypeAtLocation(node.parent);
      return this.exportOf(this.checker.getPropertyOfType(from, name.text));
    }
    return undefined;
  }

  private exportOf(symbol: ts.Symbol | undefined): string | undefined {
    if (!symbol) return undefined;
    if (!this.found.has(symbol)) {
      const target = declaredExportOfSymbol(this.checker, symbol);
      const isOne = target?.module === this.module && this.exports.has(target.name);
      this.found.set(symbol, isOne ? target.name : undefined);
    }
    return this.found.get(symbol);
  }
}

/** Is `name` read here, not imported, exported again or used as a property name? */
function isRead(name: ts.Identifier): boolean {
  const { parent } = name;
  return !(
    ts.isImportSpecifier(parent) ||
    ts.isImportClause(parent) ||
    ts.isExportSpecifier(parent) ||
    ts.isTypeReferenceNode(parent) ||
    (ts.isBindingElement(parent) && parent.initializer !== name) ||
    (ts.isPropertyAccessExpression(parent) && parent.name === name) ||
    (ts.isPropertyAssignment(parent) && parent.name === name)
  );
}
