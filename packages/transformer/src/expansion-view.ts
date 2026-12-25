/**
 * What the macros changed in a file, statement by statement, for `typesugar expand`.
 *
 * The expanded text comes from TypeScript's printer, which re-indents and
 * re-wraps every line and rewrites some of the code (`x => x` in parentheses,
 * `1_000` as `1000`), so the two texts can't be compared as they are. Each
 * statement is printed the same way on both sides, and compared by its tokens,
 * which layout and comments don't touch.
 */

import * as ts from "typescript";
import type { TransformResult } from "./pipeline.js";
import { diffLines, type Line } from "./unified-diff.js";

type Expanded = Pick<TransformResult, "original" | "code">;

/** Source statements and what stands in their place; either side can be empty. */
interface Change {
  readonly from: readonly ts.Statement[];
  readonly to: readonly ts.Statement[];
  /** The unchanged source statement before them. */
  readonly after: ts.Statement | undefined;
}

interface View {
  readonly source: ts.SourceFile;
  readonly expanded: ts.SourceFile;
  readonly changes: readonly Change[];
}

const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed, removeComments: true });

const print = (statement: ts.Statement, sf: ts.SourceFile): string =>
  printer.printNode(ts.EmitHint.Unspecified, statement, sf);

const parse = (text: string, fileName: string): ts.SourceFile =>
  ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, /*setParentNodes*/ true);

/** The tokens of a statement, printed, without what only a layout adds: `;` and trailing commas. */
function tokensOf(statement: ts.Statement, sf: ts.SourceFile): string {
  const node = parse(print(statement, sf), sf.fileName);
  sf = node;
  const out: string[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isJSDoc(n)) return;
    if (n.kind === ts.SyntaxKind.SemicolonToken) return;
    // The members of a type can end in either.
    if (n.kind === ts.SyntaxKind.CommaToken && n.parent && ts.isTypeElement(n.parent)) return;
    const children = n.getChildren(sf);
    if (children.length > 0) return children.forEach(visit);
    const text = ts.isStringLiteral(n) ? JSON.stringify(n.text) : n.getText(sf);
    if (text === "") return;
    if (/^[)\]}>]$/.test(text) && out[out.length - 1] === ",") out.pop();
    out.push(text);
  };
  visit(node);
  return out.join("\0");
}

function viewOf({ original, code }: Expanded, fileName: string): View {
  const source = parse(original, fileName);
  const expanded = parse(code, fileName);
  const keys = (sf: ts.SourceFile): string[] => sf.statements.map((s) => tokensOf(s, sf));

  const changes: Change[] = [];
  let from: ts.Statement[] = [];
  let to: ts.Statement[] = [];
  let after: ts.Statement | undefined;
  const close = (): void => {
    if (from.length > 0 || to.length > 0) changes.push({ from, to, after });
    from = [];
    to = [];
  };
  let i = 0;
  let j = 0;
  for (const { kind } of diffLines(keys(source), keys(expanded))) {
    if (kind === "-") from.push(source.statements[i++]);
    else if (kind === "+") to.push(expanded.statements[j++]);
    else {
      close();
      after = source.statements[i++];
      j++;
    }
  }
  close();
  return { source, expanded, changes };
}

/** Each name an import binds, with where it comes from; one entry for an import of a module alone. */
function bindingsOf(statement: ts.ImportDeclaration): string[] {
  const module = (statement.moduleSpecifier as ts.StringLiteral).text;
  const { importClause } = statement;
  if (!importClause) return [module];
  const { name, namedBindings } = importClause;
  const out = name ? [`${module} default ${name.text}`] : [];
  if (namedBindings && ts.isNamespaceImport(namedBindings)) {
    out.push(`${module} * ${namedBindings.name.text}`);
  } else if (namedBindings) {
    for (const el of namedBindings.elements) {
      out.push(`${module} ${(el.propertyName ?? el.name).text} ${el.name.text}`);
    }
  }
  return out;
}

const lineOf = (sf: ts.SourceFile, position: number): number =>
  sf.getLineAndCharacterOfPosition(position).line + 1;

/** `line 4`, or `lines 4-9`. */
function linesOf(sf: ts.SourceFile, statements: readonly ts.Statement[]): string {
  const first = lineOf(sf, statements[0].getStart(sf));
  const last = lineOf(sf, statements[statements.length - 1].end);
  return first === last ? `line ${first}` : `lines ${first}-${last}`;
}

/**
 * The code the macros put in place of the file's, each piece under a comment
 * that says which source lines it is for. Statements left as written are
 * counted, not printed, and an import that only lost names (a macro's own) is
 * not shown.
 *
 * @param failed - The expansion reported errors, so "nothing changed" may be their doing
 */
export function formatChangedStatements(
  result: Expanded,
  fileName: string,
  failed: boolean = false
): string {
  const { source, expanded, changes } = viewOf(result, fileName);
  const imported = new Set(source.statements.filter(ts.isImportDeclaration).flatMap(bindingsOf));
  const parts: string[] = [];
  for (const { from, to, after } of changes) {
    const made = to.filter((s) =>
      ts.isImportDeclaration(s)
        ? bindingsOf(s).some((b) => !imported.has(b))
        : // The `export {}` that keeps a file a module once its imports are gone.
          !(ts.isExportDeclaration(s) && tokensOf(s, expanded) === "export\0{\0}")
    );
    const replaced = from.filter((s) => !ts.isImportDeclaration(s));
    if (made.length === 0 && replaced.length === 0) continue;
    const where =
      replaced.length > 0
        ? `${linesOf(source, replaced)}${made.length > 0 ? "" : ": removed"}`
        : after
          ? `added after line ${lineOf(source, after.end)}`
          : "added at the start";
    parts.push([`// ${where}`, ...made.map((s) => s.getText(expanded))].join("\n"));
  }
  if (parts.length === 0) {
    return failed
      ? "// Nothing changed: see the errors above."
      : "// The macros changed nothing in this file.";
  }
  return `${parts.join("\n\n")}\n\n// The rest is as written. For the whole file: --full`;
}

/**
 * A diff of the source and its expansion, by statement: both sides are printed
 * the same way, so a line that differs is one a macro changed.
 *
 * @param result - A TransformResult (needs original and code)
 * @param contextLines - Unchanged lines shown around a change within a statement (default 3)
 * @param fileName - Its extension says how to parse the text (default: a `.ts` file)
 */
export function formatExpansions(
  result: Expanded,
  contextLines: number = 3,
  fileName: string = "file.ts"
): string {
  const { source, expanded, changes } = viewOf(result, fileName);
  if (changes.length === 0) return "No changes.";
  const linesFor = (statements: readonly ts.Statement[], sf: ts.SourceFile): string[] =>
    statements.flatMap((s) => print(s, sf).split("\n"));

  return changes
    .map(({ from, to, after }) => {
      const lines = diffLines(linesFor(from, source), linesFor(to, expanded));
      const where =
        from.length > 0
          ? linesOf(source, from)
          : after
            ? `after line ${lineOf(source, after.end)}`
            : "at the start";
      return [`@@ ${where} @@`, ...nearChanges(lines, contextLines)].join("\n");
    })
    .join("\n");
}

/** The changed lines and `context` lines around each, with `···` where others are left out. */
function nearChanges(lines: readonly Line[], context: number): string[] {
  const shown = lines.map((_, i) =>
    lines.slice(Math.max(0, i - context), i + context + 1).some((l) => l.kind !== " ")
  );
  return lines.flatMap(({ kind, text }, i) =>
    shown[i] ? [`${kind} ${text}`] : i > 0 && !shown[i - 1] ? [] : ["···"]
  );
}
