/**
 * What the lightweight processor needs to know about a file's macro syntax,
 * read with the TypeScript parser. No type checker: ESLint calls the
 * processor once per file, without a program.
 *
 * Labels, decorators and JSDoc tags are matched by their written names, and a
 * name a macro uses is matched to a declaration by its text. That is safe
 * because of what a wrong match can do. It only hides a report, and a hidden
 * report takes its fix with it, so `--fix` changes less code, never different
 * code. The edits a missed match would let through, removing an import or
 * making it type-only, are dropped whatever the names say.
 */

import * as ts from "typescript";

/** Labels of the labeled-block macros typesugar ships. */
const MACRO_LABELS = new Set([
  "requires",
  "ensures",
  "assert",
  "let",
  "seq",
  "par",
  "all",
  "yield",
  "pure",
  "match",
]);

/** JSDoc tags whose text names typeclasses or types: `@derive(Eq)`, `@impl Eq<Point>`. */
const NAMING_TAGS = new Set(["derive", "deriving", "impl", "instance"]);

interface ImportSpan {
  start: number;
  end: number;
  module: string;
}

export interface MacroSyntax {
  /** Start of each macro label, where ESLint reports the label rules. */
  labels: ReadonlySet<number>;
  /** Start of each expression statement a macro reads, not one that runs as written. */
  expressions: ReadonlySet<number>;
  /** Start of each empty block that is the body of a comprehension guard, `if (x > 0) {}`. */
  guardBodies: ReadonlySet<number>;
  /**
   * Patterns of guarded `match:` labels. In `case { kind: "rect", w } && w > 0:`
   * the left operand is an object literal, always truthy as a value, but the
   * macro reads it as a pattern.
   */
  patterns: ReadonlyArray<readonly [start: number, end: number]>;
  /**
   * Each declaration with a commented-out decorator, or with a JSDoc tag
   * TypeScript doesn't know (`@tailrec`), from a token after them to its end.
   */
  decorated: ReadonlyArray<readonly [start: number, end: number]>;
  /** Names used in a commented-out decorator or in a JSDoc tag, or imported with `@extension`. */
  usedNames: ReadonlySet<string>;
  /**
   * Names called as a member, `n.clamp(0, 10)`. An imported extension function
   * is used only that way. By name alone, so an unused `map` import beside
   * `xs.map(f)` isn't reported either.
   */
  calledMembers: ReadonlySet<string>;
  /**
   * Start of the name of each `@extension` function, object or namespace the
   * file declares that a member call may use: one of its functions is in
   * `calledMembers`, or its functions aren't written out (a call's result).
   */
  usedExtensions: ReadonlySet<number>;
  /** Start of each name an import declaration binds. */
  importedNames: ReadonlySet<number>;
  /** The import declarations. */
  imports: readonly ImportSpan[];
}

export function parse(fileName: string, text: string): ts.SourceFile {
  const kind = fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind);
}

/**
 * A decorator on a declaration macros accept it on and typescript-eslint's
 * parser doesn't ("Decorators are not valid here"). Anywhere else a stray
 * decorator is a syntax error the parser should report.
 */
function isMisplacedDecorator(node: ts.Node): node is ts.Decorator {
  if (!ts.isDecorator(node)) return false;
  const { parent } = node;
  return (
    ts.isInterfaceDeclaration(parent) ||
    ts.isTypeAliasDeclaration(parent) ||
    ts.isFunctionDeclaration(parent) ||
    ts.isVariableStatement(parent) ||
    ts.isEnumDeclaration(parent) ||
    ts.isModuleDeclaration(parent)
  );
}

/** `text` as a comment of the same length with the same line breaks. */
function commentOut(text: string): string {
  // A decorator whose closing parenthesis is on a line of its own leaves no
  // room for the comment's end.
  if (text.length < 4 || /[\r\n]/.test(text.slice(0, 3) + text.slice(-3))) {
    return text.replace(/[^\r\n]/g, " ");
  }
  if (text.length < 7) return `/*${" ".repeat(text.length - 4)}*/`;
  return `/* ${text.slice(3, -3).replace(/\*\//g, "* ")} */`;
}

/**
 * `text` with the decorators the parser would reject commented out. Every
 * other character keeps its offset, so no position mapping is needed.
 */
