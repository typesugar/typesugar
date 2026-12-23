/**
 * `testCases(test, cases)`, the call form of `@testCases` (PEP-070 D2): the
 * same tests with the same titles as the decorator. The expansion is run, and
 * the source as written goes through plain TypeScript.
 */

import { describe, it, expect, vi } from "vitest";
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

/** Run `code` with an `it` that records each test. */
function record(code: string) {
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const tests: Array<{ name: string; fn: () => unknown }> = [];
  const exports: Record<string, any> = {};
  new Function("require", "exports", "it", js)(
    () => runtime,
    exports,
    (name: string, fn: () => unknown) => tests.push({ name, fn })
  );
  return { exports, tests };
}

function testsOf(source: string) {
  const { code, errors } = expand(source);
  expect(errors).toEqual([]);
  return record(code);
}

const failure = (fn: () => unknown): string => {
  try {
    fn();
    return "passed";
  } catch (error) {
    return (error as Error).message;
  }
};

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
    const outcome = (tests: typeof call.tests) => tests.map((t) => [t.name, failure(t.fn)]);
    expect(outcome(call.tests)).toEqual(outcome(decorator.tests));
    expect(call.tests.map((t) => t.name)).toEqual([
      't (case #1: a=1, b={ k: "x y" })',
      't (case #2: a=2, b={ k: "x y" })',
      't (case #3: a=1, b={ k: "z" })',
    ]);
    // assert() in the function was expanded.
    expect(failure(call.tests[1].fn)).toMatch(/Power Assert Failed/);
  });

  it("evaluates each case's values in its own test, macros in them included", () => {
    const { exports, tests } = testsOf(`export const seen: number[] = [];
let n = 0;
const next = () => ++n;
function t(a: number) { seen.push(a); }
testCases(t, [[next()], [(assert(n === 1), next() * 10)]]);`);
    expect(exports.seen).toEqual([]);
    for (const t of tests) t.fn();
    expect(exports.seen).toEqual([1, 20]);
  });

  it("returns the promise of an async test", async () => {
    const { tests } = testsOf(`async function t(a: number) { if (a > 1) throw new Error("no"); }
testCases(t, [[1], [2]]);`);
    await expect(tests[0].fn()).resolves.toBeUndefined();
    await expect(tests[1].fn()).rejects.toThrow("no");
  });

  it("titles: a method, an inline function, a pattern, a rest and an optional parameter", () => {
    const { tests } = testsOf(`const suite = { m(a: number) {} };
testCases(suite.m, [[1]]);
testCases(function named(a: number) {}, [[2]]);
testCases((a: number) => {}, [[3]]);
function p({ x }: { x: number }, y = 1, ...more: number[]) {}
testCases(p, [[{ x: 1 }], [{ x: 1 }, 2, 3]]);`);
    expect(tests.map((t) => t.name)).toEqual([
      "m (case #1: a=1)",
      "named (case #1: a=2)",
      "anonymous (case #1: a=3)",
      "p (case #1: { x: 1 })",
      "p (case #2: { x: 1 }, y=2, 3)",
    ]);
    for (const t of tests) t.fn();
  });

  it("evaluates an inline function once, and keeps a method's `this`", () => {
    const { exports, tests } = testsOf(`export const log: string[] = [];
const make = () => { log.push("made"); return (a: number) => { log.push("ran " + a); }; };
testCases(make(), [[1], [2]]);
class S { k = "k"; m(a: number) { log.push(this.k + a); } }
const s = new S();
testCases(s.m, [[3]]);`);
    for (const t of tests) t.fn();
    expect(exports.log).toEqual(["made", "ran 1", "ran 2", "k3"]);
  });

  it.each([
    ["a variable", `const cs: [number][] = [[1]];\ntestCases(t, cs);`, /reads the cases when it c/],
    ["a spread", `testCases(t, [...[[1] as [number]]]);`, /case #1 must be a list of arguments/],
    ["a variable case", `const c: [number] = [1];\ntestCases(t, [c]);`, /case #1 must be a list/],
    ["a spread in a case", `testCases(t, [[...([1] as [number])]]);`, /case #1 must be a list/],
  ])("%s for the cases is an error that says what to write", (_name, use, message) => {
    const { errors } = expand(`function t(a: number) {}\n${use}`);
    expect(errors).toEqual([expect.stringMatching(message)]);
    expect(errors[0]).toContain(`testCases(testIsBlank, [["", true], ["a", false]])`);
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
  });

  it("without the transformer the same tests run, with plainer titles", () => {
    const seen: unknown[] = [];
    const tests: Array<{ name: string; fn: () => unknown }> = [];
    vi.stubGlobal("it", (name: string, fn: () => unknown) => tests.push({ name, fn }));
    try {
      function t(a: number, b: string) {
        seen.push([a, b]);
      }
      runtime.testCases(t, [
        [1, "x"],
        [2, "y"],
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(tests.map((t) => t.name)).toEqual(["t (case #1)", "t (case #2)"]);
    for (const t of tests) t.fn();
    expect(seen).toEqual([
      [1, "x"],
      [2, "y"],
    ]);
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
  });
});
