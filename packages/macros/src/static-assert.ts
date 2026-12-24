/**
 * Static Assertion and Compile-Time Diagnostic Macros
 *
 * Provides compile-time assertions and diagnostic emission:
 * - `staticAssert(condition, message)` — fails compilation if condition is false
 * - `compileError(message)` — unconditionally emits a compile error
 * - `compileWarning(message)` — unconditionally emits a compile warning
 *
 * Inspired by: Rust's `compile_error!`, `static_assert!`, C++ `static_assert`
 *
 * @example
 * ```typescript
 * import { staticAssert, compileError, compileWarning } from "typesugar";
 *
 * staticAssert(comptime(() => MAX_SIZE <= 1024), "MAX_SIZE must be <= 1024");
 *
 * compileWarning("This module is deprecated, use newModule instead");
 *
 * // In unreachable code:
 * compileError("This code path should never be reached");
 * ```
 */

import * as ts from "typescript";
import { defineExpressionMacro, globalRegistry, createRemoveExpression } from "@typesugar/core";
import { MacroContext } from "@typesugar/core";
import { MacroContextImpl } from "@typesugar/core";
import { TS9217, TS9219 } from "@typesugar/core";

// =============================================================================
// staticAssert — Compile-time assertion
// =============================================================================

export const staticAssertMacro = defineExpressionMacro({
  name: "staticAssert",
  module: "typesugar",
  cacheable: false, // produces diagnostics as side effects — must re-run every time
  description:
    "Assert a condition at compile time. Fails compilation with a message if the condition is false.",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    if (args.length < 1 || args.length > 2) {
      ctx.reportError(
        callExpr,
        "staticAssert expects 1-2 arguments: staticAssert(condition, message?)"
      );
      return createRemoveExpression(ctx.factory);
    }

    const conditionArg = args[0];
    const messageArg = args[1];

    // Extract the message string (if provided)
    let message = "Static assertion failed";
    let whyNoMessage: string | undefined;
    if (messageArg) {
      if (ts.isStringLiteral(messageArg)) {
        message = messageArg.text;
      } else if (ts.isNoSubstitutionTemplateLiteral(messageArg)) {
        message = messageArg.text;
      } else {
        // Try to evaluate the message at compile time
        const msgResult = ctx.evaluate(messageArg);
        if (msgResult.kind === "string") {
          message = msgResult.value;
        } else {
          const why = msgResult.kind === "error" ? msgResult.message : `it is a ${msgResult.kind}`;
          whyNoMessage = `The message isn't known: ${why}`;
        }
      }
    }

    // Build a readable comment for the output. The mark must say what
    // actually happened: a failed assertion (TS9217) printing "✓" in the
    // output read as a pass (docs review r3 #4).
    const label = onOneLine(
      messageArg && !whyNoMessage
        ? ` staticAssert: "${message}"`
        : ` staticAssert(${printConditionBrief(conditionArg)})`
    );
    const comment = `${label} ✓`;
    const failedComment = `${label} ✗ FAILED`;
    const unverifiedComment = `${label} (unverified — not a compile-time constant)`;

    // Evaluate the condition at compile time
    const result = ctx.evaluate(conditionArg);

    if (result.kind === "error") {
      ctx
        .diagnostic(TS9219)
        .at(callExpr)
        .note(result.message)
        .note(whyNoMessage ?? `Original message: ${message}`)
        .emit();
      return createRemoveExpression(ctx.factory, unverifiedComment);
    }

    // Convert to boolean
    const boolValue = comptimeToBoolean(result);

    if (boolValue === false) {
      const failure = ctx.diagnostic(TS9217).at(callExpr).withArgs({ message });
      if (whyNoMessage) failure.note(whyNoMessage);
      failure.emit();
      return createRemoveExpression(ctx.factory, failedComment);
    } else if (boolValue === null) {
      ctx
        .diagnostic(TS9219)
        .at(callExpr)
        .note(`Cannot convert ${result.kind} to boolean`)
        .note(whyNoMessage ?? `Original message: ${message}`)
        .emit();
      return createRemoveExpression(ctx.factory, unverifiedComment);
    }

    // Assertion passes — replace with a comment
    return createRemoveExpression(ctx.factory, comment);
  },
});

