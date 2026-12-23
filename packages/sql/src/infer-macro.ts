/**
 * sql$ Macro — Compile-Time SQL Type Inference
 *
 * This macro parses SQL at compile time and infers:
 * - Parameter types from interpolated values
 * - Whether the statement returns rows
 *
 * ## Usage
 *
 * ### Basic Parameter Inference
 *
 * ```typescript
 * // Types inferred from interpolation
 * const findUser = sql$`SELECT * FROM users WHERE id = ${userId}`;
 * // userId: number => TypedFragment<[number], User>
 * ```
 *
 * ### Explicit Result Type
 *
 * ```typescript
 * const findUser = sql$<User>`SELECT id, name FROM users WHERE id = ${userId}`;
 * // TypedFragment<[number], User>
 * ```
 *
 * ### No Schema
 *
 * Column types are not looked up: without an explicit type argument a SELECT
 * infers `Record<string, unknown>`.
 *
 * ## SQL Parsing
 *
 * The macro performs basic SQL parsing to:
 * 1. Identify statement type (SELECT, INSERT, UPDATE, DELETE)
 * 2. Extract column names from SELECT
 * 3. Identify table references
 * 4. Track parameter positions
 *
 * ## Zero-Cost
 *
 * The type information exists only at compile time. At runtime the output is
 * `__typed_sql_build<P, R>(segments, [e0, e1, ...])` — interpolated values are
 * bound as plain params and Fragment/TypedFragment interpolations are inlined,
 * exactly like `sql```'s `__sql_build` (SQL-2). Runtime names are imported via
 * `ctx.ensureImport` (SQL-4).
 *
 * @module
 */

import * as ts from "typescript";
import { defineExpressionMacro, type MacroContext, isSyntheticNode } from "@typesugar/core";
import { runtimeRef } from "./derive-common.js";
import { warnAboutSql } from "./macro.js";
import { returnsRows } from "./sql-text.js";

// ============================================================================
// SQL Statement Types
// ============================================================================

type SqlStatementType = "SELECT" | "INSERT" | "UPDATE" | "DELETE" | "WITH" | "UNKNOWN";

interface ParsedSql {
  type: SqlStatementType;
  tables: string[];
  columns: string[] | "*";
  paramCount: number;
  /** Whether running it gives rows (a SELECT, a WITH ending in one, or a RETURNING). */
  returnsRows: boolean;
}

// ============================================================================
// SQL Parser (Compile-Time)
// ============================================================================

/**
 * Parse SQL statement to extract type-relevant information.
 * This is a simplified parser for compile-time use.
 */
function parseSql(sql: string): ParsedSql {
  const normalized = sql.trim().toUpperCase();

  let type: SqlStatementType = "UNKNOWN";
  if (normalized.startsWith("SELECT")) type = "SELECT";
  else if (normalized.startsWith("INSERT")) type = "INSERT";
  else if (normalized.startsWith("UPDATE")) type = "UPDATE";
  else if (normalized.startsWith("DELETE")) type = "DELETE";
  else if (normalized.startsWith("WITH")) type = "WITH";

  // Extract tables (simplified)
  const tables: string[] = [];
  const fromMatch = sql.match(/\bFROM\s+(\w+)/i);
  if (fromMatch) tables.push(fromMatch[1].toLowerCase());

  const intoMatch = sql.match(/\bINTO\s+(\w+)/i);
  if (intoMatch) tables.push(intoMatch[1].toLowerCase());

  const updateMatch = sql.match(/\bUPDATE\s+(\w+)/i);
  if (updateMatch) tables.push(updateMatch[1].toLowerCase());

  // Extract columns from SELECT
  let columns: string[] | "*" = "*";
  if (type === "SELECT" || type === "WITH") {
    const selectMatch = sql.match(/SELECT\s+([\s\S]+?)\s+FROM/i);
    if (selectMatch) {
      const colStr = selectMatch[1].trim();
      if (colStr === "*") {
        columns = "*";
      } else {
        // Parse column list
        columns = parseColumnList(colStr);
      }
    }
  }

  // Count parameters (? placeholders after transformation)
  const paramCount = (sql.match(/\?/g) || []).length;

  return { type, tables, columns, paramCount, returnsRows: returnsRows(sql) };
}

