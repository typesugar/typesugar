/**
 * @typesugar/units — Macro definitions (BUILD-TIME ONLY).
 *
 * This entry imports `typescript` and is loaded by the transformer at build time
 * (via the `./macros` subpath). It must NOT be imported by application runtime
 * code — the runtime `units` fallback + unit constructors live in the package's
 * `.` entry. See PEP-050.
 *
 * Provides the `units` tagged-template / call macro that parses unit literals at
 * compile time:
 *   const distance = units`5 meters`;
 *   const speed = units`100 km/h`;
 *   const force = units`9.8 N`;
 */

import * as ts from "typescript";
import { defineExpressionMacro, globalRegistry, MacroContext } from "@typesugar/core";
import { lookupUnitAlias } from "./unit-aliases.js";

/** Module the generated constructor calls refer to (the runtime `.` entry). */
const UNITS_MODULE = "@typesugar/units";

/**
 * Parse a unit literal string like "5 meters" or "100 km/h"
 */
function parseUnitLiteral(text: string): { value: number; unit: string } | null {
  const trimmed = text.trim();

  // Try to match: number followed by optional whitespace and unit
  const match = trimmed.match(/^(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)\s*(.+)?$/i);

  if (!match) {
    return null;
  }

  const value = parseFloat(match[1]);
  const unit = match[2]?.trim() || "";

  return { value, unit };
}

/**
 * Units tagged template macro
 *
 * units`5 meters` => meters(5)
 * units`100 km/h` => kilometersPerHour(100)
 */
export const unitsMacro = defineExpressionMacro({
  name: "units",
  // Only the placeholder exported by @typesugar/units (or a barrel that
  // re-exports it, e.g. @typesugar/math's `units`) activates the macro, not
  // any function that happens to be named `units` -- @typesugar/math's own
  // modular `units(modulus)` (exported as `modUnits`) used to be expanded.
  module: "@typesugar/units",
  description: "Parse unit literals at compile time",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    const factory = ctx.factory;

    // Handle tagged template literal
    if (args.length === 1 && ts.isTemplateLiteral(args[0])) {
      const template = args[0];

      // Simple case: no substitutions
      if (ts.isNoSubstitutionTemplateLiteral(template)) {
        return parseAndCreateUnit(ctx, template.text, callExpr);
      }

      // Template with substitutions - we need to handle this differently
      // For now, error on complex templates
      ctx.reportError(callExpr, "units template literals with substitutions are not yet supported");
      return callExpr;
    }

    // Handle direct string argument: units("5 meters")
    if (args.length === 1 && ts.isStringLiteral(args[0])) {
      return parseAndCreateUnit(ctx, args[0].text, callExpr);
    }

    // Handle number + unit string: units(5, "meters")
    if (args.length === 2) {
      const valueArg = args[0];
      const unitArg = args[1];

      if (ts.isStringLiteral(unitArg)) {
        const unitText = unitArg.text.trim();
        const fnName = lookupUnitAlias(unitText);

        if (!fnName) {
          ctx.reportError(callExpr, `Unknown unit: ${unitText}`);
          return callExpr;
        }

        // Generate: unitFn(value)
        return factory.createCallExpression(constructorRef(ctx, fnName), undefined, [valueArg]);
      }
    }

    ctx.reportError(
      callExpr,
      "Invalid units() call - expected a string literal or tagged template"
    );
    return callExpr;
  },
});

/**
 * The runtime constructor `fnName`. The user usually imports only `units`, which
 * the transformer strips, so the import is added here; `ensureImport` aliases it
 * when the file binds the name anywhere, locals included.
 */
function constructorRef(ctx: MacroContext, fnName: string): ts.Identifier {
  return ctx.ensureImport(fnName, UNITS_MODULE);
}

/**
 * Helper to parse a unit string and create the appropriate function call
 */
function parseAndCreateUnit(ctx: MacroContext, text: string, errorNode: ts.Node): ts.Expression {
  const factory = ctx.factory;
  const parsed = parseUnitLiteral(text);

  if (!parsed) {
    ctx.reportError(errorNode, `Invalid unit literal: ${text}`);
    return errorNode as ts.Expression;
  }

  const { value, unit } = parsed;

  // If no unit specified, just return the number
  if (!unit) {
    return numberLiteral(factory, value);
  }

  const fnName = lookupUnitAlias(unit);

  if (!fnName) {
    ctx.reportError(errorNode, `Unknown unit: ${unit}`);
    return errorNode as ts.Expression;
  }

  return factory.createCallExpression(constructorRef(ctx, fnName), undefined, [
    numberLiteral(factory, value),
  ]);
}

/**
 * A numeric literal for `value`. TypeScript's factory rejects negative
 * numeric literals (they are `-` applied to a positive literal in the AST),
 * so a negative literal such as `-5 m` used to crash the expansion.
 */
function numberLiteral(factory: ts.NodeFactory, value: number): ts.Expression {
  if (value < 0 || Object.is(value, -0)) {
    return factory.createPrefixUnaryExpression(
      ts.SyntaxKind.MinusToken,
      factory.createNumericLiteral(-value)
    );
  }
  return factory.createNumericLiteral(value);
}

// ============================================================================
// Register
// ============================================================================

export function register(): void {
  globalRegistry.register(unitsMacro);
}

// Auto-register on import (the transformer loads this entry for its side effects).
register();
