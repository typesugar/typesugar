/**
 * Bind the names in macro-generated code, in a JavaScript emit through
 * TypeScript (`typesugar build`, watch, ts-patch).
 *
 * Some names have no variable of their own in the output: what a namespace
 * exports, and in CommonJS an import and an exported variable. TypeScript
 * writes `lib_js_1.eqPoint`, `exports.eqPoint` or `N.eqPoint` for those. It
 * knows which by looking the name up in the SOURCE, so a name that a macro
 * wrote stays bare, a ReferenceError at run time:
 *
 *     import { eqPoint } from "./lib.js";
 *     summon<Eq<Point>>().equals(p, q)   // → eqPoint.equals(p, q)
 *
 * And a name of the user's inside a macro's block may mean what the macro
 * declares there (`price` in `match(u).case({ price }).then(price.value)`),
 * where the source has an import `price`.
 *
 * So this looks each name up in the expanded file, by the scopes it has there.
 * What the user wrote and declared stays as TypeScript has it.
 */

import * as ts from "typescript";
import { holdsOnlyTypes, isNameNotReference, isTypePosition } from "./keep-imports.js";

/** What a scope says a name is: a variable of the output, or one of the names that have none. */
type Binding = { readonly name: ts.Identifier } & (
  | { readonly kind: "variable" }
  | { readonly kind: "import"; readonly declaration: ts.ImportSpecifier | ts.ImportClause }
  | {
      readonly kind: "export";
      readonly from: ts.SourceFile | ts.ModuleDeclaration;
      /** Declared in another block of the namespace. */
      readonly isElsewhere?: boolean;
    }
);
type Scope = ReadonlyMap<string, Binding>;

const internal = ts as unknown as {
  /** TypeScript's own way to say which import a generated name is: the `_jsx` it adds itself. */
  setIdentifierGeneratedImportReference(id: ts.Identifier, to: ts.Declaration): ts.Identifier;
  getEmitFlags(node: ts.Node): ts.EmitFlags;
  /** One of `factory.createUniqueName`: printed as `path_1`, its text is `path`. */
  isGeneratedIdentifier(node: ts.Node): boolean;
};

/** The last `before` step of a JavaScript emit: nothing after it may add a name. */
export function bindGeneratedNames(program: ts.Program): ts.TransformerFactory<ts.SourceFile> {
  return (context) => (sourceFile) => {
    const written = ts.getParseTreeNode(sourceFile, ts.isSourceFile);
    // What the macros left alone, TypeScript names right.
    if (!written || written === sourceFile) return sourceFile;
    const hasExportsObject = emitsExportsObject(program, written);
    if (!hasExportsObject && !sourceFile.statements.some(ts.isModuleDeclaration)) return sourceFile;
    return bindNames(sourceFile, written, context, program, hasExportsObject);
  };
}

/** Is `file` written with `exports.x` for an export: as CommonJS, or AMD or UMD? */
function emitsExportsObject(program: ts.Program, file: ts.SourceFile): boolean {
  const { getEmitModuleFormatOfFile } = program as unknown as {
    getEmitModuleFormatOfFile(file: ts.SourceFile): ts.ModuleKind;
  };
  return getEmitModuleFormatOfFile(file) < ts.ModuleKind.System;
}

