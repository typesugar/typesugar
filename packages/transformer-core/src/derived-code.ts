/**
 * What the derives of a file made, put into its text where someone would have written it by hand:
 *
 *     /** @derive(Eq) *\/
 *     interface Point { x: number }
 *     namespace Point { export const Eq = …; }
 *
 * For the check of the source (derived-check.ts), which can't judge `Point.Eq` without it. The rest
 * of the text stays as it is, so every place in it is known by arithmetic.
 *
 * @internal
 */

import * as ts from "typescript";
import { forEachDescendant, topLevelNames } from "@typesugar/core";
import { derivedPlaceOf } from "./origin-tags.js";

/** A piece of code to put in. */
export interface DerivedPart {
  /** Where, in the source's text. */
  readonly at: number;
  readonly text: string;
  /** The name of the type that it is derived for. None for an import or helper that such code uses. */
  readonly name?: ts.TextSpan;
}

export interface DerivedCode {
  /** In the order of their places. */
  readonly parts: readonly DerivedPart[];
  /** An `export default` that the derived code moved to a statement of its own. */
  readonly without: readonly ts.TextSpan[];
}

/**
 * What the derives in `source` made, from its expansion as it is printed. Undefined if they made
 * nothing.
 */
export function derivedCodeIn(
  expansion: ts.SourceFile,
  source: ts.SourceFile,
  printer: ts.Printer
): DerivedCode | undefined {
  const print = (node: ts.Node) => printer.printNode(ts.EmitHint.Unspecified, node, expansion);
  const names = topLevelNames(source);
  const helpers = generatedIn(expansion.statements, names);
  const parts: DerivedPart[] = [];
  const used = new Set<ts.Statement>();
  const seen = new Set<string>();

  const stack: Array<{ node: ts.Node; local: readonly Helper[] }> = [
    { node: expansion, local: [] },
  ];
  const children: ts.Node[] = [];
  while (stack.length > 0) {
    const { node, local } = stack.pop()!;
    const place = derivedPlaceOf(node);
    if (place) {
      const reads = new Set<ts.Statement>();
      addRead(node, [...local, ...helpers], reads);
      const own = local.filter(({ statement }) => reads.has(statement));
      for (const { statement } of helpers) if (reads.has(statement)) used.add(statement);
      const text = [...own.map(({ statement }) => statement), node].map(print).join("\n");
      // A copy of the function around it has a copy of it.
      if (seen.has(`${place.at} ${text}`)) continue;
      seen.add(`${place.at} ${text}`);
      parts.push({ ...place, text });
      continue;
    }
    const inBlock = isBlock(node) ? [...generatedIn(node.statements, names), ...local] : local;
    children.length = 0;
    ts.forEachChild(node, (child) => void children.push(child));
    for (const child of children.reverse()) stack.push({ node: child, local: inBlock });
  }
  if (parts.length === 0) return undefined;

  const exported = separateDefault(expansion);
  const declarations = exported
    ? source.statements.filter(isDefaultDeclaration).filter((s) => s.name.text === exported.name)
    : [];
  if (exported && declarations.length > 0) {
    parts.push({ at: declarations[declarations.length - 1].end, text: print(exported.statement) });
  }
  const atEnd = helpers.filter(({ statement }) => used.has(statement));
  for (const { statement } of atEnd) {
    // An import would make a module of a script, whose names the other files then lack.
    if (ts.isImportDeclaration(statement) && !ts.isExternalModule(source)) continue;
    parts.push({ at: source.text.length, text: print(statement) });
  }
  return {
    parts: parts.sort((a, b) => a.at - b.at),
    without: declarations.flatMap((d) => defaultExportKeywords(d, source)),
  };
}

/** An import or a declaration that no one wrote, and its names. */
interface Helper {
  readonly statement: ts.Statement;
  readonly names: readonly string[];
}

function generatedIn(
  statements: readonly ts.Statement[],
  written: ReadonlySet<string>
): readonly Helper[] {
  return statements.flatMap((statement) => {
    if (ts.getParseTreeNode(statement) || derivedPlaceOf(statement)) return [];
    const names = namesDeclaredBy(statement);
    if (names.length === 0 || names.some((name) => written.has(name))) return [];
    return [{ statement, names }];
  });
}

