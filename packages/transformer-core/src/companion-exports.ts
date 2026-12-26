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
 * the namespace where they stand, so one above it goes below it.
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
  return belowWhatTheyRead(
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
  // The last one: an overload has to be right before the next one.
  const last = defaults[defaults.length - 1];
  const { text } = last.name;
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
    return s === last ? [declaration, asDefault(factory, last.name, s)] : [declaration];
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
  if (!pathOf(value) || !isDerivedValueName(checker, value)) return s;
  const made = factory.createExportAssignment(undefined, isExportEquals, value);
  return ts.setCommentRange(ts.setSourceMapRange(made, ts.getSourceMapRange(s)), s);
}

/**
 * `export default Shop`, or `Shop.Item`, and `import Item = Shop.Item` below the first
 * `namespace Shop` that makes what they read a value. One that is below it stays where it is,
 * for what uses it: a later `namespace Shop` adds to the same object.
 */
function belowWhatTheyRead(statements: ts.Statement[], checker: ts.TypeChecker): ts.Statement[] {
  const reads = new Map<ts.Statement, Path>();
  for (const s of statements) {
    const path = pathRead(s, checker);
    if (path) reads.set(s, path);
  }
  const placed = [...statements];
  const place = (s: ts.Statement): void => {
    const path = reads.get(s);
    if (!path) return;
    reads.delete(s);
    for (const source of sourcesOf(path, statements)) {
      // An alias, which can have to go down itself.
      place(source);
      const at = placed.indexOf(s);
      const below = placed.indexOf(source);
      if (below > at) placed.splice(below, 0, ...placed.splice(at, 1));
    }
  };
  // From the last one: each goes right below what it reads, so they keep their order.
  for (const s of [...reads.keys()].reverse()) place(s);
  return placed;
}

/** The names of `Shop.Item`. */
type Path = readonly string[];

/** What `s` reads where it stands, if that is a derived companion. */
function pathRead(s: ts.Statement, checker: ts.TypeChecker): Path | undefined {
  if (ts.isExportAssignment(s) && !s.isExportEquals && ts.getParseTreeNode(s) !== s) {
    return pathOf(s.expression);
  }
  if (!ts.isImportEqualsDeclaration(s) || s.isTypeOnly) return undefined;
  const { moduleReference: from } = s;
  if (ts.isExternalModuleReference(from) || !isDerivedValueName(checker, from)) return undefined;
  return pathOf(from);
}

function pathOf(name: ts.Node): Path | undefined {
  if (ts.isIdentifier(name)) return [name.text];
  if (ts.isQualifiedName(name)) return within(pathOf(name.left), name.right);
  return ts.isPropertyAccessExpression(name)
    ? within(pathOf(name.expression), name.name)
    : undefined;
}

function within(path: Path | undefined, member: ts.MemberName): Path | undefined {
  return path && [...path, member.text];
}

/** The statements that have to run before `path` is a value: with `import A = Shop`, two for `A.Item`. */
function sourcesOf(path: Path, statements: readonly ts.Statement[]): ts.Statement[] {
  const [name, ...rest] = path;
  // A function is there from the start.
  const isThere = (s: ts.Statement): boolean =>
    ts.isFunctionDeclaration(s) && s.name?.text === name;
  if (rest.length === 0 && statements.some(isThere)) return [];
  const source = statements.find((s) => makesValue(s, path));
  if (!source) return [];
  const from = ts.isImportEqualsDeclaration(source) && pathOf(source.moduleReference);
  if (!from) return [source];
  const others = statements.filter((s) => s !== source);
  return [source, ...sourcesOf([...from, ...rest], others)];
}

/** Is `path` a value once `s` has run? */
function makesValue(s: ts.Node, path: Path): boolean {
  const [name, ...rest] = path;
  if (hasModifier(s, ts.SyntaxKind.DeclareKeyword)) return false;
  if (ts.isImportEqualsDeclaration(s)) return !s.isTypeOnly && s.name.text === name;
  if (!ts.isModuleDeclaration(s) || s.name.text !== name) return false;
  return rest.length === 0 ? isCode(s) : bodyOf(s).some((inner) => makesValue(inner, rest));
}

/** Is there anything of `s` in the JavaScript? Not of a type, or of a `const enum`. */
function isCode(s: ts.Node): boolean {
  if (ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s)) return false;
  if (hasModifier(s, ts.SyntaxKind.DeclareKeyword)) return false;
  if (ts.isEnumDeclaration(s)) return !hasModifier(s, ts.SyntaxKind.ConstKeyword);
  if (ts.isImportEqualsDeclaration(s)) return hasModifier(s, ts.SyntaxKind.ExportKeyword);
  return !ts.isModuleDeclaration(s) || bodyOf(s).some(isCode);
}

/** What is in a namespace: of `namespace A.B`, the `namespace B`. */
function bodyOf({ body }: ts.ModuleDeclaration): readonly ts.Node[] {
  return !body ? [] : ts.isModuleBlock(body) ? body.statements : [body];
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
