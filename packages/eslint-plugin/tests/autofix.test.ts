/**
 * `eslint --fix` through the lightweight processor. ESLint computes a fix on
 * the text the processor hands it and applies it to the file as written, so a
 * fix that can't be mapped exactly has to be dropped.
 */

import { describe, it, expect } from "vitest";
import type { Linter } from "eslint";
import { createProcessor } from "../src/processor.js";
import { fix, lint } from "./lint.js";

const RULES: Linter.RulesRecord = {
  "no-var": "error",
  "prefer-const": "error",
  semi: "error",
  "dot-notation": "error",
  "no-extra-boolean-cast": "error",
};

const SOURCE = `@derive(Eq)
export interface A { a: 1 }
var x = 1
let y = 2
console.log(x, y)
export function f(n: number) {
  requires: {
    if (n) {
      var inner = n
      inner.toFixed()
    }
    n
  }
  let r = n
  if (!!r) return 1
  return r
}
export const o = {
  ensures: {
    a: 1
  },
}
console.log(o["ensures"])
`;

describe("--fix through the recommended preset", () => {
  it("makes the edits ESLint makes without the processor", () => {
    // ESLint alone can't parse the decorator, so its side of the comparison
    // has a comment in its place.
    const decorator = "@derive(Eq)";
    const comment = "/* derive */";
    const alone = fix(SOURCE.replace(decorator, comment), {
      setup: "none",
      // On, these would delete the label and report the contract.
      rules: {
        ...RULES,
        "no-unused-labels": "off",
        "@typescript-eslint/no-unused-expressions": "off",
      },
    });
    const { output, messages } = fix(SOURCE, { rules: RULES });
    expect(output).toBe(alone.output.replace(comment, decorator));
    expect(output).toContain("const x = 1;");
    expect(output).toContain("o.ensures");
    expect(messages).toEqual([]);
  });

  it("maps fixes past the HKT rewrite, which inserts a line and changes others", () => {
    const source = `export interface Functor<F> {
  map<A, B>(fa: F<A>, f: (a: A) => B): F<B>
}
var q = 1
console.log(q)
`;
    const result = fix(source, { rules: RULES });
    expect(result.output).toBe(
      source.replace("var q = 1", "const q = 1;").replace("console.log(q)", "console.log(q);")
    );
    expect(result.messages).toEqual([]);
  });

  it("drops a fix on a line the processor changed, and still reports it", () => {
    const source = "@derive(Eq) export interface A { a: 1 } var k = 1; console.log(k);\n";
    const result = fix(source, { rules: RULES });
    expect(result.output).toBe(source);
    expect(result.messages).toEqual([`1:${source.indexOf("var k") + 1} no-var`]);
  });

  it("applies fixes after a byte order mark and with CRLF line endings", () => {
    const source =
      "\uFEFF@derive(Eq)\r\nexport interface A { a: 1 }\r\nvar k = 1;\r\nconsole.log(k);\r\n";
    expect(fix(source, { rules: RULES }).output).toBe(source.replace("var", "const"));
  });
});

it("drops fixes and suggestions on lines the HKT rewrite changed", () => {
  const source = "interface Functor<F> {\n  map<A>(fa: F<A>): F<A>;\n}\n";
  const processor = createProcessor();
  const [text] = processor.preprocess!(source, "hkt.ts") as string[];
  const at = text.indexOf("map<A>");
  const line = text.slice(0, at).split("\n").length;
  const edit = { range: [at, at + 3] as [number, number], text: "fmap" };
  const [message] = processor.postprocess!(
    [
      [
        {
          ruleId: "rename",
          message: "rename",
          severity: 2,
          line,
          column: 3,
          fix: edit,
          suggestions: [{ desc: "rename", fix: edit }],
        },
      ],
    ],
    "hkt.ts"
  );
  expect([message.line, message.column]).toEqual([2, 3]);
  expect(message.fix).toBeUndefined();
  expect(message.suggestions).toBeUndefined();
});

it("keeps a macro label when the presets' rules are turned back on", () => {
  const source = `export function f(n: number) {
  requires: {
    n > 0;
  }
  return n;
}
`;
  const rules: Linter.RulesRecord = { "no-unused-labels": "error", "no-labels": "error" };
  expect(fix(source, { rules }).output).toBe(source);
  expect(lint(source, { rules })).toEqual([]);
});
