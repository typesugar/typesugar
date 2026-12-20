/**
 * Expanded code with the declared-view assertions of `@opaque`/`@adt` erasure
 * removed (PEP-060 item 3 W2), for tests that check the runtime shape of an
 * erasure (`Some(5)` → `5`) rather than its types.
 *
 * An erasure point is written `((e satisfies U) as unknown as T)` or
 * `(e as unknown as T)`; TypeScript's emit drops both, so the JS is `e`. This
 * removes them on the syntax tree, the way emit does, and prints the result.
 * Any other `as unknown as` in the code is removed too, which is harmless for
 * a test of the shape.
 */

import * as ts from "typescript";

function isUnknownKeyword(node: ts.TypeNode): boolean {
  return node.kind === ts.SyntaxKind.UnknownKeyword;
}

/** `e` if `node` is `((e satisfies U) as unknown as T)` or `(e as unknown as T)`, parentheses optional. */
function erased(node: ts.Node): ts.Expression | undefined {
  let n: ts.Node = node;
  while (ts.isParenthesizedExpression(n)) n = n.expression;
  if (!ts.isAsExpression(n)) return undefined;
  const inner = n.expression;
  if (!ts.isAsExpression(inner) || !isUnknownKeyword(inner.type)) return undefined;
  let e: ts.Expression = inner.expression;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (ts.isSatisfiesExpression(e)) e = e.expression;
  return e;
}

export function withoutErasureAssertions(code: string, fileName = "expanded.ts"): string {
  const source = ts.createSourceFile(
    fileName,
    code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );
  // The parser recovers from errors, so broken text would pass for its shape.
  const { parseDiagnostics } = source as unknown as { parseDiagnostics: ts.Diagnostic[] };
  if (parseDiagnostics.length > 0) {
    const first = ts.flattenDiagnosticMessageText(parseDiagnostics[0].messageText, "\n");
    throw new Error(`the expanded code has a syntax error: ${first}\n${code}`);
  }
  const result = ts.transform(source, [
    (context) => {
      const visit = (node: ts.Node): ts.Node => {
        const e = erased(node);
        // The parent's update adds back any parentheses the result needs.
        if (e) return ts.visitNode(e, visit) as ts.Expression;
        return ts.visitEachChild(node, visit, context);
      };
      return (file) => ts.visitNode(file, visit) as ts.SourceFile;
    },
  ]);
  const printed = ts.createPrinter().printFile(result.transformed[0]);
  result.dispose();
  return printed;
}
