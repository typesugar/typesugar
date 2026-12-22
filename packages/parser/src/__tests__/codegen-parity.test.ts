/**
 * The `grammar` macro emits its parser as AST (codegen-ast.ts); the public
 * `generateParserCode` emits the same parser as text (codegen.ts). Run both,
 * plus the runtime `buildParser`, over a battery of grammars and inputs and
 * check they agree, so the two emitters can't drift apart silently.
 */
import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import { parseGrammarDef, buildParser } from "../grammar.js";
import { generateParserCode } from "../codegen.js";
import { generateParserAst } from "../codegen-ast.js";
import { ParseError } from "../combinators.js";
import type { Grammar, GrammarRule } from "../types.js";

/** Grammar text, or rules built by hand. */
type Source = string | Map<string, GrammarRule>;
const rulesOf = (src: Source) => (typeof src === "string" ? parseGrammarDef(src) : src);

function fromAst(src: Source, withParseError = false): Grammar<unknown> {
  const expr = generateParserAst(
    ts.factory,
    rulesOf(src),
    undefined,
    withParseError ? () => ts.factory.createIdentifier("ParseError") : undefined
  );
  const text = ts
    .createPrinter()
    .printNode(
      ts.EmitHint.Expression,
      expr,
      ts.createSourceFile("o.ts", "", ts.ScriptTarget.Latest)
    );
  // TypeScript (the macro's output is type-checked where it is expanded):
  // transpiled before it is run.
  const js = ts.transpileModule(`module.exports = ${text};`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} as Grammar<unknown> };
  new Function("module", "exports", "ParseError", js)(mod, mod.exports, ParseError);
  return mod.exports;
}

function fromText(src: Source): Grammar<unknown> {
  return new Function(`return ${generateParserCode(rulesOf(src))}`)();
}

function outcome(g: Grammar<unknown>, input: string) {
  const r = g.parse(input);
  let all: unknown;
  try {
    all = { value: g.parseAll(input) };
  } catch (e) {
    // First line only: ParseError (runtime, and the macro's AST) appends a
    // context snippet on a second line that the plain-Error emitters omit.
    all = { error: (e as Error).message.split("\n")[0] };
  }
  return { parse: r.ok ? { ok: true, value: r.value, pos: r.pos } : r, all };
}

const CASES: Array<[string, string[]]> = [
  [`a = "hello"`, ["hello", "help", "", "hello!"]],
  [`a = ""`, ["", "x"]],
  [`d = '0'..'9'`, ["5", "a", ""]],
  [`a = . .`, ["xy", "x"]],
  [`s = "a" "b" "c"`, ["abc", "abX", "ab"]],
  [`s = "a" | "b" | "cd"`, ["a", "b", "cd", "cx", "z"]],
  [`s = "x"* "y"`, ["y", "xxxy", "xxz"]],
  [`s = "x"+`, ["", "x", "xxx"]],
  [`s = "x"? "y"`, ["y", "xy", "xx"]],
  [`s = !"a" .`, ["b", "a"]],
  [`s = &"a" .`, ["a", "b"]],
  [
    `ident = letter (letter | digit)*\nletter = 'a'..'z' | 'A'..'Z' | '_'\ndigit = '0'..'9'`,
    ["abc1", "1abc", "a_b"],
  ],
  [`list = item* ";"\nitem = "a" "b"`, ["abab;", "aaX;", ";"]],
  [`str = '"' (!'"' .)* '"'`, ['"hi"', '"unterminated', '""']],
  [`e = t (("+" | "-") t)*\nt = '0'..'9'+`, ["1+23-4", "1+", "+1"]],
  [`a = "q\\n\\u0041"`, ["q\nA", "qA"]],
];

describe("AST codegen, text codegen and runtime agree", () => {
  for (const [src, inputs] of CASES) {
    it(JSON.stringify(src), () => {
      const ast = fromAst(src);
      const text = fromText(src);
      const rt = buildParser(parseGrammarDef(src));
      expect(ast.startRule).toBe(rt.startRule);
      expect([...ast.rules]).toEqual([...rt.rules]);
      for (const input of inputs) {
        const a = outcome(ast, input);
        expect(a).toEqual(outcome(text, input));
        // Runtime results omit `expected` on success and wrap single-element
        // sequences differently, so compare only the parseAll error messages.
        const r = outcome(rt, input);
        if ("error" in (r.all as object) || "error" in (a.all as object)) {
          expect(a.all).toEqual(r.all);
        }
        // With a ParseError reference (what the macro passes), the AST parser
        // throws exactly what the runtime does: same class, fields, message.
        const thrown = (g: Grammar<unknown>): unknown => {
          try {
            g.parseAll(input);
            return undefined;
          } catch (e) {
            return e;
          }
        };
        const eAst = thrown(fromAst(src, true)) as ParseError | undefined;
        const eRt = thrown(rt) as ParseError | undefined;
        if (eRt || eAst) {
          expect(eAst).toBeInstanceOf(ParseError);
          expect(eRt).toBeInstanceOf(ParseError);
          expect([eAst!.message, eAst!.pos, eAst!.expected, eAst!.line, eAst!.col]).toEqual([
            eRt!.message,
            eRt!.pos,
            eRt!.expected,
            eRt!.line,
            eRt!.col,
          ]);
        }
      }
    });
  }
});

describe("repetitions built by hand, with bounds the grammar text can't write", () => {
  const a: GrammarRule = { type: "literal", value: "a" };
  // The number of items each reads from "aa", or null where it fails.
  const cases: Array<[rule: GrammarRule, min: number, max: number | null, items: number | null]> = [
    [a, 2, null, 2],
    [a, 3, null, null],
    [a, 0, 1, 1],
    [a, 1, 1, 1],
    [a, 0, 0, 0],
    [{ type: "optional", rule: a }, 4, null, 4],
    [{ type: "optional", rule: a }, 1, 3, 2],
    [{ type: "literal", value: "" }, 0, null, 0],
    [{ type: "literal", value: "" }, 3, 3, 3],
  ];
  for (const [rule, min, max, items] of cases) {
    it(`${JSON.stringify(rule)}{${min},${max}}`, () => {
      const rules: Source = new Map([["s", { type: "repetition", rule, min, max }]]);
      for (const engine of [buildParser(rules), fromAst(rules), fromText(rules)]) {
        const r = engine.parse("aa");
        expect(r.ok ? (r.value as unknown[]).length : null).toBe(items);
      }
    });
  }
});