function bindNames(
  sourceFile: ts.SourceFile,
  written: ts.SourceFile,
  context: ts.TransformationContext,
  program: ts.Program,
  hasExportsObject: boolean
): ts.SourceFile {
  const { factory } = context;
  /** Exported variables that a macro declared and the code refers to. */
  const needVariable = new Set<string>();
  const scopes: Scope[] = hasExportsObject ? [moduleScope(sourceFile)] : [];
  /** The namespaces that the code is in, each with all its blocks. */
  const namespaces: (readonly ts.ModuleDeclaration[])[] = [];

  const lookUp = (name: string): Binding | undefined => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      const binding = scopes[i].get(name);
      if (binding) return binding;
    }
    return undefined;
  };

  const bind = (id: ts.Identifier): ts.Identifier | ts.PropertyAccessExpression => {
    if (internal.isGeneratedIdentifier(id)) return id;
    const own = inSource(id);
    const binding = lookUp(id.text);
    if (!binding) return id;
    // TypeScript knows all of the source: a namespace's other blocks, an import
    // that is only a type. What it can't know is what a macro declares.
    if (own && isDeclaredInSource(binding.name)) return id;
    // Nor does what a macro declares in another block hide a value that the name has here.
    if (own && binding.kind === "export" && binding.isElsewhere && isValue(own)) return id;
    if (binding.kind === "variable") {
      if (!own) return id;
      return ts.setEmitFlags(copyOf(id), internal.getEmitFlags(id) | ts.EmitFlags.LocalName);
    }
    if (binding.kind === "import") {
      return internal.setIdentifierGeneratedImportReference(copyOf(id), binding.declaration);
    }
    if (ts.isModuleDeclaration(binding.from)) {
      // As TypeScript has it: by the name of the parameter that is the namespace in this block.
      const namespace = factory.getGeneratedNameForNode(binding.from);
      return factory.createPropertyAccessExpression(namespace, copyOf(id));
    }
    const declared = inSource(binding.name);
    if (declared) return ts.setOriginalNode(copyOf(id), declared);
    needVariable.add(id.text);
    return id;
  };

  /** The identifier of this file's source that `id` is or was made from. */
  const inSource = (id: ts.Identifier): ts.Identifier | undefined => {
    const node = ts.getParseTreeNode(id, ts.isIdentifier);
    return node?.getSourceFile() === written ? node : undefined;
  };

  const isDeclaredInSource = (name: ts.Identifier): boolean => {
    const node = inSource(name);
    return node !== undefined && isValueDeclaration(node.parent) && node.parent.name === node;
  };

  /** Does the source have a value for its identifier `id`? */
  const isValue = (id: ts.Identifier): boolean => {
    const checker = program.getTypeChecker();
    let symbol = ts.isShorthandPropertyAssignment(id.parent)
      ? checker.getShorthandAssignmentValueSymbol(id.parent)
      : checker.getSymbolAtLocation(id);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return symbol !== undefined && (symbol.flags & ts.SymbolFlags.Value) !== 0;
  };

  /** A node of our own: a macro may use one identifier in two places, and the source's isn't ours. */
  const copyOf = (id: ts.Identifier): ts.Identifier => {
    const copy = ts.setTextRange(factory.createIdentifier(id.text), id);
    ts.setSourceMapRange(copy, ts.getSourceMapRange(id));
    ts.setCommentRange(copy, ts.getCommentRange(id));
    return copy;
  };

  const visitIn =
    (parent: ts.Node) =>
    (node: ts.Node): ts.Node => {
      if (isTypePosition(node) || ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        return node;
      }
      if (ts.isIdentifier(node)) return isNameNotReference(node, parent) ? node : bind(node);
      if (ts.isBinaryExpression(node)) return visitBinary(node);
      if (ts.isShorthandPropertyAssignment(node)) {
        const value = bind(node.name);
        const initial = ts.visitNode(
          node.objectAssignmentInitializer,
          visitIn(node),
          ts.isExpression
        );
        if (ts.isIdentifier(value)) {
          return factory.updateShorthandPropertyAssignment(node, value, initial);
        }
        return factory.createPropertyAssignment(
          copyOf(node.name),
          initial ? factory.createAssignment(value, initial) : value
        );
      }
      if (ts.isModuleDeclaration(node)) {
        const blocks = blocksOf(node, parent);
        namespaces.push(blocks);
        const visited = visitScope(node, exportedByOthers(node, blocks));
        namespaces.pop();
        return visited;
      }
      return visitScope(node, scopeOf(node, parent));
    };

  const visitScope = (node: ts.Node, scope: Scope): ts.Node => {
    if (scope.size > 0) scopes.push(scope);
    const visited = ts.visitEachChild(node, visitIn(node), undefined);
    if (scope.size > 0) scopes.pop();
    return visited;
  };

  /** All the blocks of the namespace that `node`, in `parent`, is one of. */
  const blocksOf = (node: ts.ModuleDeclaration, parent: ts.Node): ts.ModuleDeclaration[] => {
    const isShared = ts.isModuleDeclaration(parent) || isExported(node);
    const around = ts.isModuleBlock(parent) && !isShared ? undefined : namespaces.at(-1);
    const statements: readonly ts.Statement[] =
      around?.flatMap(statementsOf) ?? (parent as ts.ModuleBlock).statements;
    return statements.filter(ts.isModuleDeclaration).filter((s) => s.name.text === node.name.text);
  };

  /** The left operands in a loop, as TypeScript visits them: a sum can have thousands of terms. */
  const visitBinary = (node: ts.BinaryExpression): ts.Expression => {
    const chain: ts.BinaryExpression[] = [];
    let left: ts.Expression = node;
    for (; ts.isBinaryExpression(left); left = left.left) chain.push(left);
    left = visitIn(chain[chain.length - 1])(left) as ts.Expression;
    for (const b of chain.reverse()) {
      const right = visitIn(b)(b.right) as ts.Expression;
      left = factory.updateBinaryExpression(b, left, b.operatorToken, right);
    }
    return left;
  };

  const statements = ts.visitNodes(sourceFile.statements, visitIn(sourceFile), ts.isStatement);
  if (!hasExportsObject) return factory.updateSourceFile(sourceFile, statements);
  return factory.updateSourceFile(
    sourceFile,
    withNamespaceExports(
      needVariable.size === 0 ? statements : withVariables(statements, needVariable, factory),
      factory
    )
  );
}