export function commentOutMisplacedDecorators(fileName: string, text: string): string {
  if (!text.includes("@")) return text;
  const pieces: string[] = [];
  let end = 0;
  const visit = (node: ts.Node): void => {
    if (isMisplacedDecorator(node)) {
      const start = node.getStart();
      pieces.push(text.slice(end, start), commentOut(text.slice(start, node.end)));
      end = node.end;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(fileName, text));
  return pieces.join("") + text.slice(end);
}

/** Read `text` once for everything {@link MacroSyntax} describes. */
export function readMacroSyntax(fileName: string, text: string): MacroSyntax {
  const sf = parse(fileName, text);
  const labels = new Set<number>();
  const expressions = new Set<number>();
  const guardBodies = new Set<number>();
  const patterns: Array<readonly [number, number]> = [];
  const decorated: Array<readonly [number, number]> = [];
  const usedNames = new Set<string>();
  const calledMembers = new Set<string>();
  const extensions: DeclaredExtension[] = [];

  const addIdentifiers = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) usedNames.add(node.text);
    ts.forEachChild(node, addIdentifiers);
  };
  const readLabel = (node: ts.LabeledStatement): void => {
    labels.add(node.getStart(sf));
    if (node.label.text === "match") {
      if (ts.isSwitchStatement(node.statement)) patterns.push(...guardedPatterns(node.statement));
      return;
    }
    // `requires: {…}`, `yield: x`, or `ensures: (result) => {…}`.
    let body: ts.Node = node.statement;
    if (ts.isExpressionStatement(body)) {
      expressions.add(body.getStart(sf));
      if (node.label.text === "ensures" && ts.isArrowFunction(body.expression)) {
        body = body.expression.body;
      }
    }
    const statements = ts.isBlock(body) ? body.statements : [];
    for (const s of statements) {
      if (ts.isExpressionStatement(s)) expressions.add(s.getStart(sf));
      else if (ts.isIfStatement(s)) guardBodies.add(s.thenStatement.getStart(sf));
    }
  };
  const visit = (node: ts.Node): void => {
    if (isMisplacedDecorator(node)) {
      addIdentifiers(node);
      const name = ts.isCallExpression(node.expression)
        ? node.expression.expression
        : node.expression;
      if (ts.isIdentifier(name) && name.text === "extension" && ts.isStatement(node.parent)) {
        extensions.push(...declaredExtensions(node.parent));
      }
      const rest = node.parent.getChildren(sf).find((c) => c.getStart(sf) >= node.end);
      decorated.push([rest?.getStart(sf) ?? node.end, node.parent.end]);
      return;
    }
    if (ts.isStatement(node)) {
      for (const tag of ts.getJSDocTags(node)) {
        if (ts.isJSDocUnknownTag(tag)) decorated.push([node.getStart(sf), node.end]);
        if (tag.tagName.text === "extension") {
          if (ts.isImportDeclaration(node)) {
            if (node.importClause) addIdentifiers(node.importClause);
          } else {
            extensions.push(...declaredExtensions(node));
          }
        }
        if (!NAMING_TAGS.has(tag.tagName.text)) continue;
        const names = ts
          .getTextOfJSDocComment(tag.comment)
          ?.match(/[\p{ID_Start}$_][\p{ID_Continue}$]*/gu);
        for (const name of names ?? []) usedNames.add(name);
      }
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.getJSDocTags(node).some((tag) => tag.tagName.text === "extension")
    ) {
      extensions.push(...declaredExtensions(node));
    }
    if (ts.isLabeledStatement(node) && MACRO_LABELS.has(node.label.text)) readLabel(node);
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      calledMembers.add(node.expression.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return {
    labels,
    expressions,
    guardBodies,
    patterns,
    decorated,
    usedNames,
    calledMembers,
    usedExtensions: new Set(
      extensions
        .filter(({ methods }) => !methods || methods.some((m) => calledMembers.has(m)))
        .map(({ name }) => name.getStart(sf))
    ),
    importedNames: importedNames(sf),
    imports: importSpans(sf),
  };
}

interface DeclaredExtension {
  name: ts.Node;
  /** The methods it supplies; undefined when they aren't written out. */
  methods: string[] | undefined;
}

/**
 * What a statement tagged `@extension`, or one variable of it, declares: at the
 * top level or in a namespace only.
 */
function declaredExtensions(node: ts.Statement | ts.VariableDeclaration): DeclaredExtension[] {
  const siblings = ts.isVariableDeclaration(node) ? node.parent.parent.parent : node.parent;
  if (!ts.isSourceFile(siblings) && !ts.isModuleBlock(siblings)) return [];
  if (ts.isFunctionDeclaration(node) && node.name) {
    const { text } = node.name;
    // An unused overloaded function is reported on any of its signatures.
    return siblings.statements.flatMap((s) =>
      ts.isFunctionDeclaration(s) && s.name?.text === text
        ? [{ name: s.name, methods: [text] }]
        : []
    );
  }
  if (ts.isVariableStatement(node)) {
    return node.declarationList.declarations.flatMap(declaredExtensions);
  }
  if (ts.isVariableDeclaration(node)) {
    return [{ name: node.name, methods: suppliedMethods(node) }];
  }
  if (ts.isModuleDeclaration(node) && node.body && ts.isModuleBlock(node.body)) {
    const methods = node.body.statements.flatMap((s) =>
      ts.isFunctionDeclaration(s) &&
      s.name &&
      s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
        ? [s.name.text]
        : []
    );
    return [{ name: node.name, methods }];
  }
  return [];
}

/** Undefined for a value that may hold functions the syntax doesn't name: `Object.freeze({ … })`. */
function suppliedMethods(variable: ts.VariableDeclaration): string[] | undefined {
  if (!ts.isIdentifier(variable.name)) return [];
  const isConst = (ts.getCombinedNodeFlags(variable) & ts.NodeFlags.Const) !== 0;
  let value = variable.initializer;
  while (
    value &&
    (ts.isParenthesizedExpression(value) ||
      ts.isAsExpression(value) ||
      ts.isSatisfiesExpression(value))
  ) {
    value = value.expression;
  }
  const isFunction = value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value));
  if (value && ts.isObjectLiteralExpression(value)) {
    if (!isConst) return [];
  } else if (isFunction || !isConst) return [variable.name.text];
  else return value && isPlainValue(value) ? [] : undefined;
  const methods: string[] = [];
  for (const { name: key } of value.properties) {
    if (!key || ts.isComputedPropertyName(key)) return undefined;
    methods.push(key.text);
  }
  return methods;
}

