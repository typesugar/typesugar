/**
 * @typesugar/strings — Macro definitions (BUILD-TIME ONLY).
 *
 * This entry imports `typescript` and is loaded by the transformer at build time
 * (via the `./macros` subpath). It must NOT be imported by application runtime
 * code — the runtime stubs + helpers live in the package's `.` entry. See PEP-050.
 *
 * Provides the tagged-template macros: regex`...`, html`...`, fmt`...`, raw`...`.
 */

import * as ts from "typescript";
import {
  defineTaggedTemplateMacro,
  globalRegistry,
  isSyntheticNode,
  type MacroContext,
  type TaggedTemplateMacroDef,
} from "@typesugar/core";
import { valuePositions } from "./html-positions.js";

// ============================================================================
// Regex Tagged Template
// ============================================================================

export const regexMacro: TaggedTemplateMacroDef = defineTaggedTemplateMacro({
  name: "regex",
  module: "@typesugar/strings",
  mustExpand: true,
  description: "Create compile-time validated regular expressions",

  expand(ctx: MacroContext, node: ts.TaggedTemplateExpression): ts.Expression {
    const factory = ctx.factory;
    const template = node.template;

    if (!ts.isNoSubstitutionTemplateLiteral(template)) {
      ctx.reportError(node, "regex does not support interpolations");
      return node;
    }

    // Use the RAW text: regex`\d+` must become /\d+/, but the cooked `text`
    // has already turned `\d` into `d`. rawText is set on parsed template
    // literals; fall back to slicing the source between the backticks if not.
    const pattern = template.rawText ?? rawTemplateTextFromSource(template) ?? template.text;

    // Validate regex at compile time
    try {
      new RegExp(pattern);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      ctx.reportError(node, `Invalid regular expression: ${msg}`);
      return node;
    }

    // Return: new RegExp("pattern") — the string literal carries the raw pattern
    // as its value, so the regex source is exactly what the user wrote.
    return factory.createNewExpression(factory.createIdentifier("RegExp"), undefined, [
      factory.createStringLiteral(pattern),
    ]);
  },
});

/**
 * Raw text of a NoSubstitutionTemplateLiteral from the source file, for nodes
 * whose `rawText` isn't populated. Undefined for synthetic nodes (no position).
 */
function rawTemplateTextFromSource(node: ts.NoSubstitutionTemplateLiteral): string | undefined {
  if (node.pos < 0 || node.end < 0) return undefined;
  const sf = node.getSourceFile?.();
  if (!sf) return undefined;
  const text = node.getText(sf);
  if (text.length < 2 || text[0] !== "`" || text[text.length - 1] !== "`") return undefined;
  // Template raw strings normalise CRLF / CR line endings to LF.
  return text.slice(1, -1).replace(/\r\n?/g, "\n");
}

// ============================================================================
// HTML Tagged Template
// ============================================================================

export const htmlMacro: TaggedTemplateMacroDef = defineTaggedTemplateMacro({
  name: "html",
  module: "@typesugar/strings",
  mustExpand: true,
  description: "Create HTML, escaping each value for its position",

  expand(ctx: MacroContext, node: ts.TaggedTemplateExpression): ts.Expression {
    const factory = ctx.factory;
    const template = node.template;

    if (ts.isNoSubstitutionTemplateLiteral(template)) {
      return factory.createStringLiteral(template.text);
    }

    if (!ts.isTemplateExpression(template)) return node;

    const spans = template.templateSpans;
    const positions = valuePositions([template.head.text, ...spans.map((s) => s.literal.text)]);
    let failed = false;
    spans.forEach((span, i) => {
      const position = positions[i];
      if (position?.kind === "error") {
        ctx.reportError(span.expression, `html can't make a value safe ${position.reason}`);
      }
      const typeProblem = unrenderableType(ctx, span.expression);
      if (typeProblem) ctx.reportError(span.expression, typeProblem);
      failed ||= !position || position.kind === "error" || typeProblem !== undefined;
    });
    // The tag stays, so the file throws if it runs in spite of the error.
    if (failed) return node;

    // Build: "head" + escape(value1) + "middle" + escape(value2) + ...
    let result: ts.Expression = factory.createStringLiteral(template.head.text);
    spans.forEach((span, i) => {
      const helper =
        positions[i].kind === "url" ? "__typesugar_escapeUrl" : "__typesugar_escapeHtml";
      const escaped = factory.createCallExpression(
        ctx.ensureImport(helper, "@typesugar/strings"),
        undefined,
        [span.expression]
      );
      result = factory.createBinaryExpression(
        result,
        factory.createToken(ts.SyntaxKind.PlusToken),
        escaped
      );
      if (span.literal.text) {
        result = factory.createBinaryExpression(
          result,
          factory.createToken(ts.SyntaxKind.PlusToken),
          factory.createStringLiteral(span.literal.text)
        );
      }
    });
    return result;
  },
});

