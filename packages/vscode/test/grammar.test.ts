/**
 * What the injected grammars colour, tokenised with VS Code's TypeScript
 * grammar and regular expression engine (both from shiki).
 */
import { beforeAll, describe, expect, it } from "vitest";
import * as fs from "fs";
import { createRequire } from "module";
import * as path from "path";
import { pathToFileURL } from "url";

// VitePress, a dependency of the repository root, brings shiki.
const fromVitepress = createRequire(
  createRequire(path.resolve(__dirname, "../../../package.json")).resolve("vitepress/package.json")
);
const load = (id: string) => import(pathToFileURL(fromVitepress.resolve(id)).href);

const root = path.resolve(__dirname, "..");
const { contributes } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf-8"));

let scopesOf: (code: string, lang?: "typescript" | "tsx") => Array<[string, string]>;

beforeAll(async () => {
  const [{ createHighlighterCore, INITIAL }, { createOnigurumaEngine }] = await Promise.all([
    load("shiki/core"),
    load("shiki/engine/oniguruma"),
  ]);
  const grammars = contributes.grammars.map((g: { path: string; injectTo: string[] }) => ({
    ...JSON.parse(fs.readFileSync(path.join(root, g.path), "utf-8")),
    name: path.basename(g.path),
    injectTo: g.injectTo,
  }));
  const highlighter = await createHighlighterCore({
    langs: [
      ...grammars,
      (await load("shiki/langs/typescript.mjs")).default,
      (await load("shiki/langs/tsx.mjs")).default,
    ],
    themes: [],
    engine: createOnigurumaEngine(load("shiki/wasm")),
  });

  /** Each token's text with its innermost scope, for the tokens a typesugar rule names. */
  scopesOf = (code, lang = "typescript") => {
    const grammar = highlighter.getLanguage(lang);
    let state = INITIAL;
    return code.split("\n").flatMap((line) => {
      const { tokens, ruleStack } = grammar.tokenizeLine(line, state);
      state = ruleStack;
      return tokens.flatMap((t: { startIndex: number; endIndex: number; scopes: string[] }) => {
        const scope = t.scopes.at(-1)!;
        const named = scope.endsWith(".typesugar") && !/^(meta|punctuation)\./.test(scope);
        const entry: [string, string] = [line.slice(t.startIndex, t.endIndex), scope];
        return named ? [entry] : [];
      });
    });
  };
}, 60_000);

const LET = "keyword.control.comprehension.let.typesugar";
const YIELD = "keyword.control.comprehension.yield.typesugar";
const BIND_NAME = "variable.other.bind.typesugar";
const BIND = "keyword.operator.bind.typesugar";
const MACRO = "entity.name.function.macro.typesugar";