function isValueDeclaration(
  node: ts.Node
): node is ts.NamedDeclaration & { readonly name?: ts.DeclarationName } {
  return (
    ts.isVariableDeclaration(node) ||
    ts.isParameter(node) ||
    ts.isBindingElement(node) ||
    ts.isImportSpecifier(node) ||
    ts.isImportClause(node) ||
    ts.isFunctionExpression(node) ||
    ts.isClassExpression(node) ||
    isNamedDeclaration(node)
  );
}

/**
 * `exports.Point = Point;` after the first `namespace Point` that a macro
 * declares (a derive's companion) and the file exports, in the declaration or
 * apart (`export { Point as default }`). TypeScript writes it only for a
 * namespace it finds in the source. A function or class of that name is
 * exported already, and is what the namespace adds to.
 */
function withNamespaceExports(
  statements: ts.NodeArray<ts.Statement>,
  factory: ts.NodeFactory
): ts.NodeArray<ts.Statement> {
  const done = new Set<string>();
  const exportsObject = factory.createIdentifier("exports");
  const out = statements.flatMap((stmt) => {
    if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) && stmt.name) {
      done.add(stmt.name.text);
    }
    if (!ts.isModuleDeclaration(stmt) || done.has(stmt.name.text)) return [stmt];
    if (ts.getParseTreeNode(stmt, ts.isModuleDeclaration)) return [stmt];
    const name = stmt.name.text;
    done.add(name);
    const exportedAs = [
      ...(isExported(stmt) ? [factory.createIdentifier(name)] : []),
      ...exportNamesOf(statements, name),
    ];
    return [
      stmt,
      ...exportedAs.map((exported) =>
        factory.createExpressionStatement(
          factory.createAssignment(
            ts.isIdentifier(exported)
              ? factory.createPropertyAccessExpression(exportsObject, exported)
              : factory.createElementAccessExpression(exportsObject, exported),
            factory.createIdentifier(name)
          )
        )
      ),
    ];
  });
  return out.length === statements.length ? statements : factory.createNodeArray(out);
}

