/**
 * Uses of a package's exports in one file, however the file reaches them:
 * `unsafeRefine`, `import { unsafeRefine as u }`, `TS.unsafeRefine`,
 * `TS["unsafeRefine"]`, `const { unsafeRefine } = TS`, `import u = TS.unsafeRefine`,
 * a dynamic `import()`, an object `{ unsafeRefine }`, or a project's own
 * re-export of any of these.
 *
 * Decided by the declaration each name or property resolves to (CLAUDE.md
 * "Deciding what a type is: by identity, not by name"), not by the forms an
 * import can take: a property of a module object is the module's export,
 * whatever expression the object came from.
 */

import * as ts from "typescript";
import { isSyntheticNode } from "./ast-utils.js";
import { declaringFiles } from "./checker-internals.js";
import { declaredExportOfSymbol } from "./package-identity.js";
import { collectedFrom } from "./program-internals.js";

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
    this.isEmpty = collectedFrom(file).imports?.length === 0;
    for (const statement of file.statements) {
      if (ts.isImportEqualsDeclaration(statement)) {
        if (this.exportOf(checker.getSymbolAtLocation(statement.name))) {
          this.named.add(statement.name.text);
        }
        continue;
      }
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
   * A destructuring (`const { unsafeRefine: u } = TS`) reads it at the binding,
   * or at the property of an assignment pattern (`({ unsafeRefine: u } = TS)`).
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
      // `TS["unsafeRefine"]`, and `TS[k]` where `k` is a const.
      const key = this.checker.getTypeAtLocation(node.argumentExpression);
      return key.isStringLiteral()
        ? this.exportIn(this.checker.getTypeAtLocation(node.expression), key.value)
        : undefined;
    }
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const name = node.propertyName ?? node.name;
      if (node.dotDotDotToken || !(ts.isIdentifier(name) || ts.isStringLiteralLike(name))) {
        return undefined;
      }
      return this.exportIn(this.checker.getTypeAtLocation(node.parent), name.text);
    }
    if (
      (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
      ts.isIdentifier(node.name) &&
      isAssignmentPattern(node.parent)
    ) {
      return this.exportOf(this.checker.getPropertySymbolOfDestructuringAssignment(node.name));
    }
    return undefined;
  }

  /** The export that property `name` of a value of type `from` is. */
  private exportIn(from: ts.Type, name: string): string | undefined {
    return this.exportOf(this.checker.getPropertyOfType(from, name));
  }

  /** What a property written `{ unsafeRefine }` holds; any other symbol as it is. */
  private heldBy(symbol: ts.Symbol): ts.Symbol {
    // Only an expression has a `{ name }`, and a declaration file has none.
    if (declaringFiles(symbol).every((f) => f.isDeclarationFile)) return symbol;
    const declaration = symbol.valueDeclaration;
    return (
      (declaration &&
        ts.isShorthandPropertyAssignment(declaration) &&
        !isSyntheticNode(declaration) &&
        this.checker.getShorthandAssignmentValueSymbol(declaration)) ||
      symbol
    );
  }

  private exportOf(symbol: ts.Symbol | undefined): string | undefined {
    if (!symbol) return undefined;
    if (!this.found.has(symbol)) {
      const isWanted = (module: string, name: string) =>
        module === this.module && this.exports.has(name);
      const target = declaredExportOfSymbol(this.checker, this.heldBy(symbol), isWanted);
      this.found.set(symbol, target?.name);
    }
    return this.found.get(symbol);
  }
}

/** Is `literal` the left side of a destructuring assignment, or a part of one? */
function isAssignmentPattern(literal: ts.Node): boolean {
  let node = literal;
  for (;;) {
    const { parent } = node;
    if (ts.isBinaryExpression(parent)) {
      return parent.left === node && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
    }
    if (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) {
      return parent.initializer === node;
    }
    if (
      !ts.isParenthesizedExpression(parent) &&
      !ts.isArrayLiteralExpression(parent) &&
      !ts.isObjectLiteralExpression(parent) &&
      !ts.isSpreadElement(parent) &&
      !ts.isSpreadAssignment(parent) &&
      !(ts.isPropertyAssignment(parent) && parent.initializer === node)
    ) {
      return false;
    }
    node = parent;
  }
}

/** Is `name` read here, not imported, exported again or used as a property name? */
function isRead(name: ts.Identifier): boolean {
  const { parent } = name;
  return !(
    ts.isImportSpecifier(parent) ||
    ts.isImportClause(parent) ||
    ts.isImportEqualsDeclaration(parent) ||
    ts.isQualifiedName(parent) ||
    ts.isExportSpecifier(parent) ||
    ts.isTypeReferenceNode(parent) ||
    (ts.isBindingElement(parent) && parent.initializer !== name) ||
    (ts.isPropertyAccessExpression(parent) && parent.name === name) ||
    (ts.isPropertyAssignment(parent) && parent.name === name)
  );
}
