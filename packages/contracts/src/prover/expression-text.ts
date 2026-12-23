/**
 * Reading an expression a declaration carries as text (BUILD-TIME ONLY).
 *
 * A condition another package publishes can only travel in a comment, so the
 * checker hands it over as text: a refined type's `@refinement` predicate, a
 * function's `@contractEnsures`. It is read for facts; no code is made from it.
 * (CLAUDE.md, "Code generation": the parsing exceptions.)
 */

import * as ts from "typescript";

/** `text` as one expression, or undefined when it is anything else. */
export function parseExpressionText(
  text: string,
  fileName: string
): { readonly sourceFile: ts.SourceFile; readonly expression: ts.Expression } | undefined {
  // Parenthesized on their own lines, so the text must be one expression
  // (`a) || (b` is not) and a trailing `//` comment cannot swallow the `)`.
  const sourceFile = ts.createSourceFile(
    fileName,
    `(\n${text}\n)`,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );
  const parseErrors =
    (sourceFile as unknown as { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics ??
    [];
  const [statement, ...others] = sourceFile.statements;
  return parseErrors.length === 0 &&
    others.length === 0 &&
    statement !== undefined &&
    ts.isExpressionStatement(statement) &&
    ts.isParenthesizedExpression(statement.expression)
    ? { sourceFile, expression: statement.expression.expression }
    : undefined;
}
