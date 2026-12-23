/**
 * Doobie-like SQL Macro
 *
 * Compile-time transformation of sql`` tagged template literals into
 * Fragment construction calls. The macro:
 *
 * 1. Parses the template literal segments and interpolations
 * 2. Distinguishes between Fragment-typed interpolations (inlined as sub-fragments)
 *    and plain values (bound as parameters)
 * 3. Validates basic SQL syntax at compile time
 * 4. Generates efficient Fragment construction code
 *
 * @example
 * ```typescript
 * // Input:
 * const q = sql`SELECT * FROM users WHERE name = ${name} AND age > ${age}`;
 *
 * // Expands to (with `import { __sql_build } from "@typesugar/sql"` added):
 * const q = __sql_build(
 *   ["SELECT * FROM users WHERE name = ", " AND age > ", ""],
 *   [name, age]
 * );
 * ```
 *
 * Fragment interpolations are inlined at runtime by `__sql_build`:
 * ```typescript
 * const cond = sql`WHERE active = ${true}`;
 * const q = sql`SELECT * FROM users ${cond}`;   // → __sql_build([...], [cond])
 * ```
 *
 * Runtime names in the output are imported via `ctx.ensureImport` (SQL-4).
 */

import * as ts from "typescript";
import { defineExpressionMacro, globalRegistry, MacroContext } from "@typesugar/core";
import { runtimeRef } from "./derive-common.js";
import { scanSql } from "./sql-text.js";

// ============================================================================
// SQL Macro Definition
// ============================================================================

export const sqlMacro = defineExpressionMacro({
  name: "sql",
  module: "@typesugar/sql",
  description: "Doobie-style composable SQL fragments with type-safe parameter binding",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    const factory = ctx.factory;

    // sql`` is invoked as an expression macro wrapping a template literal
    if (args.length !== 1 || !ts.isTemplateLiteral(args[0])) {
      ctx.reportError(callExpr, "sql expects a tagged template literal: sql`...`");
      return callExpr;
    }

    const template = args[0];

    // -----------------------------------------------------------------------
    // No-substitution template: sql`SELECT 1`
    // -----------------------------------------------------------------------
    if (ts.isNoSubstitutionTemplateLiteral(template)) {
      const sqlText = template.text;
      warnAboutSql(ctx, callExpr, sqlText);

      // new Fragment(["SELECT 1"], [])
      return createFragmentConstructor(ctx, [sqlText], []);
    }

    // -----------------------------------------------------------------------
    // Template with interpolations
    // -----------------------------------------------------------------------
    if (ts.isTemplateExpression(template)) {
      const segments: string[] = [template.head.text];
      const interpolations: ts.Expression[] = [];

      for (const span of template.templateSpans) {
        interpolations.push(span.expression);
        segments.push(span.literal.text);
      }

      // Validate the combined SQL text (with placeholders)
      warnAboutSql(ctx, callExpr, segments.join("?"));

      // Generate: __sql_build(["seg0", "seg1", ...], [expr0, expr1, ...])
      // The runtime helper handles Fragment vs plain value interpolations
      return createSqlBuildCall(ctx, segments, interpolations);
    }

    return callExpr;
  },
});

// ============================================================================
// AST Construction Helpers
// ============================================================================

/**
 * Generate: new Fragment(segments, params)
 *
 * Used when all interpolations are known to be plain params (no sub-fragments).
 */
function createFragmentConstructor(
  ctx: MacroContext,
  segments: string[],
  params: ts.Expression[]
): ts.Expression {
  const factory = ctx.factory;
  const segmentsArray = factory.createArrayLiteralExpression(
    segments.map((s) => factory.createStringLiteral(s))
  );

  const paramsArray = factory.createArrayLiteralExpression(params);

  return factory.createNewExpression(runtimeRef(ctx, "Fragment"), undefined, [
    segmentsArray,
    paramsArray,
  ]);
}

/**
 * Generate: __sql_build(["seg0", "seg1", ...], [expr0, expr1, ...])
 *
 * `__sql_build` is a runtime helper exported from @typesugar/sql; the import is
 * added by `ctx.ensureImport` (aliased if the name is already taken).
 *
 * The runtime helper inspects each interpolation at runtime:
 * - If it's a Fragment, it inlines its SQL and params
 * - Otherwise, it treats it as a bound parameter
 *
 * This allows mixing Fragment composition and parameter binding in one template.
 */
function createSqlBuildCall(
  ctx: MacroContext,
  segments: string[],
  interpolations: ts.Expression[]
): ts.Expression {
  const factory = ctx.factory;
  const segmentsArray = factory.createArrayLiteralExpression(
    segments.map((s) => factory.createStringLiteral(s))
  );

  const interpolationsArray = factory.createArrayLiteralExpression(interpolations);

  return factory.createCallExpression(runtimeRef(ctx, "__sql_build"), undefined, [
    segmentsArray,
    interpolationsArray,
  ]);
}

// ============================================================================
// Compile-Time SQL Validation
// ============================================================================

/** Report what looks wrong with a macro's SQL text, as a warning on `node`. */
export function warnAboutSql(ctx: MacroContext, node: ts.Node, sql: string): void {
  const problem = validateSqlFragment(sql);
  if (problem) ctx.reportWarning(node, `SQL warning: ${problem}`);
}

function validateSqlFragment(sql: string): string | null {
  const { code, hasLineComment } = scanSql(sql);

  let depth = 0;
  for (const char of code) {
    if (char === "(") depth++;
    if (char === ")") depth--;
    if (depth < 0) return "Unbalanced parentheses";
  }
  if (depth !== 0) return "Unbalanced parentheses";

  // Every closed string literal is gone from `code`, so a quote left is unclosed.
  if (code.includes("'")) return "Unbalanced single quotes";

  if (hasLineComment) return "SQL comment detected — ensure this is intentional";

  return null;
}

// ============================================================================
// Register
// ============================================================================

export function register(): void {
  globalRegistry.register(sqlMacro);
}

// Auto-register
register();
