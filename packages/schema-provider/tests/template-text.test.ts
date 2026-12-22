import * as ts from "typescript";
import { describe, expect, it } from "vitest";
import { TemplateText } from "../src/index.js";

/** The template pieces of the first template in `source`. */
function pieces(source: string): TemplateText[] {
  const file = ts.createSourceFile("a.ts", source, ts.ScriptTarget.Latest, true);
  const found: TemplateText[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isTemplateLiteralToken(node)) found.push(new TemplateText(node, file));
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe("TemplateText", () => {
  it.each([
    ["plain text", "tag`abc X`"],
    ["CRLF line endings", "tag`a\r\nb\r\nX`"],
    ["a simple escape", "tag`a \\n X`"],
    ["an escaped backtick", "tag`\\`q\\` X`"],
    ["hex and unicode escapes", "tag`\\x41\\u0042\\u{43} X`"],
    ["an astral code point escape", "tag`\\u{1F600} X`"],
    ["an astral character", "tag`😀 X`"],
    ["a line continuation", "tag`a \\\n X`"],
    ["a CRLF line continuation", "tag`a \\\r\n X`"],
  ])("maps back to the source through %s", (_, source) => {
    const [piece] = pieces(source);
    expect(piece.sourcePosition(piece.text.indexOf("X"))).toBe(source.indexOf("X"));
    expect(piece.sourcePosition(piece.text.length)).toBe(source.length - 1);
  });

  it("maps each piece of a template with interpolations", () => {
    const source = "tag`a1 ${x} b2 ${y} c3`";
    const found = pieces(source);
    expect(found.map((piece) => piece.text)).toEqual(["a1 ", " b2 ", " c3"]);
    for (const [i, name] of ["a1", "b2", "c3"].entries()) {
      expect(found[i].sourcePosition(found[i].text.indexOf(name))).toBe(source.indexOf(name));
    }
  });
});
