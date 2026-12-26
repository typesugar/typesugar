/** Code printed for a parser has to parse to the tree it was printed from. */

import { describe, expect, it } from "vitest";
import * as ts from "typescript";
import { createCodePrinter } from "./code-printer.js";

const { factory: f, SyntaxKind: K } = ts;
const printer = createCodePrinter({});
const nowhere = ts.createSourceFile("a.ts", "", ts.ScriptTarget.Latest);
const print = (e: ts.Expression): string =>
  printer.printNode(ts.EmitHint.Unspecified, f.createExpressionStatement(e), nowhere);

/** `a & (b & c)` is printed as `a & b & c`, which gives the same. */
const EITHER_WAY = new Set([K.CommaToken, K.AsteriskToken, K.AmpersandToken, K.BarToken]);

function operandsOf(e: ts.Node, operator: ts.SyntaxKind): ts.Node[] {
  if (ts.isParenthesizedExpression(e) || ts.isPartiallyEmittedExpression(e)) {
    return operandsOf(e.expression, operator);
  }
  if (!ts.isBinaryExpression(e) || e.operatorToken.kind !== operator) return [e];
  return [...operandsOf(e.left, operator), ...operandsOf(e.right, operator)];
}

/** The structure of an expression, without parentheses. */
function shapeOf(e: ts.Node): string {
  if (ts.isParenthesizedExpression(e) || ts.isPartiallyEmittedExpression(e)) {
    return shapeOf(e.expression);
  }
  if (ts.isBinaryExpression(e) && EITHER_WAY.has(e.operatorToken.kind)) {
    const operator = e.operatorToken.kind;
    return `${K[operator]}(${operandsOf(e, operator).map(shapeOf).join(" ")})`;
  }
  if (ts.isIdentifier(e)) return e.text;
  const parts: string[] = [];
  ts.forEachChild(e, (c) => void (ts.isTypeNode(c) || parts.push(shapeOf(c))));
  const operator = ts.isPrefixUnaryExpression(e) ? `${e.operator}` : "";
  return `${K[e.kind]}${operator}(${parts.join(" ")})`;
}

function reparsed(text: string): ts.Node {
  const file = ts.createSourceFile("b.ts", text, ts.ScriptTarget.Latest, true);
  const { parseDiagnostics } = file as unknown as { parseDiagnostics: ts.Diagnostic[] };
  expect(
    parseDiagnostics.map((d) => d.messageText),
    text
  ).toEqual([]);
  expect(file.statements, text).toHaveLength(1);
  return (file.statements[0] as ts.ExpressionStatement).expression;
}

const id = (name: string) => f.createIdentifier(name);
const T = () => f.createTypeReferenceNode("T");
const a = id("a");
const b = id("b");

describe("the printer for code that is parsed again", () => {
  it.each<[string, ts.Expression]>([
    [
      "(a ?? b) as T;",
      f.createAsExpression(f.createBinaryExpression(a, K.QuestionQuestionToken, b), T()),
    ],
    ["(a === b) satisfies T;", f.createSatisfiesExpression(f.createStrictEquality(a, b), T())],
    [
      "(a ? b : a) as T;",
      f.createAsExpression(f.createConditionalExpression(a, undefined, b, undefined, a), T()),
    ],
    [
      "(() => a) as T;",
      f.createAsExpression(
        f.createArrowFunction(undefined, undefined, [], undefined, undefined, a),
        T()
      ),
    ],
    ["(a, b) as T;", f.createAsExpression(f.createComma(a, b), T())],
    ["(a as T) < b;", f.createLessThan(f.createAsExpression(a, T()), b)],
    [
      "(a === b as T) & b;",
      f.createBitwiseAnd(f.createStrictEquality(a, f.createAsExpression(b, T())), b),
    ],
    // Nothing where nothing is needed.
    ["a + b as T;", f.createAsExpression(f.createAdd(a, b), T())],
    ["a as T as T;", f.createAsExpression(f.createAsExpression(a, T()), T())],
    ["a as T > b;", f.createGreaterThan(f.createAsExpression(a, T()), b)],
  ])("%s", (text, e) => {
    expect(print(e)).toBe(text);
    expect(shapeOf(reparsed(text))).toBe(shapeOf(e));
  });

  it("leaves what was parsed as it is", () => {
    const text = "((a + b)) as T;";
    const file = ts.createSourceFile("a.ts", text, ts.ScriptTarget.Latest, true);
    expect(printer.printFile(file).trim()).toBe(text);
  });

  it("gives the same tree again, for any expression", () => {
    let seed = 7;
    const below = (n: number): number => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    // Without `<<` and `>`: `a < b > (c)` is a call with type arguments, in anyone's code.
    const BINARY = [
      ...[K.CommaToken, K.EqualsToken, K.QuestionQuestionToken, K.BarBarToken, K.AmpersandToken],
      ...[K.BarToken, K.EqualsEqualsEqualsToken, K.LessThanToken],
      ...[K.PlusToken, K.AsteriskToken, K.InKeyword],
      ...[K.InstanceOfKeyword, K.AsteriskAsteriskToken],
    ] as const;
    const made = (depth: number): ts.Expression => {
      const e = () => made(depth - 1);
      if (depth === 0) return id("abcd"[below(4)]);
      switch (below(12)) {
        case 0:
        case 1:
        case 2:
          return f.createAsExpression(e(), T());
        case 3:
          return f.createSatisfiesExpression(e(), T());
        case 4:
          return f.createConditionalExpression(e(), undefined, e(), undefined, e());
        case 5:
          return f.createLogicalNot(e());
        case 6:
          return f.createPropertyAccessExpression(e(), "p");
        case 7:
          return f.createCallExpression(e(), undefined, [e()]);
        case 8:
          return f.createPartiallyEmittedExpression(e());
        case 9:
          return f.createArrowFunction(undefined, undefined, [], undefined, undefined, e());
        default: {
          const operator = BINARY[below(BINARY.length)];
          // What is assigned to is a name, and what `**` takes on its left isn't unary.
          const isName = operator === K.EqualsToken || operator === K.AsteriskAsteriskToken;
          return f.createBinaryExpression(isName ? a : e(), operator, e());
        }
      }
    };
    for (let i = 0; i < 3000; i++) {
      const e = made(1 + below(5));
      const text = print(e);
      expect(shapeOf(reparsed(text)), text).toBe(shapeOf(e));
    }
  });
});
