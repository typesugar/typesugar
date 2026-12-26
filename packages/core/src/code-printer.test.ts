/** Code printed for a parser has to parse to the tree it was printed from. */

import { describe, expect, it } from "vitest";
import * as ts from "typescript";
import { createCodePrinter, typeScriptParentheses } from "./code-printer.js";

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

const isAssertion = (e: ts.Node): e is ts.AsExpression | ts.SatisfiesExpression =>
  ts.isAsExpression(e) || ts.isSatisfiesExpression(e);

/** `e` as JavaScript has it. */
function withoutAssertions(e: ts.Expression): ts.Expression {
  const visit = (n: ts.Node): ts.Node =>
    isAssertion(n) ? visit(n.expression) : ts.visitEachChild(n, visit, undefined);
  return visit(e) as ts.Expression;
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
    ["(a < b) > a + b;", f.createGreaterThan(f.createLessThan(a, b), f.createAdd(a, b))],
    [
      "a((a < b), b > (a, b));",
      f.createCallExpression(a, undefined, [
        f.createLessThan(a, b),
        f.createGreaterThan(b, f.createComma(a, b)),
      ]),
    ],
    [
      "[...(a < b), b];",
      f.createArrayLiteralExpression([f.createSpreadElement(f.createLessThan(a, b)), b]),
    ],
    ["(-a) ** b;", f.createExponent(f.createPrefixMinus(a), b)],
    // Nothing where nothing is needed.
    ["a(b, a < b);", f.createCallExpression(a, undefined, [b, f.createLessThan(a, b)])],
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

  it("writes an `in` at the start of a `for` in parentheses", () => {
    const text = "for (let i = a ? 1 : 2; b; ) { }";
    const file = ts.createSourceFile("a.ts", text, ts.ScriptTarget.Latest, true);
    const loop = file.statements[0] as ts.ForStatement;
    const withIn = (n: ts.Node): ts.Node =>
      ts.isIdentifier(n) && (n.text === "a" || n.text === "b")
        ? f.createBinaryExpression(a, K.InKeyword, b)
        : ts.visitEachChild(n, withIn, undefined);
    const made = printer.printNode(ts.EmitHint.Unspecified, withIn(loop), file);
    expect(made.replace(/\s+/g, " ")).toBe("for (let i = (a in b) ? 1 : 2; a in b;) { }");
  });

  it("gives the same tree again, for any expression", () => {
    let seed = 7;
    const below = (n: number): number => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    // Without `<<`, and only names after `<`: TypeScript tries what follows either as type
    // arguments, and doesn't parse `a < ([b] > (c ? d : a))` in anyone's code.
    const BINARY = [
      ...[K.CommaToken, K.EqualsToken, K.QuestionQuestionToken, K.BarBarToken, K.AmpersandToken],
      ...[K.BarToken, K.EqualsEqualsEqualsToken, K.LessThanToken, K.GreaterThanToken],
      ...[K.GreaterThanGreaterThanToken, K.PlusToken, K.AsteriskToken],
      ...[K.InKeyword, K.InstanceOfKeyword, K.AsteriskAsteriskToken],
    ] as const;
    const UNARY = [K.ExclamationToken, K.MinusToken, K.PlusToken, K.TildeToken] as const;
    const made = (depth: number): ts.Expression => {
      const e = () => made(depth - 1);
      if (depth === 0) return id("abcd"[below(4)]);
      switch (below(15)) {
        case 0:
        case 1:
        case 2:
          return f.createAsExpression(e(), T());
        case 3:
          return f.createSatisfiesExpression(e(), T());
        case 4:
          return f.createConditionalExpression(e(), undefined, e(), undefined, e());
        case 5:
          return f.createPrefixUnaryExpression(UNARY[below(UNARY.length)], e());
        case 6:
          return f.createPropertyAccessExpression(e(), "p");
        case 7:
          return f.createCallExpression(e(), undefined, [e()]);
        case 8:
          return f.createPartiallyEmittedExpression(e());
        case 10:
          return f.createArrayLiteralExpression([e(), e(), e()]);
        case 11:
          return f.createNewExpression(id("N"), undefined, [e(), f.createSpreadElement(e()), e()]);
        case 12:
          return f.createCallExpression(id("g"), undefined, [e(), e()]);
        case 9:
          return f.createArrowFunction(undefined, undefined, [], undefined, undefined, e());
        default: {
          const operator = BINARY[below(BINARY.length)];
          return f.createBinaryExpression(
            operator === K.EqualsToken ? a : e(),
            operator,
            operator === K.LessThanToken ? made(0) : e()
          );
        }
      }
    };
    const trees = Array.from({ length: 3000 }, () => made(1 + below(5)));
    const texts = trees.map(print);
    trees.forEach((e, i) => expect(shapeOf(reparsed(texts[i])), texts[i]).toBe(shapeOf(e)));
    // And in the JavaScript that TypeScript makes of it.
    const js = ts.transpileModule(texts.join("\n"), {
      compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
      transformers: { after: [typeScriptParentheses()] },
    });
    const { statements } = ts.createSourceFile("b.ts", js.outputText, ts.ScriptTarget.Latest, true);
    const emitted = statements.filter(ts.isExpressionStatement).map((s) => s.expression);
    if (ts.isStringLiteral(emitted[0])) emitted.shift(); // "use strict"
    trees.forEach((e, i) =>
      expect(shapeOf(emitted[i]), `${texts[i]} became ${emitted[i]?.getText()}`).toBe(
        shapeOf(withoutAssertions(e))
      )
    );
  });

  it("keeps JavaScript the same when it is read as TypeScript", () => {
    const emit = (text: string) =>
      ts
        .transpileModule(text, {
          compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
          transformers: { after: [typeScriptParentheses()] },
        })
        .outputText.replace(/^"use strict";/, "")
        .trim();
    expect(emit("f((a < b) as boolean, c > (d));")).toBe("f((a < b), c > (d));");
    expect(emit("x = [(a < b)!, c > (d)];")).toBe("x = [(a < b), c > (d)];");
    expect(emit("const g = (x: number) => f((x as any) < b, c);")).toBe(
      "const g = (x) => f((x < b), c);"
    );
    expect(emit("f(a, b as T, c > (d));")).toBe("f(a, b, c > (d));");
  });
});
