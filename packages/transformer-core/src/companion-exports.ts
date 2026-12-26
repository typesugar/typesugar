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
 * Not where another declaration of `Point` is exported by its name, which TypeScript can't merge with
 * a local one either: that is TS2652, as for one who writes the namespace by hand.
 *
 * That export is a live binding, so it can stand before the namespace. `export
 * default Point;`, `export default Shop.Item;` and `import Item = Shop.Item;` read
 * the namespace where they stand, so one above it goes below it.
 */

import * as ts from "typescript";
import { isDerivedValueName, statementsOf } from "@typesugar/macros";

type Named = (ts.InterfaceDeclaration | ts.ClassDeclaration | ts.FunctionDeclaration) & {
  readonly name: ts.Identifier;
};

/** The statements of a file, with its exports of types that got a companion as above. */
export function withCompanionExports(
  context: ts.TransformationContext,
  program: ts.Program,
  statements: ts.Statement[]
): ts.Statement[] {
  const { factory } = context;
  const checker = program.getTypeChecker();
  const separate = separateDefaultExport(factory, statements);
  return belowWhatTheyRead(
    separate.map((s) => exportedByName(factory, checker, s)),
    checker,
    isEmit(context) ? program.getCompilerOptions() : { isolatedModules: true }
  );
}

/**
 * Does TypeScript write the JavaScript? If not, the text goes to a compiler that sees one file at a
 * time, like esbuild, for which a `const enum` is an object.
 */
function isEmit(context: ts.TransformationContext): boolean {
  // Not in TypeScript's types. `ts.transform` has none.
  const { getEmitResolver } = context as { getEmitResolver?(): object | undefined };
  return !!getEmitResolver?.();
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
  // One that the default export can't be merged with by its own statement either stays an error.
  const isApart = (s: ts.Statement): boolean =>
    !defaults.includes(s as Named) &&
    !gotValue(s) &&
    (ts.isDeclarationStatement(s) && s.name?.text) === text &&
    (hasModifier(s, ts.SyntaxKind.ExportKeyword) ||
      (isObjectType(s) && defaults.some(isObjectType)));
  if (statements.some(isApart)) return statements;
  return statements.flatMap((s) => {
    if (gotValue(s)) {
      return [factory.updateModuleDeclaration(s, withoutExport(s), s.name, s.body)];
    }
    if (!defaults.includes(s as Named)) return [s];
    const declaration = withoutModifiers(factory, s as Named);
    return s === last ? [declaration, asDefault(factory, last.name, s)] : [declaration];
  });
}

/** An interface or a class, which are one type if they have one name. */
function isObjectType(s: ts.Statement): boolean {
  return ts.isInterfaceDeclaration(s) || ts.isClassDeclaration(s);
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
function belowWhatTheyRead(
  statements: ts.Statement[],
  checker: ts.TypeChecker,
  options: ts.CompilerOptions
): ts.Statement[] {
  const reads = new Map<ts.Statement, Path>();
  for (const s of statements) {
    const path = pathRead(s, checker);
    if (path) reads.set(s, path);
  }
  const placed = [...statements];
  // From the last one: each goes right below what it reads, so they keep their order.
  for (const [s, path] of [...reads].reverse()) {
    for (const source of sourcesOf(path, statements, options)) {
      const at = placed.indexOf(s);
      const below = placed.indexOf(source);
      if (below > at) placed.splice(below, 0, ...placed.splice(at, 1));
    }
  }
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
function sourcesOf(
  path: Path,
  statements: readonly ts.Statement[],
  options: ts.CompilerOptions
): ts.Statement[] {
  const source = statements.find((s) => makesValue(s, path, options));
  if (!source) return [];
  const from = ts.isImportEqualsDeclaration(source) && pathOf(source.moduleReference);
  if (!from) return [source];
  const others = statements.filter((s) => s !== source);
  return [source, ...sourcesOf([...from, ...path.slice(1)], others, options)];
}

/** Is `path` a value once `s` has run? */
function makesValue(s: ts.Node, path: Path, options: ts.CompilerOptions): boolean {
  const [name, ...rest] = path;
  if (ts.isImportEqualsDeclaration(s)) return !s.isTypeOnly && s.name.text === name;
  // The constructor `Point` of a `@derive(Destructure)`. A namespace of that name adds to it.
  if (ts.isFunctionDeclaration(s) && s.body) return rest.length === 0 && s.name?.text === name;
  if (!ts.isModuleDeclaration(s) || s.name.text !== name || !isCode(s, options)) return false;
  const exported = statementsOf(s).filter(
    // The `B` of `namespace A.B` has no `export`.
    (inner) => inner === s.body || hasModifier(inner, ts.SyntaxKind.ExportKeyword)
  );
  return rest.length === 0 || exported.some((inner) => makesValue(inner, rest, options));
}

/**
 * Is there anything of a statement in the JavaScript? TypeScript has the same answer
 * (`isInstantiatedModule`), but only for the source, and not for what the macros made.
 */
function isCode(s: ts.Node, options: ts.CompilerOptions): boolean {
  if (ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s)) return false;
  if (hasModifier(s, ts.SyntaxKind.DeclareKeyword)) return false;
  if (ts.isEnumDeclaration(s) && hasModifier(s, ts.SyntaxKind.ConstKeyword)) {
    const { preserveConstEnums, isolatedModules, verbatimModuleSyntax } = options;
    return !!(preserveConstEnums || isolatedModules || verbatimModuleSyntax);
  }
  if (ts.isImportEqualsDeclaration(s)) return hasModifier(s, ts.SyntaxKind.ExportKeyword);
  return !ts.isModuleDeclaration(s) || statementsOf(s).some((inner) => isCode(inner, options));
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