/** A value that holds no functions, whatever its parts: a string, a number, an array. */
function isPlainValue(value: ts.Expression): boolean {
  return (
    ts.isLiteralExpression(value) ||
    ts.isTemplateExpression(value) ||
    ts.isPrefixUnaryExpression(value) ||
    ts.isArrayLiteralExpression(value) ||
    value.kind === ts.SyntaxKind.TrueKeyword ||
    value.kind === ts.SyntaxKind.FalseKeyword ||
    value.kind === ts.SyntaxKind.NullKeyword
  );
}

/** The left-most operand of each case label's top-level `&&` chain, as the `match:` macro splits it. */
function guardedPatterns(statement: ts.SwitchStatement): Array<readonly [number, number]> {
  const unparen = (e: ts.Expression): ts.Expression => {
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    return e;
  };
  const isAnd = (e: ts.Expression): e is ts.BinaryExpression =>
    ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
  const spans: Array<readonly [number, number]> = [];
  for (const clause of statement.caseBlock.clauses) {
    if (!ts.isCaseClause(clause)) continue;
    let e = unparen(clause.expression);
    if (!isAnd(e)) continue;
    while (isAnd(e)) e = unparen(e.left);
    spans.push([e.getStart(), e.getEnd()]);
  }
  return spans;
}

function importedNames(sf: ts.SourceFile): Set<number> {
  const starts = new Set<number>();
  for (const statement of sf.statements) {
    if (ts.isImportEqualsDeclaration(statement)) starts.add(statement.name.getStart(sf));
    const clause = ts.isImportDeclaration(statement) ? statement.importClause : undefined;
    if (clause?.name) starts.add(clause.name.getStart(sf));
    if (!clause?.namedBindings) continue;
    if (ts.isNamespaceImport(clause.namedBindings)) {
      starts.add(clause.namedBindings.name.getStart(sf));
    } else {
      for (const { name } of clause.namedBindings.elements) starts.add(name.getStart(sf));
    }
  }
  return starts;
}

function importSpans(sf: ts.SourceFile): ImportSpan[] {
  return sf.statements.flatMap((s) => {
    const module = ts.isImportDeclaration(s)
      ? s.moduleSpecifier
      : ts.isImportEqualsDeclaration(s) && ts.isExternalModuleReference(s.moduleReference)
        ? s.moduleReference.expression
        : undefined;
    return module && ts.isStringLiteral(module)
      ? [{ start: s.getStart(sf), end: s.end, module: module.text }]
      : [];
  });
}

/** Is `offset` inside an import from one of typesugar's packages? */
export function isInTypesugarImport(imports: readonly ImportSpan[], offset: number): boolean {
  return imports.some(
    ({ start, end, module }) =>
      offset >= start && offset < end && /^(typesugar|@typesugar\/[^/]+)(\/|$)/.test(module)
  );
}

/** The import declarations of `text`, for a caller that needs nothing else. */
export function readImports(text: string): readonly ImportSpan[] {
  // Asked once per report, for one file at a time.
  if (lastImports?.text !== text) {
    lastImports = { text, spans: importSpans(parse("file.ts", text)) };
  }
  return lastImports.spans;
}
let lastImports: { text: string; spans: ImportSpan[] } | undefined;