/**
 * Parse a SELECT column list into individual column/alias names.
 */
function parseColumnList(colStr: string): string[] {
  const columns: string[] = [];
  let depth = 0;
  let current = "";

  for (const char of colStr) {
    if (char === "(") depth++;
    if (char === ")") depth--;
    if (char === "," && depth === 0) {
      const col = extractColumnName(current.trim());
      if (col) columns.push(col);
      current = "";
    } else {
      current += char;
    }
  }

  const lastCol = extractColumnName(current.trim());
  if (lastCol) columns.push(lastCol);

  return columns;
}

/**
 * Extract the final column name (after AS alias, or from expression).
 */
function extractColumnName(expr: string): string | null {
  // Handle AS alias
  const asMatch = expr.match(/\bAS\s+["']?(\w+)["']?\s*$/i);
  if (asMatch) return asMatch[1].toLowerCase();

  // Handle table.column
  const dotMatch = expr.match(/\.(\w+)\s*$/);
  if (dotMatch) return dotMatch[1].toLowerCase();

  // Handle simple column name
  const simpleMatch = expr.match(/^["']?(\w+)["']?\s*$/);
  if (simpleMatch) return simpleMatch[1].toLowerCase();

  // Handle function(x) - use function name as hint
  const funcMatch = expr.match(/^(\w+)\s*\(/);
  if (funcMatch) return funcMatch[1].toLowerCase();

  return null;
}

// ============================================================================
// sql$ Macro Implementation
// ============================================================================

export const sql$Macro = defineExpressionMacro({
  name: "sql$",
  module: "@typesugar/sql",
  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    const factory = ctx.factory;
    const typeChecker = ctx.typeChecker;

    // Get type arguments if provided: sql$<User>`...`
    const typeArgs = callExpr.typeArguments;
    let explicitResultType: ts.TypeNode | undefined;

    if (typeArgs && typeArgs.length > 0) {
      explicitResultType = typeArgs[0];
    }

    // Must be called with a tagged template literal
    const template = args[0];
    if (!template) {
      ctx.reportError(callExpr, "sql$ requires a template literal argument");
      return callExpr;
    }

    // Handle tagged template: sql$`...`
    if (ts.isTaggedTemplateExpression(callExpr.parent)) {
      return expandTaggedTemplate(ctx, callExpr.parent, explicitResultType);
    }

    // Handle call with template: sql$(`...`)
    if (ts.isTemplateExpression(template) || ts.isNoSubstitutionTemplateLiteral(template)) {
      // The transformer hands a tagged template over in place of the call.
      const node: ts.Node = callExpr;
      const tag = ts.isTaggedTemplateExpression(node) ? node.tag : callExpr.expression;
      return expandTemplate(ctx, template, tag, explicitResultType);
    }

    ctx.reportError(
      callExpr,
      "sql$ must be used with a template literal: sql$`...` or sql$(`...`)"
    );
    return callExpr;
  },
});

/**
 * Expand a tagged template: sql$`SELECT ...`
 */
function expandTaggedTemplate(
  ctx: MacroContext,
  node: ts.TaggedTemplateExpression,
  explicitResultType: ts.TypeNode | undefined
): ts.Expression {
  const factory = ctx.factory;
  const template = node.template;

  if (ts.isNoSubstitutionTemplateLiteral(template)) {
    // No interpolations: sql$`SELECT 1`
    const sqlText = template.text;
    const parsed = parseSql(sqlText);
    warnAboutSql(ctx, template, sqlText);

    return createTypedFragmentCall(ctx, [sqlText], [], parsed, explicitResultType);
  }

  if (ts.isTemplateExpression(template)) {
    return expandTemplate(ctx, template, node.tag, explicitResultType);
  }

  return node;
}

/**
 * Expand a template expression with interpolations.
 */
function expandTemplate(
  ctx: MacroContext,
  template: ts.TemplateExpression | ts.NoSubstitutionTemplateLiteral,
  tag: ts.Expression,
  explicitResultType: ts.TypeNode | undefined
): ts.Expression {
  const factory = ctx.factory;
  const typeChecker = ctx.typeChecker;

  if (ts.isNoSubstitutionTemplateLiteral(template)) {
    const sqlText = template.text;
    const parsed = parseSql(sqlText);
    warnAboutSql(ctx, template, sqlText);
    return createTypedFragmentCall(ctx, [sqlText], [], parsed, explicitResultType);
  }

  // Extract segments and expressions
  const segments: string[] = [template.head.text];
  const expressions: ts.Expression[] = [];
  const paramTypes: ParamSlot[] = [];
  let skippedSynthetic = false;

  for (const span of template.templateSpans) {
    segments.push(span.literal.text);
    expressions.push(span.expression);

    // Get the type of each interpolated expression. A macro-generated
    // (synthetic) interpolation is outside the checker's contract — skip it
    // and type that param as `unknown` (CLAUDE.md; SQL-18).
    if (isSyntheticNode(span.expression)) {
      skippedSynthetic = true;
      paramTypes.push({ kind: "value", type: undefined });
    } else {
      paramTypes.push(
        classifyInterpolation(typeChecker, typeChecker.getTypeAtLocation(span.expression), tag)
      );
    }
  }
  if (skippedSynthetic) {
    ctx.reportWarning(
      template,
      "sql$: some interpolations are macro-generated; their parameter types could not be " +
        "inferred and are typed as unknown"
    );
  }

  // Build full SQL for parsing (with placeholders)
  const fullSql = segments.reduce((acc, seg, i) => {
    if (i === 0) return seg;
    return acc + "?" + seg;
  }, "");

  const parsed = parseSql(fullSql);
  warnAboutSql(ctx, template, fullSql);

  return createTypedFragmentCall(
    ctx,
    segments,
    expressions,
    parsed,
    explicitResultType,
    paramTypes
  );
}

/**
 * One interpolation's contribution to the parameter tuple: a single bound
 * value, or a spliced-in fragment whose own params are spread (`...P2` for a
 * `TypedFragment<P2, _>`, `...unknown[]` for an untyped `Fragment`). A union of
 * typed fragments, as `whenTyped` gives, spreads the union of their params.
 */
type ParamSlot =
  | { kind: "value"; type: ts.Type | undefined }
  | { kind: "spread"; params: readonly ts.Type[] | undefined };

/**
 * The `Fragment` and `TypedFragment` classes, as symbols: the exports of the
 * module that declares the `sql$` the user wrote (aliases followed). Compared by
 * identity, so a user class of the same name is an ordinary value.
 */
function fragmentClasses(
  checker: ts.TypeChecker,
  tag: ts.Expression
): { fragment?: ts.Symbol; typedFragment?: ts.Symbol } {
  if (isSyntheticNode(tag)) return {};
  const follow = (s: ts.Symbol | undefined) =>
    s && s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;
  const file = follow(checker.getSymbolAtLocation(tag))?.declarations?.[0]?.getSourceFile();
  const module = file && checker.getSymbolAtLocation(file);
  if (!module) return {};
  return {
    fragment: follow(checker.tryGetMemberInModuleExports("Fragment", module)),
    typedFragment: follow(checker.tryGetMemberInModuleExports("TypedFragment", module)),
  };
}

function classifyInterpolation(
  checker: ts.TypeChecker,
  type: ts.Type,
  tag: ts.Expression
): ParamSlot {
  const members = type.isUnion?.() ? type.types : [type];
  const classes = members.some((t) => t.getSymbol()) ? fragmentClasses(checker, tag) : {};
  const isTyped = (t: ts.Type) => !!classes.typedFragment && t.symbol === classes.typedFragment;
  const isUntyped = (t: ts.Type) => !!classes.fragment && t.symbol === classes.fragment;
  if (members.every(isTyped)) {
    const params = members.map((t) => checker.getTypeArguments(t as ts.TypeReference)[0]);
    return { kind: "spread", params };
  }
  // A fragment in some cases and a value in others contributes any number of params.
  if (members.some((t) => isTyped(t) || isUntyped(t))) return { kind: "spread", params: undefined };
  // Widen literal types: `${0}` binds a number, not the literal `0` — a
  // literal param type would make andTyped/orTyped over fragments built from
  // different literals (`${0}` and `${1}`) fail to type-check.
  return { kind: "value", type: checker.getBaseTypeOfLiteralType?.(type) ?? type };
}

/**
 * Create a TypedFragment construction call with inferred types.
 */
function createTypedFragmentCall(
  ctx: MacroContext,
  segments: string[],
  expressions: ts.Expression[],
  parsed: ParsedSql,
  explicitResultType: ts.TypeNode | undefined,
  paramTypes?: ParamSlot[]
): ts.Expression {
  const factory = ctx.factory;
  const typeChecker = ctx.typeChecker;
  const unknownType = () => factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword);

  // Build parameter type tuple. typeToTypeNode can return undefined; fall back
  // to `unknown` rather than leaving a hole that crashes the printer (SQL-18).
  let paramTypeTuple: ts.TypeNode;
  if (paramTypes && paramTypes.length > 0) {
    // Without AllowEmptyTuple there is no node for `[]`, the parameters of an empty fragment.
    const flags = ts.NodeBuilderFlags.NoTruncation | ts.NodeBuilderFlags.AllowEmptyTuple;
    const toNode = (t: ts.Type | undefined): ts.TypeNode | undefined =>
      t && typeChecker.typeToTypeNode(t, undefined, flags);
    const unknownArray = () => factory.createArrayTypeNode(unknownType());
    paramTypeTuple = factory.createTupleTypeNode(
      paramTypes.map((slot) => {
        if (slot.kind === "value") return toNode(slot.type) ?? unknownType();
        if (!slot.params) return factory.createRestTypeNode(unknownArray());
        // Only an array type can be spread, so that is the fallback here.
        const nodes = slot.params.map((t) => toNode(t) ?? unknownArray());
        return factory.createRestTypeNode(
          nodes.length === 1 ? nodes[0] : factory.createUnionTypeNode(nodes)
        );
      })
    );
  } else {
    paramTypeTuple = factory.createTupleTypeNode([]);
  }

  // Determine result type
  let resultType: ts.TypeNode;
  if (explicitResultType) {
    resultType = explicitResultType;
  } else if (parsed.returnsRows) {
    // Column types are not inferred: Record<string, unknown>
    // (= SqlRow), built inline so no type-only import is needed.
    resultType = factory.createTypeReferenceNode("Record", [
      factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword),
      unknownType(),
    ]);
  } else {
    resultType = factory.createKeywordTypeNode(ts.SyntaxKind.VoidKeyword);
  }

  // Create: __typed_sql_build<P, R>(segments, [e0, e1, ...]) — plain params,
  // fragment interpolations inlined at runtime (SQL-2).
  const segmentsArray = factory.createArrayLiteralExpression(
    segments.map((s) => factory.createStringLiteral(s))
  );
  const paramsArray = factory.createArrayLiteralExpression(expressions);

  return factory.createCallExpression(
    runtimeRef(ctx, "__typed_sql_build"),
    [paramTypeTuple, resultType],
    [segmentsArray, paramsArray]
  );
}

// ============================================================================
// Query Builder DSL
// ============================================================================
// NOTE (PEP-050): the runtime `select`/`SelectBuilder` query-builder moved to
// `./query-builder.ts` so the package's `.` entry stays free of `typescript`.