/**
 * Why `expr` has no sensible text form, by its type, or undefined. `any` passes:
 * nothing is known about it. Generated nodes have no type to ask for.
 */
function unrenderableType(ctx: MacroContext, expr: ts.Expression): string | undefined {
  if (isSyntheticNode(expr)) return undefined;
  const type = ctx.typeChecker.getTypeAtLocation(expr);
  if (isTextType(ctx.typeChecker, type)) return undefined;
  const hint = ctx.typeChecker.isArrayLikeType(type)
    ? `use .join("")`
    : `pass a string, a number or a bigint, for example with ?? "", a ? b : "" or String(...)`;
  return `html can't print a value of type '${ctx.typeChecker.typeToString(type)}': ${hint}`;
}

function isTextType(checker: ts.TypeChecker, type: ts.Type): boolean {
  const TEXT =
    ts.TypeFlags.StringLike |
    ts.TypeFlags.NumberLike |
    ts.TypeFlags.BigIntLike |
    ts.TypeFlags.Any |
    ts.TypeFlags.Never;
  if (type.isUnion()) return type.types.every((t) => isTextType(checker, t));
  // A branded string is an intersection with `string`.
  if (type.isIntersection()) return type.types.some((t) => isTextType(checker, t));
  if (type.flags & TEXT) return true;
  const constraint = checker.getBaseConstraintOfType(type);
  return constraint !== undefined && constraint !== type && isTextType(checker, constraint);
}

// ============================================================================
// Printf-style Format Macro
// ============================================================================

export const fmtMacro: TaggedTemplateMacroDef = defineTaggedTemplateMacro({
  name: "fmt",
  module: "@typesugar/strings",
  mustExpand: true,
  description: "Printf-style formatting",

  expand(ctx: MacroContext, node: ts.TaggedTemplateExpression): ts.Expression {
    const factory = ctx.factory;
    const template = node.template;

    // No interpolations - just process %% escapes in the static string
    if (ts.isNoSubstitutionTemplateLiteral(template)) {
      const parts = parseFormatString(template.text);
      const text = parts
        .filter((p): p is { type: "literal"; value: string } => p.type === "literal")
        .map((p) => p.value)
        .join("");
      return factory.createStringLiteral(text);
    }

    if (!ts.isTemplateExpression(template)) {
      return node;
    }

    // Parse format specifiers from the literal portions of the template.
    // A format specifier at the END of a literal part applies to the NEXT
    // interpolated expression.  E.g.  fmt`Value: %d${x} done`
    //   literal "Value: " has trailing %d -> applied to ${x}

    let result: ts.Expression = factory.createStringLiteral("");

    /**
     * Process a literal string, returning any trailing format specifier
     * that should be applied to the next interpolation.
     */
    const emitLiteralParts = (
      parts: Array<{ type: "literal"; value: string } | { type: "format"; value: string }>
    ): string | null => {
      let trailingFormat: string | null = null;

      for (let j = 0; j < parts.length; j++) {
        const part = parts[j];
        if (part.type === "literal" && part.value) {
          result = concatStrings(factory, result, factory.createStringLiteral(part.value));
        } else if (part.type === "format") {
          // If this is the last part, it's a trailing specifier for the next interpolation
          if (j === parts.length - 1) {
            trailingFormat = part.value;
          } else {
            // Format specifier not followed by interpolation - treat as literal text
            result = concatStrings(factory, result, factory.createStringLiteral(part.value));
          }
        }
      }

      return trailingFormat;
    };

    // Process head
    const headParts = parseFormatString(template.head.text);
    let pendingFormat = emitLiteralParts(headParts);

    // Process spans
    for (let i = 0; i < template.templateSpans.length; i++) {
      const span = template.templateSpans[i];

      // Apply format specifier (from preceding literal) to this expression
      const formattedValue = applyFormatSpecifier(factory, span.expression, pendingFormat);
      result = concatStrings(factory, result, formattedValue);

      // Process literal part after the expression
      const literalParts = parseFormatString(span.literal.text);
      pendingFormat = emitLiteralParts(literalParts);
    }

    // If there's an unused trailing format specifier, emit it as literal text
    if (pendingFormat) {
      result = concatStrings(factory, result, factory.createStringLiteral(pendingFormat));
    }

    return result;
  },
});

