/** The tag that passes a decorator's arguments (TS9232's fix, PEP-070 D2). */
import { describe, expect, it } from "vitest";
import * as ts from "typescript";
import { literalArgumentsTag } from "../src/retired-decorator.js";

/** The tag for the call `written`. */
function tag(written: string): string | undefined {
  const sf = ts.createSourceFile("a.ts", written, ts.ScriptTarget.Latest, true);
  const call = (sf.statements[0] as ts.ExpressionStatement).expression as ts.CallExpression;
  return literalArgumentsTag(sf, call.expression.getText(sf), call.arguments);
}

describe("literalArgumentsTag", () => {
  it.each([
    [`since()`, `@since()`],
    [`since(2)`, `@since(2)`],
    [`renamed(2, "caption")`, `@renamed(2, "caption")`],
    [`defaultValue({ a: [1, -2, true] })`, `@defaultValue({ a: [1, -2, true] })`],
    [`defaultValue({\n  a: 1,\n  b: 2,\n})`, `@defaultValue({ a: 1, b: 2, })`],
  ])("%s", (written, expected) => {
    expect(tag(written)).toBe(expected);
  });

  it.each([
    [`the end of a comment`, `note("a */ b")`],
    [`the end of a comment and of a block`, `note("*/}")`],
    [`the end of a comment and another tag`, `note("*/ /** @b(1) */")`],
    [`null`, `note(null)`],
    [`a call`, `note(now())`],
    [`a property`, `note(Colors.red)`],
    [`a template`, "note(`a${b}`)"],
    [`a spread`, `note(...all)`],
    [`a literal and a call`, `note("a", now())`],
  ])("none for %s", (_, written) => {
    expect(tag(written)).toBeUndefined();
  });
});
