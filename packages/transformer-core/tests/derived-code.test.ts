/**
 * What the derives of a file made, put into its text (src/derived-code.ts), and the places of the
 * one in the other. The expansion is written by hand here; `derived-by-hand.test.ts` of the
 * transformer runs the check end to end.
 */

import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import { cloneWithoutPositions } from "@typesugar/core";
import { derivedCodeIn, TextWithDerivedCode } from "../src/derived-code.js";
import { markDerived } from "../src/origin-tags.js";

const parse = (text: string) =>
  ts.createSourceFile("a.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

/** Statements that a macro made: not those of a file that was read. */
const made = (text: string) =>
  parse(text).statements.map((s) => ts.setOriginalNode(cloneWithoutPositions(s), undefined));

/** The text of `source` with `derived` for its first type, in a file that also got `added`. */
function withDerived(source: string, derived: string, added: string): string {
  const file = parse(source);
  const [type, ...rest] = file.statements;
  const companions = made(derived);
  markDerived(companions, type as ts.InterfaceDeclaration);
  const statements = [...made(added), type, ...companions, ...rest];
  const expansion = ts.factory.updateSourceFile(file, statements);
  const code = derivedCodeIn(expansion, file, ts.createPrinter());
  return code ? new TextWithDerivedCode(source, code).text : source;
}

describe("a file's text with its derived code", () => {
  it("has it below the type, and what it needs from the file's top at the end", () => {
    const text = withDerived(
      "interface P { x: number }\nconst after = 1;",
      "namespace P { export const Eq = helper; }",
      `import { make } from "m";
import { other } from "n";
const helper = make(1);
const unused = other;`
    );
    expect(text).toBe(`interface P { x: number }
namespace P {
    export const Eq = helper;
}

const after = 1;
const helper = make(1);

import { make } from "m";
`);
  });

  it("has nothing that would declare a name of the file again", () => {
    const text = withDerived(
      `interface P { x: number }\nimport type { Codec } from "m";`,
      "const PMeta: Codec<P> = Codec.of();",
      `import { Codec } from "m";`
    );
    expect(text).toBe(`interface P { x: number }
const PMeta: Codec<P> = Codec.of();

import type { Codec } from "m";`);
  });

  it("knows where a place in either is in the other", () => {
    const source = "interface A {}\ninterface B {}\nlet c;";
    const [atA, atB] = [source.indexOf("\ninterface B"), source.indexOf("\nlet")];
    const parts = [
      { at: atA, text: "let a;" },
      { at: atB, text: "let b;" },
    ];
    const both = new TextWithDerivedCode(source, { parts, without: [] });
    for (const word of ["interface A", "interface B", "let c"]) {
      const [here, there] = [source.indexOf(word), both.text.indexOf(word)];
      expect([both.fromSource(here), both.toSource(there)]).toEqual([there, here]);
    }
    expect(both.toSource(both.text.indexOf("let b"))).toMatchObject(parts[1]);
    // From `interface A` up to `let b`, which stands behind `interface B {}`.
    const length = both.text.indexOf("let b") + 1;
    expect(both.spanInSource(0, { start: 0, length })).toEqual({ start: 0, length: atB });
  });
});