// =============================================================================
// compileError — Unconditional compile-time error
// =============================================================================

export const compileErrorMacro = defineExpressionMacro({
  name: "compileError",
  module: "typesugar",
  cacheable: false,
  description:
    "Unconditionally emit a compile-time error. Useful for marking unreachable code or deprecated APIs.",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    if (args.length !== 1) {
      ctx.reportError(callExpr, "compileError expects exactly one argument: compileError(message)");
      return createRemoveExpression(ctx.factory);
    }

    const message = extractStringArg(ctx, args[0], "compileError");
    ctx.reportError(callExpr, message);

    return createRemoveExpression(ctx.factory);
  },
});

// =============================================================================
// compileWarning — Unconditional compile-time warning
// =============================================================================

export const compileWarningMacro = defineExpressionMacro({
  name: "compileWarning",
  module: "typesugar",
  cacheable: false,
  description:
    "Unconditionally emit a compile-time warning. Useful for deprecation notices or performance hints.",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    if (args.length !== 1) {
      ctx.reportError(
        callExpr,
        "compileWarning expects exactly one argument: compileWarning(message)"
      );
      return createRemoveExpression(ctx.factory);
    }

    const message = extractStringArg(ctx, args[0], "compileWarning");
    ctx.reportWarning(callExpr, message);

    return createRemoveExpression(ctx.factory);
  },
});

// =============================================================================
// Helpers
// =============================================================================

const printer = ts.createPrinter({ removeComments: true });

/**
 * `text` with its line terminators escaped. The comment is printed after `//`,
 * which any of the four ends, U+2028 and U+2029 included.
 */
function onOneLine(text: string): string {
  return text
    .replaceAll("\r", "\\r")
    .replaceAll("\n", "\\n")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

/**
 * Best-effort short text for a condition expression (for replacement comments).
 * Truncated to avoid enormous comments from complex expressions.
 */
function printConditionBrief(node: ts.Expression): string {
  try {
    const text = printer.printNode(ts.EmitHint.Expression, node, node.getSourceFile());
    return text.length <= 60 ? text : text.slice(0, 57) + "...";
  } catch {
    return "...";
  }
}

/**
 * Extract a string from a macro argument, supporting string literals
 * and compile-time evaluation.
 */
function extractStringArg(ctx: MacroContext, arg: ts.Expression, macroName: string): string {
  if (ts.isStringLiteral(arg)) {
    return arg.text;
  }

  if (ts.isNoSubstitutionTemplateLiteral(arg)) {
    return arg.text;
  }

  // Try compile-time evaluation
  const result = ctx.evaluate(arg);
  if (result.kind === "string") {
    return result.value;
  }

  return `[${macroName}: could not evaluate message at compile time]`;
}

/**
 * Convert a ComptimeValue to a boolean (mirrors context.ts logic).
 */
function comptimeToBoolean(value: import("@typesugar/core").ComptimeValue): boolean | null {
  switch (value.kind) {
    case "boolean":
      return value.value;
    case "number":
      // NaN is falsy in JS, but `NaN !== 0` is true — check it explicitly.
      return value.value !== 0 && !Number.isNaN(value.value);
    case "bigint":
      return value.value !== BigInt(0);
    case "string":
      return value.value !== "";
    case "null":
    case "undefined":
      return false;
    case "array":
    case "object":
    case "function":
      return true;
    default:
      return null;
  }
}

// =============================================================================
// Register macros
// =============================================================================

globalRegistry.register(staticAssertMacro);
globalRegistry.register(compileErrorMacro);
globalRegistry.register(compileWarningMacro);