/** The names under which `export { local as … }` exports `local`. */
function exportNamesOf(statements: readonly ts.Statement[], local: string): ts.ModuleExportName[] {
  return statements.flatMap((s) => {
    if (!ts.isExportDeclaration(s) || s.isTypeOnly || s.moduleSpecifier) return [];
    if (!s.exportClause || !ts.isNamedExports(s.exportClause)) return [];
    return s.exportClause.elements
      .filter((e) => !e.isTypeOnly && (e.propertyName ?? e.name).text === local)
      .map((e) => e.name);
  });
}

/** `export const Show = …` as `const Show = …; export { Show };`, where a name in `names` is one of its. */
function withVariables(
  statements: ts.NodeArray<ts.Statement>,
  names: ReadonlySet<string>,
  factory: ts.NodeFactory
): ts.NodeArray<ts.Statement> {
  const split = statements.flatMap((stmt) => {
    if (!ts.isVariableStatement(stmt) || !isExported(stmt)) return [stmt];
    const declared = [...boundNames(stmt.declarationList.declarations)].map((id) => id.text);
    if (!declared.some((name) => names.has(name))) return [stmt];
    return [
      factory.updateVariableStatement(
        stmt,
        stmt.modifiers?.filter((m) => m.kind !== ts.SyntaxKind.ExportKeyword),
        stmt.declarationList
      ),
      factory.createExportDeclaration(
        undefined,
        false,
        factory.createNamedExports(
          declared.map((name) => factory.createExportSpecifier(false, undefined, name))
        )
      ),
    ];
  });
  return factory.createNodeArray(split);
}

/** The module-level names that a CommonJS module has no variable for. */
function moduleScope(sourceFile: ts.SourceFile): Scope {
  const scope = new Map<string, Binding>();
  for (const stmt of sourceFile.statements) {
    if (ts.isImportDeclaration(stmt)) {
      const clause = stmt.importClause;
      if (!clause || clause.isTypeOnly) continue;
      const bindings = clause.namedBindings;
      const declarations = [
        ...(clause.name ? [clause] : []),
        ...(bindings && ts.isNamedImports(bindings)
          ? bindings.elements.filter((e) => !e.isTypeOnly)
          : []),
      ];
      // The emit asks a specifier for the declaration it is in, by its
      // parents, which a node the macros rebuilt doesn't have.
      if (bindings) setMissingParent(bindings, clause);
      setMissingParent(clause, stmt);
      for (const declaration of declarations) {
        if (bindings && declaration !== clause) setMissingParent(declaration, bindings);
        const name = declaration.name!;
        scope.set(name.text, { kind: "import", name, declaration });
      }
    }
  }
  // A value of the file can share its name with an import that is a type.
  for (const stmt of sourceFile.statements) {
    if (ts.isVariableStatement(stmt)) {
      if (isExported(stmt)) addExported(scope, stmt, sourceFile);
      else for (const { text } of boundNames(stmt.declarationList.declarations)) scope.delete(text);
    } else if (isNamedDeclaration(stmt) && stmt.name && ts.isIdentifier(stmt.name)) {
      scope.delete(stmt.name.text);
    }
  }
  return scope;
}

/** Never over a parent that is there: that node may be the program's. */
function setMissingParent(node: ts.Node, parent: ts.Node): void {
  if (!node.parent) (node as { parent: ts.Node }).parent = parent;
}

