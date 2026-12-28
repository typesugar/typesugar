/**
 * `mayHaveTag` reads a file's text to say whether it is worth a look at its tags. It may say yes too
 * often, never no for a file with a real tag.
 */

import * as ts from "typescript";
import { describe, expect, it } from "vitest";
import { isJSDocTagAtLineStart, mayHaveTag } from "../src/index.js";

const parse = (text: string) => ts.createSourceFile("/a.ts", text, ts.ScriptTarget.ES2022, true);

/** Is there a tag that counts on a statement of `file`? */
const hasTag = (file: ts.SourceFile) =>
  file.statements.some((s) =>
    ts.getJSDocTags(s).some((t) => t.tagName.text === "opaque" && isJSDocTagAtLineStart(t))
  );

describe("mayHaveTag", () => {
  it.each([
    ["on the first line", "/** @opaque number */ interface A {}"],
    ["on its own line", "/**\n * Text.\n * @opaque number\n */\ninterface A {}"],
    ["on a line without a star", "/**\n   @opaque number\n */\ninterface A {}"],
    ["with Windows line ends", "/**\r\n * @opaque number\r\n */\r\ninterface A {}"],
    ["after another comment", "/** B */ /** @opaque number */ interface A {}"],
    ["on the line a comment ends", "/**\n * B\n */ /** @opaque number */ interface A {}"],
    ["with tabs", "\t/**\t@opaque number */ interface A {}"],
    ["on a line a carriage return starts", "/* a\n * b */\r/** @opaque number */ interface A {}"],
  ])("finds one %s", (_, text) => {
    const file = parse(text);
    expect(hasTag(file)).toBe(true);
    expect(mayHaveTag(file, "@opaque")).toBe(true);
  });

  it.each([
    ["in prose", "/** How an `@opaque` type erases. */ interface A {}"],
    ["in the middle of a line", "/**\n * An @opaque type.\n */\ninterface A {}"],
    ["in an example in a comment", "/**\n *   /** @opaque A | null *\\/\n */\ninterface A {}"],
    ["in an example in a line comment", "// /** @opaque number */\ninterface A {}"],
  ])("finds none %s", (_, text) => {
    const file = parse(text);
    expect(hasTag(file)).toBe(false);
    expect(mayHaveTag(file, "@opaque")).toBe(false);
  });
});

it("mayHaveTag may say yes to a tag that TypeScript gives to nothing", () => {
  const file = parse("interface B {} /** @opaque number */ interface A {}");
  expect(hasTag(file)).toBe(false);
  expect(mayHaveTag(file, "@opaque")).toBe(true);
});
