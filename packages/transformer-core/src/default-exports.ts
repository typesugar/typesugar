/**
 * `export default interface Point { … }` with a companion (`namespace Point`,
 * from `@derive` or `@impl`). TypeScript doesn't merge a namespace with a
 * declaration that is itself the default export (TS2652), and removes an
 * interface from the JavaScript, the default export with it. So the default
 * export gets a statement of its own, which TypeScript's message suggests too:
 *
 *     interface Point { … }
 *     namespace Point { export const Eq = …; }
 *     export { Point as default };
 *
 * That export is a live binding, so it can stand before the namespace.
 */

import * as ts from "typescript";
import { isSyntheticNode } from "@typesugar/core";

type DefaultExported = (ts.InterfaceDeclaration | ts.ClassDeclaration) & {
  readonly name: ts.Identifier;
};

/** `statements` of a file, with each default-exported type that got a companion exported apart. */
export function separateDefaultExports(
  factory: ts.NodeFactory,
  statements: ts.Statement[]
): ts.Statement[] {
  const defaults = statements.filter(isDefaultExport);
  // `export default interface A` and `export default function f` in one file are a type and a
  // value under one name, and the value has it.
  const [target] = defaults;
  if (defaults.length !== 1 || !isNamedType(target)) return statements;
  // The declarations of one scope: the same name is the same type.
  const isCompanion = (s: ts.Statement): s is ts.ModuleDeclaration =>
    ts.isModuleDeclaration(s) && s.name.text === target.name.text && isSyntheticNode(s);
  if (!statements.some(isCompanion)) return statements;
  return statements.flatMap((s) => {
    if (isCompanion(s)) {
      return [factory.updateModuleDeclaration(s, withoutExport(s), s.name, s.body)];
    }
    if (s !== target) return [s];
    const modifiers = withoutExport(target);
    const declaration = ts.isClassDeclaration(target)
      ? factory.updateClassDeclaration(
          target,
          modifiers,
          target.name,
          target.typeParameters,
          target.heritageClauses,
          target.members
        )
      : factory.updateInterfaceDeclaration(
          target,
          modifiers?.filter(ts.isModifier),
          target.name,
          target.typeParameters,
          target.heritageClauses,
          target.members
        );
    const specifier = factory.createExportSpecifier(false, target.name.text, "default");
    const exported = factory.createExportDeclaration(
      undefined,
      false,
      factory.createNamedExports([specifier])
    );
    return [declaration, ts.setSourceMapRange(exported, ts.getSourceMapRange(target))];
  });
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(node) && !!node.modifiers?.some((m) => m.kind === kind);
}

function isDefaultExport(s: ts.Statement): boolean {
  return (
    hasModifier(s, ts.SyntaxKind.DefaultKeyword) ||
    (ts.isExportAssignment(s) && !s.isExportEquals) ||
    (ts.isExportDeclaration(s) &&
      !!s.exportClause &&
      ts.isNamedExports(s.exportClause) &&
      s.exportClause.elements.some((e) => e.name.text === "default"))
  );
}

function isNamedType(s: ts.Statement): s is DefaultExported {
  return (ts.isInterfaceDeclaration(s) || ts.isClassDeclaration(s)) && !!s.name;
}

function withoutExport(node: {
  readonly modifiers?: ts.NodeArray<ts.ModifierLike>;
}): ts.ModifierLike[] | undefined {
  return node.modifiers?.filter(
    ({ kind }) => kind !== ts.SyntaxKind.ExportKeyword && kind !== ts.SyntaxKind.DefaultKeyword
  );
}