/**
 * Generate a TS AST expression that formats `expr` according to a printf-style
 * format specifier.  When `specifier` is null the value is converted via String().
 */
export function applyFormatSpecifier(
  factory: ts.NodeFactory,
  expr: ts.Expression,
  specifier: string | null
): ts.Expression {
  if (!specifier) {
    // Default: String(expr)
    return factory.createCallExpression(factory.createIdentifier("String"), undefined, [expr]);
  }

  // %.Nf  - toFixed(N)
  const precisionMatch = specifier.match(/^%\.(\d+)f$/);
  if (precisionMatch) {
    const n = precisionMatch[1];
    // String(Number(expr).toFixed(N))
    return factory.createCallExpression(
      factory.createPropertyAccessExpression(
        factory.createCallExpression(factory.createIdentifier("Number"), undefined, [expr]),
        "toFixed"
      ),
      undefined,
      [factory.createNumericLiteral(n)]
    );
  }

  switch (specifier) {
    case "%d":
    case "%i":
      // String(Math.floor(Number(expr)))
      return factory.createCallExpression(factory.createIdentifier("String"), undefined, [
        factory.createCallExpression(
          factory.createPropertyAccessExpression(factory.createIdentifier("Math"), "floor"),
          undefined,
          [factory.createCallExpression(factory.createIdentifier("Number"), undefined, [expr])]
        ),
      ]);

    case "%f":
      // String(Number(expr))
      return factory.createCallExpression(factory.createIdentifier("String"), undefined, [
        factory.createCallExpression(factory.createIdentifier("Number"), undefined, [expr]),
      ]);

    case "%s":
      // String(expr)
      return factory.createCallExpression(factory.createIdentifier("String"), undefined, [expr]);

    case "%x":
      // Number(expr).toString(16)
      return factory.createCallExpression(
        factory.createPropertyAccessExpression(
          factory.createCallExpression(factory.createIdentifier("Number"), undefined, [expr]),
          "toString"
        ),
        undefined,
        [factory.createNumericLiteral("16")]
      );

    case "%o":
      // Number(expr).toString(8)
      return factory.createCallExpression(
        factory.createPropertyAccessExpression(
          factory.createCallExpression(factory.createIdentifier("Number"), undefined, [expr]),
          "toString"
        ),
        undefined,
        [factory.createNumericLiteral("8")]
      );

    case "%b":
      // Number(expr).toString(2)
      return factory.createCallExpression(
        factory.createPropertyAccessExpression(
          factory.createCallExpression(factory.createIdentifier("Number"), undefined, [expr]),
          "toString"
        ),
        undefined,
        [factory.createNumericLiteral("2")]
      );

    default:
      // Unknown specifier - just use String()
      return factory.createCallExpression(factory.createIdentifier("String"), undefined, [expr]);
  }
}