/** What `node` declares for the code inside it, if it is a scope. */
function scopeOf(node: ts.Node, parent: ts.Node): Scope {
  const scope = new Map<string, Binding>();
  const addName = (name: ts.Identifier) => scope.set(name.text, { kind: "variable", name });
  const add = (declarations: Parameters<typeof boundNames>[0]) => {
    for (const name of boundNames(declarations)) addName(name);
  };
  const addStatements = (statements: readonly ts.Statement[]) => {
    for (const s of statements) {
      if (ts.isVariableStatement(s)) add(s.declarationList.declarations);
      else if (isNamedDeclaration(s) && s.name && ts.isIdentifier(s.name)) addName(s.name);
    }
  };
  if (ts.isFunctionLike(node)) {
    if (ts.isFunctionExpression(node) && node.name) addName(node.name);
    add(node.parameters);
  } else if (ts.isClassExpression(node) && node.name) {
    addName(node.name);
  } else if (ts.isBlock(node)) {
    addStatements(node.statements);
  } else if (ts.isModuleBlock(node)) {
    addStatements(node.statements);
    for (const s of node.statements) {
      if (ts.isVariableStatement(s) && isExported(s) && ts.isModuleDeclaration(parent)) {
        addExported(scope, s, parent);
      }
    }
  } else if (ts.isCaseBlock(node)) {
    for (const clause of node.clauses) addStatements(clause.statements);
  } else if (ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) {
    const { initializer } = node;
    if (initializer && ts.isVariableDeclarationList(initializer)) add(initializer.declarations);
  } else if (ts.isCatchClause(node) && node.variableDeclaration) {
    add([node.variableDeclaration]);
  }
  return scope;
}

function addExported(
  scope: Map<string, Binding>,
  stmt: ts.VariableStatement,
  from: ts.SourceFile | ts.ModuleDeclaration,
  isElsewhere = false
): void {
  for (const name of boundNames(stmt.declarationList.declarations)) {
    scope.set(name.text, { kind: "export", name, from, isElsewhere });
  }
}

/** What `node`, one of the `blocks` of a namespace, can read of the others by its bare name. */
function exportedByOthers(
  node: ts.ModuleDeclaration,
  blocks: readonly ts.ModuleDeclaration[]
): Scope {
  const scope = new Map<string, Binding>();
  for (const block of blocks) {
    if (block === node) continue;
    const isDotted = block.body && ts.isModuleDeclaration(block.body);
    for (const s of statementsOf(block)) {
      if (ts.isVariableStatement(s)) {
        if (isExported(s)) addExported(scope, s, node, true);
      } else if (isNamedDeclaration(s) && s.name && ts.isIdentifier(s.name)) {
        if (isDotted || isExported(s)) {
          scope.set(s.name.text, { kind: "export", name: s.name, from: node, isElsewhere: true });
        }
      }
    }
  }
  return scope;
}

/** What a block of a namespace holds: `Back`, for `namespace Shop.Back { … }`. */
function statementsOf({ body }: ts.ModuleDeclaration): readonly ts.Statement[] {
  if (!body) return [];
  return ts.isModuleBlock(body) ? body.statements : [body as ts.ModuleDeclaration];
}

function isExported(stmt: ts.Statement): boolean {
  return (
    ts.canHaveModifiers(stmt) &&
    !!stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
  );
}

/** The identifiers that `declarations` bind, those in patterns too. */
function* boundNames(
  declarations: Iterable<{ readonly name: ts.BindingName } | ts.OmittedExpression>
): Generator<ts.Identifier> {
  for (const d of declarations) {
    if (!("name" in d)) continue;
    if (internal.isGeneratedIdentifier(d.name)) continue;
    if (ts.isIdentifier(d.name)) yield d.name;
    else yield* boundNames(d.name.elements);
  }
}

function isNamedDeclaration(
  s: ts.Node
): s is ts.FunctionDeclaration | ts.ClassDeclaration | ts.EnumDeclaration | ts.ModuleDeclaration {
  return (
    ts.isFunctionDeclaration(s) ||
    ts.isClassDeclaration(s) ||
    ts.isEnumDeclaration(s) ||
    (ts.isModuleDeclaration(s) && !holdsOnlyTypes(s))
  );
}