describe("typesugar syntax", () => {
  it.each(["typescript", "tsx"] as const)("colours do-notation in %s", (lang) => {
    expect(scopesOf("let: {\n  x << Some(1);\n}\nyield: { x }", lang)).toEqual([
      ["let", LET],
      ["x", BIND_NAME],
      ["<<", BIND],
      ["yield", YIELD],
    ]);
  });

  it("colours a discarded bind, in a block and on a line of its own", () => {
    const discard = ["_", "variable.language.discard.typesugar"];
    expect(scopesOf("let: { _ << log(1); }")).toContainEqual(discard);
    expect(scopesOf("_ << log(1);")).toContainEqual(discard);
  });

  it("colours labels in expression position", () => {
    expect(scopesOf("const r = let: {\n  x << a;\n}\npure: { x }")).toEqual([
      ["let", LET],
      ["x", BIND_NAME],
      ["<<", BIND],
      ["pure", YIELD],
    ]);
    expect(scopesOf("const f = () => par: { x << a }")[0][0]).toBe("par");
    expect(scopesOf("function f() {\n  return all: { x << a }\n}")[0][0]).toBe("all");
    expect(scopesOf("export default let: {\n  x << a;\n}")[0][0]).toBe("let");
  });

  it("colours a label that is an arrow function's body in an object literal or a class", () => {
    const body = "(id) =>\n    let: {\n      x << a;\n    }";
    for (const code of [`const o = {\n  run: ${body},\n};`, `class A {\n  run = ${body}\n}`]) {
      expect(
        scopesOf(code).map(([text]) => text),
        code
      ).toEqual(["let", "x", "<<"]);
    }
  });

  it("colours labels in a JSX event handler", () => {
    const code = "const b = <b onClick={() => {\n  let: { x << a }\n}}>\n  hi\n</b>;";
    expect(scopesOf(code, "tsx")[0]).toEqual(["let", LET]);
  });

  it("colours labels in a function inside an object literal or a class", () => {
    const body = "{\n    let: {\n      x << a;\n    }\n    yield: { x }\n  }";
    for (const code of [
      `const o = {\n  run() ${body},\n};`,
      `const o = {\n  run: () => ${body},\n};`,
      `class A {\n  run() ${body}\n}`,
    ]) {
      expect(
        scopesOf(code).map(([text]) => text),
        code
      ).toEqual(["let", "x", "<<", "yield"]);
    }
  });

  it("colours yield: on the closing brace's line and before any expression", () => {
    expect(scopesOf("let: { x << a } yield: { x }").at(-1)).toEqual(["yield", YIELD]);
    for (const result of ["({ x })", "`${x}`", "[x, 1]", "x + 1"]) {
      const last = scopesOf(`let: {\n  x << a;\n}\nyield: ${result};`).at(-1);
      expect(last, result).toEqual(["yield", YIELD]);
    }
  });

  it("colours match: before a switch", () => {
    expect(scopesOf("match: switch (shape.kind) {\n}")).toEqual([
      ["match", "keyword.control.match.typesugar"],
    ]);
  });

  it("colours macro calls and decorators", () => {
    expect(
      scopesOf("const n = comptime(() => 1);\nfieldNames<User>();\n@derive(Eq) class A {}")
    ).toEqual([
      ["comptime", "entity.name.function.macro.comptime.typesugar"],
      ["fieldNames", MACRO],
      ["derive", "entity.name.function.decorator.macro.typesugar"],
    ]);
  });

  it("colours the number and unit of units`…`", () => {
    expect(scopesOf("const d = units`42 km`;")).toEqual([
      ["units", "entity.name.tag.macro.typesugar"],
      ["42", "constant.numeric.typesugar"],
      ["km", "support.type.unit.typesugar"],
    ]);
    expect(scopesOf("const v = units`-9.8 m/s`;").slice(1)).toEqual([
      ["-9.8", "constant.numeric.typesugar"],
      ["m/s", "support.type.unit.typesugar"],
    ]);
  });

  it("colours a macro call inside a template literal's ${}", () => {
    expect(scopesOf("const s = `now ${summon<Show>()}`;")).toEqual([["summon", MACRO]]);
  });

  it("colours the JSDoc tags that run macros, at the start of a line", () => {
    const tag = "entity.name.function.decorator.macro.jsdoc.typesugar";
    expect(
      scopesOf("/** @impl Eq<Point> */\n/**\n * @derive Eq\n * See @impl.\n * @param x y\n */")
    ).toEqual([
      ["impl", tag],
      ["derive", tag],
    ]);
  });
});

describe("ordinary TypeScript stays as it was", () => {
  it.each([
    ["a line comment", "// pipe(x) and a << b, @impl"],
    ["a block comment", "/* summon(x) */"],
    ["a string", `const s = "summon(x) then a << b";`],
    ["a template literal", "const s = `pipe(x) << y`;"],
    ["an ordinary doc comment", "/** Calls pipe(x). @param x the value */"],
    ["a generator", "function* g() { yield 1; }"],
    ["object keys", "const o = { match: { x: 1 }, yield: 2 };"],
    ["object keys before a block", "const o = { all: { a: 1 }, pure: { a: 1 } };"],
    ["object keys on their own line", "const o = {\n  yield: { a: 1 },\n  pure: (a) => [a],\n};"],
    [
      "object keys in a function",
      "function f() {\n  return {\n    let: { a: 1 },\n    pure: (a) => [a],\n  };\n}",
    ],
    [
      "object keys in a method of an object",
      "const o = {\n  f() {\n    return {\n      all: { a: 1 },\n      pure: (a) => a,\n    };\n  },\n};",
    ],
    ["object keys in an arrow function's body", "const o = {\n  f: () => ({ all: { a: 1 } }),\n};"],
    ["interface members", "interface M {\n  pure: (a: number) => number;\n  all: { a: 1 };\n}"],
    ["type members", "type M = {\n  pure: (a: number) => number;\n};"],
    ["class fields", "class M {\n  pure: (a: number) => number;\n}"],
    ["parameters", "function f(\n  all: { a: number }\n) {}"],
    ["destructuring", "const {\n  all: { a },\n} = o;"],
    ["a string inside a template literal", 'const s = `a ${log("pipe(x)")}`;'],
    ["shifts by a number", "const mask = (flag << 4) | (1 << 2);"],
  ])("%s", (_what, code) => {
    expect(scopesOf(code)).toEqual([]);
  });

  it("JSX text", () => {
    const code = "const p = (\n  <p>\n    all: {value}\n    yield: (x)\n  </p>\n);";
    expect(scopesOf(code, "tsx")).toEqual([]);
  });
});