function namesDeclaredBy(statement: ts.Statement): string[] {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.flatMap(({ name }) =>
      ts.isIdentifier(name) ? [name.text] : []
    );
  }
  if (ts.isFunctionDeclaration(statement)) return statement.name ? [statement.name.text] : [];
  if (!ts.isImportDeclaration(statement)) return [];
  const { name, namedBindings: bindings } = statement.importClause ?? {};
  const named = !bindings ? [] : ts.isNamedImports(bindings) ? bindings.elements : [bindings];
  return [name, ...named.map((n) => n.name)].flatMap((id) => (id ? [id.text] : []));
}

/** Adds those of `helpers` that `node` reads, and those that they read, to `read`. */
function addRead(node: ts.Node, helpers: readonly Helper[], read: Set<ts.Statement>): void {
  if (helpers.length === 0) return;
  const names = new Set<string>();
  forEachDescendant(node, (n) => void (ts.isIdentifier(n) && names.add(n.text)));
  for (const { statement, names: declared } of helpers) {
    if (read.has(statement) || !declared.some((name) => names.has(name))) continue;
    read.add(statement);
    addRead(statement, helpers, read);
  }
}

function isBlock(node: ts.Node): node is ts.Block | ts.ModuleBlock | ts.CaseOrDefaultClause {
  return ts.isBlock(node) || ts.isModuleBlock(node) || ts.isCaseOrDefaultClause(node);
}

/** The `export { Point as default }` that companion-exports.ts wrote. */
function separateDefault(
  expansion: ts.SourceFile
): { statement: ts.Statement; name: string } | undefined {
  for (const statement of expansion.statements) {
    if (!ts.isExportDeclaration(statement) || ts.getParseTreeNode(statement)) continue;
    const { exportClause } = statement;
    if (!exportClause || !ts.isNamedExports(exportClause)) continue;
    const [specifier] = exportClause.elements;
    if (specifier?.name.text === "default" && specifier.propertyName) {
      return { statement, name: specifier.propertyName.text };
    }
  }
  return undefined;
}

type Declared = (ts.InterfaceDeclaration | ts.ClassDeclaration | ts.FunctionDeclaration) & {
  readonly name: ts.Identifier;
  readonly modifiers: ts.NodeArray<ts.ModifierLike>;
};

function isDefaultDeclaration(s: ts.Statement): s is Declared {
  return (
    (ts.isInterfaceDeclaration(s) || ts.isClassDeclaration(s) || ts.isFunctionDeclaration(s)) &&
    !!s.name &&
    !!s.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.DefaultKeyword)
  );
}

function defaultExportKeywords({ modifiers }: Declared, source: ts.SourceFile): ts.TextSpan[] {
  const { ExportKeyword, DefaultKeyword } = ts.SyntaxKind;
  return modifiers
    .filter(({ kind }) => kind === ExportKeyword || kind === DefaultKeyword)
    .map((keyword) => {
      const start = keyword.getStart(source);
      return { start, length: keyword.end - start };
    });
}

/** A file's text with its derived code put in, and the places of the one in the other. */
export class TextWithDerivedCode {
  readonly text: string;
  /** Each part with where its text starts and ends here, the line breaks around it included. */
  private readonly placed: Array<DerivedPart & { start: number; end: number }> = [];

  constructor(
    source: string,
    private readonly code: DerivedCode
  ) {
    let left = source;
    for (const { start, length } of code.without) {
      left = left.slice(0, start) + " ".repeat(length) + left.slice(start + length);
    }
    let text = "";
    let done = 0;
    for (const part of code.parts) {
      text += left.slice(done, part.at);
      done = part.at;
      const start = text.length;
      text += `\n${part.text}\n`;
      this.placed.push({ ...part, start, end: text.length });
    }
    this.text = text + left.slice(done);
  }

  /** Where the source's `offset` is here. */
  fromSource(offset: number): number {
    let moved = offset;
    for (const { at, start, end } of this.placed) if (at <= offset) moved += end - start;
    return moved;
  }

  /** Where `offset` is in the source, or the derived code that it is in. */
  toSource(offset: number): number | DerivedPart {
    let moved = 0;
    for (const part of this.placed) {
      if (offset < part.start) break;
      if (offset < part.end) return part;
      moved += part.end - part.start;
    }
    return offset - moved;
  }

  /** The part of the source in a span that starts at `start` in it. */
  spanInSource(start: number, { start: from = 0, length = 0 }: Partial<ts.TextSpan>): ts.TextSpan {
    // Up to the last place of the span, which can be in derived code: of a class with static members.
    const last = this.toSource(from + Math.max(length - 1, 0));
    const end = typeof last === "number" ? last + Math.min(length, 1) : last.at;
    return { start, length: end - start };
  }
}