/**
 * Parse a format string into literal and format specifier parts.
 *
 * Recognized specifiers:
 *   %d / %i  - integer (Math.floor)
 *   %f       - float (Number)
 *   %.Nf     - float with N decimal places (toFixed(N))
 *   %s       - string (String)
 *   %x       - hex (toString(16))
 *   %o       - octal (toString(8))
 *   %b       - binary (toString(2))
 *   %%       - literal percent sign
 */
export function parseFormatString(
  str: string
): Array<{ type: "literal"; value: string } | { type: "format"; value: string }> {
  const parts: Array<{ type: "literal"; value: string } | { type: "format"; value: string }> = [];
  let current = "";
  let i = 0;

  while (i < str.length) {
    if (str[i] === "%" && i + 1 < str.length) {
      const next = str[i + 1];

      if (next === "%") {
        // Escaped percent - emit as literal %
        current += "%";
        i += 2;
        continue;
      }

      if (
        next === "d" ||
        next === "i" ||
        next === "f" ||
        next === "s" ||
        next === "x" ||
        next === "o" ||
        next === "b"
      ) {
        // Push any accumulated literal
        if (current) {
          parts.push({ type: "literal", value: current });
          current = "";
        }
        parts.push({ type: "format", value: "%" + next });
        i += 2;
        continue;
      }

      // Check for %.Nf (precision specifier)
      if (next === ".") {
        const precisionMatch = str.slice(i).match(/^%\.(\d+)f/);
        if (precisionMatch) {
          if (current) {
            parts.push({ type: "literal", value: current });
            current = "";
          }
          parts.push({ type: "format", value: `%.${precisionMatch[1]}f` });
          i += precisionMatch[0].length;
          continue;
        }
      }

      // Not a recognized specifier - treat as literal
      current += str[i];
      i++;
    } else {
      current += str[i];
      i++;
    }
  }

  if (current) {
    parts.push({ type: "literal", value: current });
  }

  return parts;
}

function concatStrings(
  factory: ts.NodeFactory,
  left: ts.Expression,
  right: ts.Expression
): ts.Expression {
  // Optimize: if left is empty string literal, just return right
  if (ts.isStringLiteral(left) && left.text === "") {
    return right;
  }

  return factory.createBinaryExpression(left, factory.createToken(ts.SyntaxKind.PlusToken), right);
}

// ============================================================================
// Raw String (no escape processing)
// ============================================================================

export const rawMacro: TaggedTemplateMacroDef = defineTaggedTemplateMacro({
  name: "raw",
  module: "@typesugar/strings",
  mustExpand: true,
  description: "Raw string without escape processing",

  expand(ctx: MacroContext, node: ts.TaggedTemplateExpression): ts.Expression {
    const factory = ctx.factory;
    const template = node.template;

    if (ts.isNoSubstitutionTemplateLiteral(template)) {
      // Get the raw text (with escape sequences preserved)
      return factory.createStringLiteral(template.rawText ?? template.text);
    }

    // For templates with substitutions, concatenate raw parts
    if (ts.isTemplateExpression(template)) {
      let result: ts.Expression = factory.createStringLiteral(
        template.head.rawText ?? template.head.text
      );

      for (const span of template.templateSpans) {
        result = concatStrings(factory, result, span.expression);
        result = concatStrings(
          factory,
          result,
          factory.createStringLiteral(span.literal.rawText ?? span.literal.text)
        );
      }

      return result;
    }

    return node;
  },
});

// ============================================================================
// Registration
// ============================================================================

export function register(): void {
  globalRegistry.register(regexMacro);
  globalRegistry.register(htmlMacro);
  globalRegistry.register(fmtMacro);
  globalRegistry.register(rawMacro);
}

// Auto-register on import (the transformer loads this entry for its side effects).
register();
