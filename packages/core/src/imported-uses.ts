/**
 * Uses of a package's exports in one file, under whatever name the file
 * imports them (CLAUDE.md "What a name means in a file"): `unsafeRefine`,
 * `import { unsafeRefine as u }`, `TS.unsafeRefine`, or a project's own
 * re-export of it.
 */

import * as ts from "typescript";
import { declaredExportOf } from "./package-identity.js";

export class ImportedUses {
  /** Local names bound to one of the exports, and to a whole module. */
  private readonly named = new Set<string>();
  private readonly namespaces = new Set<string>();

  constructor(
    private readonly checker: ts.TypeChecker,
    file: ts.SourceFile,
    private readonly module: string,
    private readonly exports: ReadonlySet<string>
  ) {
    for (const statement of file.statements) {
      if (!ts.isImportDeclaration(statement)) continue;
      const bindings = statement.importClause?.namedBindings;
      if (!bindings) continue;
      if (ts.isNamespaceImport(bindings)) {
        this.namespaces.add(bindings.name.text);
        continue;
      }
      for (const { name } of bindings.elements) {
        if (this.exportOf(name)) this.named.add(name.text);
      }
    }
  }

  /** True when the file imports nothing `at` could find. */
  get isEmpty(): boolean {
    return this.named.size === 0 && this.namespaces.size === 0;
  }

  /** The export that `node` reads, called or not; undefined for anything else. */
  at(node: ts.Node): string | undefined {
    if (ts.isPropertyAccessExpression(node)) {
      return ts.isIdentifier(node.expression) && this.namespaces.has(node.expression.text)
        ? this.exportOf(node)
        : undefined;
    }
    return ts.isIdentifier(node) && this.named.has(node.text) && isRead(node)
      ? this.exportOf(node)
      : undefined;
  }

  private exportOf(name: ts.Expression): string | undefined {
    const target = declaredExportOf(this.checker, name);
    return target?.module === this.module && this.exports.has(target.name)
      ? target.name
      : undefined;
  }
}

/** Is `name` read here, not imported, exported again or used as a property name? */
function isRead(name: ts.Identifier): boolean {
  const { parent } = name;
  return !(
    ts.isImportSpecifier(parent) ||
    ts.isExportSpecifier(parent) ||
    ts.isTypeReferenceNode(parent) ||
    (ts.isPropertyAccessExpression(parent) && parent.name === name) ||
    (ts.isPropertyAssignment(parent) && parent.name === name)
  );
}
