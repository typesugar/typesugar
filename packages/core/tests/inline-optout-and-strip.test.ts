/**
 * Line opt-out comments (deep review core #17, core side) and non-mutating
 * position stripping (cross-agent: stripPositions/stripCommentsDeep used to
 * mutate the caller's real AST).
 */
import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import { hasInlineOptOut } from "../src/resolution-scope.js";
import {
  stripPositions,
  stripCommentsDeep,
  cloneWithoutPositions,
  cloneWithoutComments,
  cloneNodeDeep,
} from "../src/ast-utils.js";

function callOnLine(src: string, line: number): { sf: ts.SourceFile; call: ts.CallExpression } {
  const sf = ts.createSourceFile("a.ts", src, ts.ScriptTarget.Latest, true);
  let found: ts.CallExpression | undefined;
  const visit = (n: ts.Node) => {
    if (
      !found &&
      ts.isCallExpression(n) &&
      sf.getLineAndCharacterOfPosition(n.getStart(sf)).line === line
    ) {
      found = n;
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { sf, call: found! };
}

describe("core #17: hasInlineOptOut", () => {
  it("the bare marker opts out of every feature", () => {
    const { sf, call } = callOnLine(`const b = pipe(2, f); // @ts-no-typesugar\n`, 0);
    expect(hasInlineOptOut(sf, call)).toBe(true);
    expect(hasInlineOptOut(sf, call, "macros")).toBe(true);
    expect(hasInlineOptOut(sf, call, "extensions")).toBe(true);
  });

  it("a feature-specific marker only opts out of that feature", () => {
    const { sf, call } = callOnLine(`const b = pipe(2, f); // @ts-no-typesugar extensions\n`, 0);
    expect(hasInlineOptOut(sf, call, "extensions")).toBe(true);
    expect(hasInlineOptOut(sf, call, "macros")).toBe(false);
    expect(hasInlineOptOut(sf, call)).toBe(true);
  });

  it("-all still opts out of every feature", () => {
    const { sf, call } = callOnLine(`pipe(2, f); /* @ts-no-typesugar-all */\n`, 0);
    expect(hasInlineOptOut(sf, call, "macros")).toBe(true);
  });

  it("a marker after a template literal with a substitution counts (turf r2)", () => {
    // The comment scanner read the closing `}` of `${y}` as a brace and the
    // template's last backtick as the start of a NEW template, which then
    // swallowed the comment: `grammar\`a ${y}\` // @ts-no-typesugar` still
    // expanded (and reported) the macro.
    const { sf, call } = callOnLine("f(() => g(`a ${y} b ${z}`)); // @ts-no-typesugar\n", 0);
    expect(hasInlineOptOut(sf, call, "macros")).toBe(true);
    const nested = callOnLine("f(`a ${`b ${c} d`} e`, { k: 1 }); // @ts-no-typesugar\n", 0);
    expect(hasInlineOptOut(nested.sf, nested.call, "macros")).toBe(true);
    // ...and a marker inside the template's text still does not.
    const inText = callOnLine("f(`${y} // @ts-no-typesugar`);\n", 0);
    expect(hasInlineOptOut(inText.sf, inText.call, "macros")).toBe(false);
  });

  it("a marker inside a string literal does not count", () => {
    const { sf, call } = callOnLine(`const s = log("// @ts-no-typesugar");\n`, 0);
    expect(hasInlineOptOut(sf, call)).toBe(false);
    expect(hasInlineOptOut(sf, call, "macros")).toBe(false);
  });

  it("a marker on another line does not count", () => {
    const { sf, call } = callOnLine(`// @ts-no-typesugar\nconst b = pipe(2, f);\n`, 1);
    expect(hasInlineOptOut(sf, call, "macros")).toBe(false);
  });
});

describe("cloneWithoutPositions / cloneWithoutComments do not mutate the caller's AST", () => {
  const parse = () => {
    const sf = ts.createSourceFile("a.ts", "foo(a + b, c);", ts.ScriptTarget.Latest, true);
    const call = (sf.statements[0] as ts.ExpressionStatement).expression as ts.CallExpression;
    return { sf, call };
  };

  it("the in-place variants DO mutate (documented; only for nodes you own)", () => {
    const { call } = parse();
    const arg = call.arguments[0];
    stripPositions(arg);
    expect(arg.pos).toBe(-1);
    const { call: call2 } = parse();
    stripCommentsDeep(call2.arguments[0]);
    expect(call2.arguments[0].pos).toBe(-1);
  });

  it.each([
    ["cloneWithoutPositions", cloneWithoutPositions],
    ["cloneWithoutComments", cloneWithoutComments],
  ])("%s leaves the original node's positions intact", (_name, strip) => {
    const { sf, call } = parse();
    const arg = call.arguments[0] as ts.BinaryExpression;
    const before = [arg.pos, arg.end, arg.left.pos];
    const out = strip(arg) as ts.BinaryExpression;
    expect(out).not.toBe(arg);
    expect(out.pos).toBe(-1);
    expect(out.left.pos).toBe(-1);
    expect([arg.pos, arg.end, arg.left.pos]).toEqual(before);
    expect(arg.getText(sf)).toBe("a + b");
    // The copy still leads back to the parse tree (needed by emit substitutions).
    expect(ts.getParseTreeNode(out.left)).toBe(arg.left);
  });
});

// audit/FABLE-AUDIT-2026-11.md F20 (residual): the copies shared the original's
// TOKEN children (`+`, `=>`) and any NodeArray nothing in it changed (an empty
// argument list), so stripping the copy reset those on the user's real file —
// `(n + 1).show()` left main.ts's `+` at pos -1, and a watch rebuild that
// reuses the SourceFile then crashes the checker with "start < 0".
describe("the copies share no token or NodeArray with the original", () => {
  /** Every node, token and NodeArray under `root` with a negative range. */
  const negatives = (root: ts.Node): string[] => {
    const out: string[] = [];
    const visit = (n: ts.Node): void => {
      if (n.pos < 0 || n.end < 0) out.push(ts.SyntaxKind[n.kind]);
      ts.forEachChild(n, visit, (arr) => {
        if (arr.pos < 0 || arr.end < 0) out.push("NodeArray");
        arr.forEach(visit);
      });
    };
    visit(root);
    return out;
  };

  it.each([
    ["cloneWithoutPositions", cloneWithoutPositions],
    ["cloneWithoutComments", cloneWithoutComments],
    ["cloneNodeDeep + stripPositions", (n: ts.Node) => stripPositions(cloneNodeDeep(n))],
    ["cloneNodeDeep + stripCommentsDeep", (n: ts.Node) => stripCommentsDeep(cloneNodeDeep(n))],
  ])("%s", (_name, strip) => {
    const sf = ts.createSourceFile(
      "a.ts",
      "(n + 1, v.slice(), (x) => x ?? 0, a?.b!, f<T>(), ({ b = 1 } = v));",
      ts.ScriptTarget.Latest,
      true
    );
    const expr = (sf.statements[0] as ts.ExpressionStatement).expression;
    strip(expr);
    expect(negatives(sf)).toEqual([]);
  });
});
