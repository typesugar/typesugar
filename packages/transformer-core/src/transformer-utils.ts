/**
 * Pure utility functions used by the MacroTransformer.
 * These have no dependency on transformer state.
 */

import * as ts from "typescript";

const nodePrinter = ts.createPrinter();

/**
 * Safely get the text content of a node.
 * Unlike node.getText(), this works on synthetic nodes that don't have source positions.
 */
export function safeGetNodeText(node: ts.Node, sourceFile?: ts.SourceFile): string {
  if (ts.isIdentifier(node)) {
    return node.text;
  }
  try {
    return node.getText();
  } catch {
    // Fallback for synthetic nodes
    const sf = sourceFile ?? ts.createSourceFile("temp.ts", "", ts.ScriptTarget.Latest);
    return nodePrinter.printNode(ts.EmitHint.Unspecified, node, sf);
  }
}

export function isJavaScript(file: ts.SourceFile): boolean {
  return /\.[cm]?jsx?$/.test(file.fileName);
}

/** A statement like `"use strict";` or `"use client";`. */
export function isDirective(s: ts.Statement): boolean {
  return ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression);
}

/** How many directives `statements` starts with. One that isn't first any more is ignored. */
export function prologueLength(statements: readonly ts.Statement[]): number {
  const end = statements.findIndex((s) => !isDirective(s));
  return end < 0 ? statements.length : end;
}

/** Where the first statement goes that isn't an import: after the directives and the leading imports. */
export function endOfImports(statements: readonly ts.Statement[]): number {
  let end = prologueLength(statements);
  // A NotEmittedStatement is the placeholder with a removed macro import's comments.
  const isImport = (s: ts.Statement): boolean =>
    ts.isImportDeclaration(s) || s.kind === ts.SyntaxKind.NotEmittedStatement;
  while (end < statements.length && isImport(statements[end])) end++;
  return end;
}

/**
 * Check if a type is a primitive type (number, string, boolean, etc.)
 */
export function isPrimitiveType(type: ts.Type): boolean {
  const flags = type.flags;
  return !!(
    flags & ts.TypeFlags.Number ||
    flags & ts.TypeFlags.String ||
    flags & ts.TypeFlags.Boolean ||
    flags & ts.TypeFlags.BigInt ||
    flags & ts.TypeFlags.Null ||
    flags & ts.TypeFlags.Undefined ||
    flags & ts.TypeFlags.Void ||
    flags & ts.TypeFlags.Never ||
    flags & ts.TypeFlags.NumberLiteral ||
    flags & ts.TypeFlags.StringLiteral ||
    flags & ts.TypeFlags.BooleanLiteral ||
    flags & ts.TypeFlags.BigIntLiteral
  );
}

/** Callback type for recursive visiting from the transformer. */
export type VisitFn = (node: ts.Node) => ts.Node | ts.Node[];

export function createMacroErrorExpression(
  factory: ts.NodeFactory,
  message: string
): ts.Expression {
  return factory.createCallExpression(
    factory.createParenthesizedExpression(
      factory.createArrowFunction(
        undefined,
        undefined,
        [],
        undefined,
        factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
        factory.createBlock([
          factory.createThrowStatement(
            factory.createNewExpression(factory.createIdentifier("Error"), undefined, [
              factory.createStringLiteral(message),
            ])
          ),
        ])
      )
    ),
    undefined,
    []
  );
}

export function createMacroErrorStatement(factory: ts.NodeFactory, message: string): ts.Statement {
  return factory.createThrowStatement(
    factory.createNewExpression(factory.createIdentifier("Error"), undefined, [
      factory.createStringLiteral(message),
    ])
  );
}

export function updateNodeDecorators(
  factory: ts.NodeFactory,
  node: ts.Node,
  decorators: ts.Decorator[]
): ts.Node {
  const modifiers = decorators.length > 0 ? decorators : undefined;

  if (ts.isClassDeclaration(node)) {
    return factory.updateClassDeclaration(
      node,
      modifiers
        ? [...modifiers, ...(node.modifiers?.filter((m) => !ts.isDecorator(m)) ?? [])]
        : node.modifiers?.filter((m) => !ts.isDecorator(m)),
      node.name,
      node.typeParameters,
      node.heritageClauses,
      node.members
    );
  }

  if (ts.isFunctionDeclaration(node)) {
    return factory.updateFunctionDeclaration(
      node,
      modifiers
        ? [...modifiers, ...(node.modifiers?.filter((m) => !ts.isDecorator(m)) ?? [])]
        : node.modifiers?.filter((m) => !ts.isDecorator(m)),
      node.asteriskToken,
      node.name,
      node.typeParameters,
      node.parameters,
      node.type,
      node.body
    );
  }

  if (ts.isMethodDeclaration(node)) {
    return factory.updateMethodDeclaration(
      node,
      modifiers
        ? [...modifiers, ...(node.modifiers?.filter((m) => !ts.isDecorator(m)) ?? [])]
        : node.modifiers?.filter((m) => !ts.isDecorator(m)),
      node.asteriskToken,
      node.name,
      node.questionToken,
      node.typeParameters,
      node.parameters,
      node.type,
      node.body
    );
  }

  if (ts.isInterfaceDeclaration(node)) {
    return factory.updateInterfaceDeclaration(
      node,
      modifiers
        ? [...modifiers, ...(node.modifiers?.filter((m) => !ts.isDecorator(m)) ?? [])]
        : node.modifiers?.filter((m) => !ts.isDecorator(m)),
      node.name,
      node.typeParameters,
      node.heritageClauses,
      node.members
    );
  }

  if (ts.isTypeAliasDeclaration(node)) {
    return factory.updateTypeAliasDeclaration(
      node,
      modifiers
        ? [...modifiers, ...(node.modifiers?.filter((m) => !ts.isDecorator(m)) ?? [])]
        : node.modifiers?.filter((m) => !ts.isDecorator(m)),
      node.name,
      node.typeParameters,
      node.type
    );
  }

  const mods = (m: ts.NodeArray<ts.ModifierLike> | undefined): ts.ModifierLike[] | undefined =>
    modifiers
      ? [...modifiers, ...(m?.filter((x) => !ts.isDecorator(x)) ?? [])]
      : m?.filter((x) => !ts.isDecorator(x));

  if (ts.isPropertyDeclaration(node)) {
    return factory.updatePropertyDeclaration(
      node,
      mods(node.modifiers),
      node.name,
      node.questionToken ?? node.exclamationToken,
      node.type,
      node.initializer
    );
  }

  if (ts.isGetAccessorDeclaration(node)) {
    return factory.updateGetAccessorDeclaration(
      node,
      mods(node.modifiers),
      node.name,
      node.parameters,
      node.type,
      node.body
    );
  }

  if (ts.isSetAccessorDeclaration(node)) {
    return factory.updateSetAccessorDeclaration(
      node,
      mods(node.modifiers),
      node.name,
      node.parameters,
      node.body
    );
  }

  if (ts.isParameter(node)) {
    return factory.updateParameterDeclaration(
      node,
      mods(node.modifiers),
      node.dotDotDotToken,
      node.name,
      node.questionToken,
      node.type,
      node.initializer
    );
  }

  if (ts.isClassExpression(node)) {
    return factory.updateClassExpression(
      node,
      mods(node.modifiers),
      node.name,
      node.typeParameters,
      node.heritageClauses,
      node.members
    );
  }

  return node;
}
