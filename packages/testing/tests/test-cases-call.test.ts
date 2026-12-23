/**
 * `testCases(test, cases)`, the call form of `@testCases` (PEP-070 D2): a
 * function that registers the tests, given titles and the file's own `it` by
 * the macro. Expanded code is run, and the source as written goes through
 * plain TypeScript.
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import { transformCode } from "@typesugar/transformer";
import * as runtime from "../src/index.js";
import "../src/macro.js";

const IMPORT = `import { testCases, assert } from "@typesugar/testing";\n`;

function expand(source: string) {
  const r = transformCode(IMPORT + source, { fileName: "/virtual/project/x.test.ts" });
  return { code: r.code, errors: r.diagnostics.map((d) => d.message) };
}

type Tests = Array<{ name: string; fn: () => unknown }>;
const recorder = (tests: Tests) => (name: string, fn: () => unknown) => tests.push({ name, fn });

/** Run `code`, recording the tests given to the global `it` and to vitest's. */
function record(code: string) {
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const tests: Tests = [];
  const imported: Tests = [];
  const exports: Record<string, any> = {};
  vi.stubGlobal("it", recorder(tests));
  const load = (name: string) => (name === "vitest" ? { it: recorder(imported) } : runtime);
  const AsyncFunction = (async () => {}).constructor as FunctionConstructor;
  const done = new (js.includes("await ") ? AsyncFunction : Function)("require", "exports", js)(
    load,
    exports
  ) as unknown;
  return { exports, tests, imported, done };
}

function testsOf(source: string) {
  const { code, errors } = expand(source);
  expect(errors).toEqual([]);
  return record(code);
}

const names = (tests: Tests) => tests.map((t) => t.name);
const failure = (fn: () => unknown): string => {
  try {
    fn();
    return "passed";
  } catch (error) {
    return (error as Error).message;
  }
};

afterEach(() => void vi.unstubAllGlobals());

describe("testCases(test, cases)", () => {
  it("gives the tests the decorator gives", () => {
    const body = `(a: number, b: { k: string }) { assert(a === 1 && b.k === "x y"); }`;
    const cases = [`{ k: "x y" }`, `{\n  k: "z"\n}`];
    const call = testsOf(
      `function t${body}\ntestCases(t, [[1, ${cases[0]}], [2, ${cases[0]}], [1, ${cases[1]}]]);`
    );
    const decorator = testsOf(
      `@testCases([{ a: 1, b: ${cases[0]} }, { a: 2, b: ${cases[0]} }, { a: 1, b: ${cases[1]} }])
function t${body}`
    );
    const outcome = (tests: Tests) => tests.map((t) => [t.name, failure(t.fn)]);
    expect(outcome(call.tests)).toEqual(outcome(decorator.tests));
    expect(names(call.tests)).toEqual([
      't (case #1: a=1, b={ k: "x y" })',
      't (case #2: a=2, b={ k: "x y" })',
      't (case #3: a=1, b={ k: "z" })',
    ]);
    // assert() in the function was expanded.
    expect(failure(call.tests[1].fn)).toMatch(/Power Assert Failed/);
  });

  it("evaluates the values once, at the call, macros in them included", () => {
    const { exports, tests } = testsOf(`export const seen: number[] = [];
let n = 0;
function t(a: number) { seen.push(a); }
testCases(t, [[n], [(assert(n === 0), n + 1)]]);
n = 10;`);
    for (const t of tests) t.fn();
    expect(exports.seen).toEqual([0, 1]);
  });

  it("returns the promise of an async test", async () => {
    const { tests } = testsOf(`async function t(a: number) { if (a > 1) throw new Error("no"); }
testCases(t, [[1], [2]]);`);
    await expect(tests[0].fn()).resolves.toBeUndefined();
    await expect(tests[1].fn()).rejects.toThrow("no");
  });

  it("takes a value that is awaited in the call", async () => {
    const { exports, tests, done } = testsOf(`export const seen: string[] = [];
const load = async () => "loaded";
function t(a: string) { seen.push(a); }
testCases(t, [[await load()]]);`);
    await done;
    for (const t of tests) t.fn();
    expect(exports.seen).toEqual(["loaded"]);
    expect(names(tests)).toEqual(["t (case #1: a=await load())"]);
  });

  it("titles: a method, an inline function, a pattern, a rest and a `this` parameter", () => {
    const { tests } = testsOf(`const suite = { m(a: number) {} };
testCases(suite.m, [[1]]);
testCases(function named(this: void, a: number) {}, [[2]]);
testCases((a: number) => {}, [[3]]);
function p({ x }: { x: number }, y = 1, ...more: number[]) {}
testCases(p, [[{ x: 1 }], [{ x: 1 }, 2, 3]]);
function u(this: void, a: number) {}
testCases(u, [[4]]);`);
    expect(names(tests)).toEqual([
      "m (case #1: a=1)",
      "named (case #1: a=2)",
      "anonymous (case #1: a=3)",
      "p (case #1: { x: 1 })",
      "p (case #2: { x: 1 }, y=2, 3)",
      "u (case #1: a=4)",
    ]);
    for (const t of tests) t.fn();
  });

  it.each([
    ["as const", `[[0x1, "x"]] as const`],
    ["satisfies", `[[0x1, "x"]] satisfies [number, string][]`],
    ["parentheses", `([([0x1, "x"])])`],
    ["a case as const", `[[0x1, "x"] as const]`],
  ])("titles show the source through %s", (_name, cases) => {
    const { tests } = testsOf(`function t(a: number, b: string) {}\ntestCases(t, ${cases});`);
    expect(names(tests)).toEqual(['t (case #1: a=0x1, b="x")']);
  });

  it("titles show the values where the cases are not written in the call", () => {
    const { tests } = testsOf(`function t(a: number, b?: string) {}
const cs: [number, string][] = [[0x1, "x"]];
testCases(t, cs);
testCases(t, [...cs, [2]]);
testCases(t, [cs[0], [0x3], [...cs[0]]]);`);
    expect(names(tests)).toEqual([
      't (case #1: 1, "x")',
      't (case #1: 1, "x")',
      "t (case #2: 2)",
      't (case #1: 1, "x")',
      "t (case #2: a=0x3)",
      't (case #3: 1, "x")',
    ]);
  });

  it("uses the `it` the file imports, and else the global one", () => {
    const use = `function t(a: number) {}\ntestCases(t, [[1]]);`;
    const own = testsOf(`import { it } from "vitest";\n${use}`);
    expect([names(own.imported), names(own.tests)]).toEqual([["t (case #1: a=1)"], []]);
    // A name that is global, only a type, or no function isn't written in the
    // expansion, so where there is no such global the function can say so.
    for (const other of [
      `declare global { function it(name: string, f: () => void): void }`,
      `import type { it } from "vitest";`,
      `const it = 1;`,
    ]) {
      const { code } = expand(`${other}\n${use}`);
      expect(code).toContain(`testCases(t, [[1]], { titles: ["t (case #1: a=1)"] })`);
      expect(names(record(code).tests)).toEqual(["t (case #1: a=1)"]);
    }
  });

  it("another module's testCases is an ordinary call", () => {
    const source = `import { testCases } from "./mine";\nfunction t(a: number) {}\ntestCases(t, [[1]]);\n`;
    const r = transformCode(source, { fileName: "/virtual/project/y.test.ts" });
    expect(r.code).toContain("testCases(t, [[1]])");
  });

  it("leaves the decorator's own call alone", () => {
    const { code, errors } = expand(`export const decorate = testCases([{ a: 1 }]);`);
    expect(errors).toEqual([]);
    expect(code).toContain("decorate = testCases([{ a: 1 }])");
    expect(runtime.testCases([{ a: 1 }])).toBeTypeOf("function");
  });
});

