/**
 * Finds the object a JavaScript or TypeScript config file exports, so that a
 * command can add to it without touching the rest of the file.
 */
import * as ts from "typescript";

export function parseConfigFile(fileName: string, text: string): ts.SourceFile {
  const kind = /\.[cm]?ts$/.test(fileName) ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  return ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind);
}

/** What `export default` or `module.exports =` exports, and which of the two it is. */
export function findExportedConfig(
  sourceFile: ts.SourceFile
): { expression: ts.Expression; commonJs: boolean } | undefined {
  for (const stmt of sourceFile.statements) {
    if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
      return { expression: stmt.expression, commonJs: false };
    }
    if (
      ts.isExpressionStatement(stmt) &&
      ts.isBinaryExpression(stmt.expression) &&
      stmt.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      isModuleExports(stmt.expression.left)
    ) {
      return { expression: stmt.expression.right, commonJs: true };
    }
  }
  return undefined;
}

function isModuleExports(node: ts.Expression): boolean {
  return (
    ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "module" &&
    node.name.text === "exports"
  );
}

/** `expression` without the parentheses, `as`, `satisfies` or `!` around it. */
function unwrapSyntax(expression: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isSatisfiesExpression(expression) ||
    ts.isNonNullExpression(expression)
  ) {
    expression = expression.expression;
  }
  return expression;
}

/** The config inside `defineConfig(...)` (or `x.defineConfig(...)`), parentheses and casts. */
export function unwrapConfig(expression: ts.Expression): ts.Expression {
  const expr = unwrapSyntax(expression);
  if (!ts.isCallExpression(expr) || expr.arguments.length !== 1) return expr;
  const callee = expr.expression;
  const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
  return ts.isIdentifier(name) && name.text === "defineConfig"
    ? unwrapSyntax(expr.arguments[0])
    : expr;
}

/**
 * The property that sets `name` in the object `obj` evaluates to. "unknown"
 * when the syntax doesn't say: a spread or a computed name that may set it,
 * or a shorthand, method or accessor of that name.
 */
export function findConfigProperty(
  obj: ts.ObjectLiteralExpression,
  name: string
): ts.PropertyAssignment | "absent" | "unknown" {
  // The last one wins, as it does when the object is built.
  for (const prop of [...obj.properties].reverse()) {
    if (ts.isSpreadAssignment(prop) || ts.isComputedPropertyName(prop.name)) return "unknown";
    const isNamed =
      (ts.isIdentifier(prop.name) || ts.isStringLiteralLike(prop.name)) && prop.name.text === name;
    if (isNamed) return ts.isPropertyAssignment(prop) ? prop : "unknown";
  }
  return "absent";
}
