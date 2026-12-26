/**
 * Exports of a type that a derive or an `@impl` gives a companion (`namespace
 * Point`), where TypeScript would leave the companion out or read it too early.
 *
 * `export default interface Point { … }`: TypeScript doesn't merge a namespace
 * with a declaration that is itself the default export (TS2652), and removes an
 * interface from the JavaScript, the default export with it. So the default
 * export gets a statement of its own, which TypeScript's message suggests too:
 *
 *     interface Point { … }
 *     namespace Point { export const Eq = …; }
 *     export { Point as default };
 *
 * That export is a live binding, so it can stand before the namespace. `export
 * default Point;`, `export default Shop.Item;` and `import Item = Shop.Item;` read
 * the namespace where they stand, so they go after it.
 */

import * as ts from "typescript";
import { isDerivedValueName } from "@typesugar/macros";

type Named = (ts.InterfaceDeclaration | ts.ClassDeclaration | ts.FunctionDeclaration) & {
  readonly name: ts.Identifier;
};

/** The statements of a file, with its exports of types that got a companion as above. */
export function withCompanionExports(
  factory: ts.NodeFactory,
  checker: ts.TypeChecker,
  statements: ts.Statement[]
): ts.Statement[] {
  const separate = separateDefaultExport(factory, statements);
  return afterNamespaces(
    separate.map((s) => exportedByName(factory, checker, s)),
    checker
  );
}

function asDefault(factory: ts.NodeFactory, name: ts.Identifier, from: ts.Statement): ts.Statement {
  // The emit asks what the source's `name` is: it exports a function before the rest.
  const local = ts.setOriginalNode(factory.createIdentifier(name.text), name);
  const specifier = factory.createExportSpecifier(false, local, "default");
  const made = factory.createExportDeclaration(
    undefined,
    false,
    factory.createNamedExports([specifier])
  );
  return ts.setSourceMapRange(made, ts.getSourceMapRange(from));
}

/** `export default interface Point`, apart from its export. */
function separateDefaultExport(
  factory: ts.NodeFactory,
  statements: ts.Statement[]
): ts.Statement[] {
  const defaults = statements.filter(isDefaultExport);
  // `export default interface A` and `export default function f` in one file are a type and a
  // value under one name, and the value has it.
  if (defaults.length === 0 || !defaults.every(isNamed)) return statements;
  const [first] = defaults;
  const { text } = first.name;
  // The declarations of one scope: the same name is the same type.
  if (defaults.some((d) => d.name.text !== text)) return statements;
  const gotValue = (s: ts.Statement): s is ts.ModuleDeclaration =>
    ts.isModuleDeclaration(s) && s.name.text === text && ts.getParseTreeNode(s) !== s;
  if (!statements.some(gotValue)) return statements;
  return statements.flatMap((s) => {
    if (gotValue(s)) {
      return [factory.updateModuleDeclaration(s, withoutExport(s), s.name, s.body)];
    }
    if (!defaults.includes(s as Named)) return [s];
    const declaration = withoutModifiers(factory, s as Named);
    return s === first ? [declaration, asDefault(factory, first.name, s)] : [declaration];
  });
}

function withoutModifiers(factory: ts.NodeFactory, s: Named): ts.Statement {
  const modifiers = withoutExport(s);
  if (ts.isInterfaceDeclaration(s)) {
    return factory.updateInterfaceDeclaration(
      s,
      modifiers?.filter(ts.isModifier),
      s.name,
      s.typeParameters,
      s.heritageClauses,
      s.members
    );
  }
  if (ts.isClassDeclaration(s)) {
    return factory.updateClassDeclaration(
      s,
      modifiers,
      s.name,
      s.typeParameters,
      s.heritageClauses,
      s.members
    );
  }
  return factory.updateFunctionDeclaration(
    s,
    modifiers?.filter(ts.isModifier),
    s.asteriskToken,
    s.name,
    s.typeParameters,
    s.parameters,
    s.type,
    s.body
  );
}

/**
 * `export default Point`, `export default Shop.Item` and `export = Point`, which name such a type:
 * a statement of our own, because TypeScript leaves out one of the source that exports a type.
 */
function exportedByName(
  factory: ts.NodeFactory,
  checker: ts.TypeChecker,
  s: ts.Statement
): ts.Statement {
  if (!ts.isExportAssignment(s) || ts.getParseTreeNode(s) !== s) return s;
  const { expression: value, isExportEquals } = s;
  if (!firstName(value) || !isDerivedValueName(checker, value)) return s;
  const made = factory.createExportAssignment(undefined, isExportEquals, value);
  return ts.setCommentRange(ts.setSourceMapRange(made, ts.getSourceMapRange(s)), s);
}

/** Below the last `namespace Shop`: `export default Shop`, or `Shop.Item`, and `import Item = Shop.Item`. */
function afterNamespaces(statements: ts.Statement[], checker: ts.TypeChecker): ts.Statement[] {
  /** Where the value of a name is there: after the last block, for a namespace. */
  const readyAt = new Map<string, number>();
  statements.forEach((s, at) => {
    if (ts.isModuleDeclaration(s)) readyAt.set(s.name.text, at);
  });
  const moved = new Map<ts.Statement, number>();
  statements.forEach((s, at) => {
    const read = namespaceRead(s, checker);
    const ready = read === undefined ? undefined : readyAt.get(read);
    if (ready === undefined || ready <= at) return;
    moved.set(s, ready);
    // Another alias can read this one.
    if (ts.isImportEqualsDeclaration(s)) readyAt.set(s.name.text, ready);
  });
  if (moved.size === 0) return statements;
  return statements.flatMap((s, at) => [
    ...(moved.has(s) ? [] : [s]),
    ...[...moved].filter(([, ready]) => ready === at).map(([m]) => m),
  ]);
}

/** The `Shop` whose derived companion `s` reads where it stands. */
function namespaceRead(s: ts.Statement, checker: ts.TypeChecker): string | undefined {
  if (ts.isExportAssignment(s) && !s.isExportEquals && ts.getParseTreeNode(s) !== s) {
    return firstName(s.expression);
  }
  if (!ts.isImportEqualsDeclaration(s) || s.isTypeOnly) return undefined;
  const { moduleReference: from } = s;
  if (ts.isExternalModuleReference(from) || !isDerivedValueName(checker, from)) return undefined;
  return firstName(from);
}

/** `Shop`, of `Shop.Item`. */
function firstName(name: ts.Node): string | undefined {
  while (ts.isPropertyAccessExpression(name)) name = name.expression;
  while (ts.isQualifiedName(name)) name = name.left;
  return ts.isIdentifier(name) ? name.text : undefined;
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

function isNamed(s: ts.Statement): s is Named {
  return (
    (ts.isInterfaceDeclaration(s) || ts.isClassDeclaration(s) || ts.isFunctionDeclaration(s)) &&
    !!s.name
  );
}

function withoutExport(node: {
  readonly modifiers?: ts.NodeArray<ts.ModifierLike>;
}): ts.ModifierLike[] | undefined {
  return node.modifiers?.filter(
    ({ kind }) => kind !== ts.SyntaxKind.ExportKeyword && kind !== ts.SyntaxKind.DefaultKeyword
  );
}