describe("testCases(test, cases) without the transformer", () => {
  const t = (_a: number, _b: string) => {};

  it("runs the same tests, titled with the values", () => {
    const tests: Tests = [];
    vi.stubGlobal("it", recorder(tests));
    const test = vi.fn(t);
    runtime.testCases(test, [
      [1, "x"],
      [2, "y"],
    ]);
    expect(names(tests)).toEqual([
      `${test.name} (case #1: 1, "x")`,
      `${test.name} (case #2: 2, "y")`,
    ]);
    for (const { fn } of tests) fn();
    expect(test.mock.calls).toEqual([
      [1, "x"],
      [2, "y"],
    ]);
  });

  it.each<[string, unknown[], RegExp]>([
    ["no test function", [undefined, [[1]]], /first argument must be the test function/],
    ["no cases", [t], /must list at least one case/],
    ["an empty list", [t, []], /must list at least one case/],
    ["a case that is no list", [t, [{ a: 1 }]], /case #1 must be a list of arguments/],
  ])("%s is an error", (_name, args, message) => {
    vi.stubGlobal("it", () => {});
    expect(() => (runtime.testCases as (...a: unknown[]) => void)(...args)).toThrow(message);
  });

  it("no `it` is an error that says what to turn on", () => {
    vi.stubGlobal("it", undefined);
    expect(() => runtime.testCases(t, [[1, "x"]])).toThrow(/found no `it`.*globals: true/);
  });
});

/** Errors of the source as written, under plain TypeScript. */
function tsc(source: string): string[] {
  const fileName = fileURLToPath(new URL("./virtual-tsc.ts", import.meta.url));
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile.bind(host);
  const text = `import { testCases } from "../src/index.js";\n${source}`;
  host.getSourceFile = (f, v, ...rest) =>
    f === fileName ? ts.createSourceFile(f, text, v, true) : read(f, v, ...rest);
  const program = ts.createProgram([fileName], options, host);
  const sf = program.getSourceFile(fileName)!;
  return program
    .getSemanticDiagnostics(sf)
    .map((d) => `TS${d.code} ${text.slice(d.start!, d.start! + d.length!)}`);
}

describe("testCases(test, cases) under plain tsc", () => {
  it("checks every value against its parameter", () => {
    expect(
      tsc(`function t(input: string, expected: boolean, note?: string) {}
testCases(t, [["", true], ["a", false, "why"]]);
testCases(async (n: number) => {}, [[1], [2]] as const);
testCases([{ input: "" }]);`)
    ).toEqual([]);
    expect(
      tsc(`function t(input: string, expected: boolean) {}
testCases(t, [["", 1]]);
testCases(t, [[""]]);
testCases(t, [["", true, 2]]);`)
    ).toHaveLength(3);
    // Rest arguments after a fixed parameter.
    expect(
      tsc(`function t(a: string, ...more: number[]) {}
testCases(t, [["", 1, 2], ["a"]]);`)
    ).toEqual([]);
    expect(
      tsc(`function t(a: string, ...more: number[]) {}
testCases(t, [["", 1, "x"]]);`)
    ).toHaveLength(1);
  });
});
