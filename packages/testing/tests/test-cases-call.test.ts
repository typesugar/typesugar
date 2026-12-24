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

/** `fileName` is where imports resolve from: by default, nowhere. */
function expand(source: string, fileName = "/virtual/project/x.test.ts") {
  const r = transformCode(IMPORT + source, { fileName });
  // TS9232 is the warning about the decorator, which gives the same tests until it is removed.
  const errors = r.diagnostics.filter((d) => d.code !== 9232).map((d) => d.message);
  return { code: r.code, errors };
}

const RESOLVING = fileURLToPath(new URL("./x.test.ts", import.meta.url));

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

function testsOf(source: string, fileName?: string) {
  const { code, errors } = expand(source, fileName);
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
      `const it = (s: string) => s.length;`,
      `const it = (n: number, f: () => void) => f();`,
      `const it = (a: string, b: unknown) => a === b;`,
      `const it = (a: string, b: object) => b;`,
      `const it = (...all: string[]) => all;`,
      `const it = (...all: [string, number?]) => all;`,
      `const it: any = (s: string) => s.length;`,
    ]) {
      const { code } = expand(`${other}\n${use}`);
      expect(code).toContain(`testCases(t, [[1]], { name: "t", labels: ["a=1"] })`);
      expect(names(record(code).tests)).toEqual(["t (case #1: a=1)"]);
    }
  });

  it("uses an `it` made from the runner's, or whose types are missing", () => {
    for (const own of [
      `import { it as base } from "vitest";\nconst it = (name: string, f?: (() => void) | number) => base("own " + name, f);`,
      `import { it } from "vitest";`,
    ]) {
      const { imported, tests } = testsOf(`${own}\nfunction t(a: number) {}\ntestCases(t, [[1]]);`);
      expect([names(imported), names(tests)]).toEqual([
        [expect.stringMatching(/^(own )?t \(case #1: a=1\)$/)],
        [],
      ]);
    }
  });

  it.each([
    [
      "the runner's parameters",
      `(...args: Parameters<(name: string, fn?: () => void, timeout?: number) => void>) => base(...args)`,
    ],
    [
      "a type parameter for all of them",
      `<A extends [name: string, fn: () => void]>(...args: A) => base(...args)`,
    ],
    ["a rest after the title", `(name: string, ...rest: [() => void]) => base(name, ...rest)`],
    ["an array of anything", `(...args: any[]) => (base as Function)(...args)`],
    ["a Function", `(name: string, fn: Function) => base(name, () => fn())`],
    ["any", `(name: string, fn: any) => base(name, fn)`],
    ["a type parameter", `<N extends string>(name: N, fn: () => void) => base(name, fn)`],
    [
      "one of several lists, as Deno's",
      `(...args: [options: { name: string }] | [name: string, fn: () => void]) => (base as Function)(...args)`,
    ],
  ])("uses an `it` that takes %s", (_name, wrapper) => {
    const { imported, tests } = testsOf(`import { it as base } from "vitest";
const it = ${wrapper};\nfunction t(a: number) {}\ntestCases(t, [[1]]);`);
    expect([names(imported), names(tests)]).toEqual([["t (case #1: a=1)"], []]);
  });

  const chosen = (other: string, one = "base") => `import { it as base } from "vitest";
const it = Date.now() > 0 ? ${one} : ${other};
function t(a: number) {}\ntestCases(t, [[1]]);`;

  it.each([
    ["one signature", "(name: string, fn: () => void) => base(name, fn)"],
    [
      "overloads",
      "((name: string, ...rest: unknown[]) => base(name, rest.at(-1) as () => void)) as " +
        "{ (name: string, o: object, fn: () => void): void; (name: string, fn: () => void): void }",
    ],
  ])("uses an `it` that a condition can make one with %s", (_name, other) => {
    const { imported, tests } = testsOf(chosen(other), RESOLVING);
    expect([names(imported), names(tests)]).toEqual([["t (case #1: a=1)"], []]);
  });

  it("leaves alone an `it` that a condition can make one with its options second", () => {
    const one = "(name: string, fn?: () => void) => base(name, fn)";
    const other = "(name: string, o?: { timeout?: number }, fn?: () => void) => base(name, fn)";
    const { imported, tests } = testsOf(chosen(other, one), RESOLVING);
    expect([names(imported), names(tests)]).toEqual([[], ["t (case #1: a=1)"]]);
  });

  // Called with a title and a function, such a wrapper would pass without running it.
  it.each([
    [
      "options before the function",
      `(name: string, options: { timeout: number }, fn: () => void) => base(name, { ...options }, fn)`,
    ],
    ["a list before it", `(name: string, tags: string[], fn: () => void) => base(name, fn)`],
    [
      "a rest with something before it",
      `(...args: [name: string, tag: string, fn: () => void]) => base(args[0], args[2])`,
    ],
    ["the function first", `(...args: [fn: () => void, name: string]) => base(args[1], args[0])`],
  ])("leaves alone an `it` that takes %s", (_name, wrapper) => {
    const { imported, tests } = testsOf(`import { it as base } from "vitest";
const it = ${wrapper};\nfunction t(a: number) {}\ntestCases(t, [[1]]);`);
    expect([names(imported), names(tests)]).toEqual([[], ["t (case #1: a=1)"]]);
  });

  it("a test function that is named `it` is not the runner", () => {
    const { exports, tests } = testsOf(`export const seen: string[] = [];
const parse = (input: string) => { seen.push(input); };
const wrap = (input: string, then?: () => void) => { seen.push(input); };
[parse].forEach((it) => testCases(it, [["a"]]));
[wrap].forEach((it) => testCases(it, [["b"]]));`);
    expect(names(tests)).toEqual(['it (case #1: input="a")', 'it (case #1: input="b")']);
    expect(exports.seen).toEqual([]);
    for (const t of tests) t.fn();
    expect(exports.seen).toEqual(["a", "b"]);
  });

  it("titles name the function through what only the type checker reads", () => {
    const { tests } = testsOf(`function t(a: number) {}
// Other names than the functions have themselves.
const n = t;
const g = function made<A>(a: A) {};
const s = { m: t };
const mk = () => function made(a: number) {};
testCases((t), [[1]]);
testCases(t as (a: number) => void, [[1]]);
testCases(t satisfies (a: number) => void, [[1]]);
testCases(n!, [[1]]);
testCases(g<number>, [[1]]);
testCases(s["m"], [[1]]);
testCases(mk(), [[1]]);
testCases(((a: number) => {}) as (b: number) => void, [[1]]);`);
    expect(names(tests)).toEqual([
      ...["t", "t", "t", "n", "g", "m", "made"].map((name) => `${name} (case #1: a=1)`),
      "anonymous (case #1: a=1)",
    ]);
  });

  it("another module's testCases is an ordinary call", () => {
    const source = `import { testCases } from "./mine";\nfunction t(a: number) {}\ntestCases(t, [[1]]);\n`;
    const r = transformCode(source, { fileName: "/virtual/project/y.test.ts" });
    expect(r.code).toContain("testCases(t, [[1]])");
  });

  it.each([
    ["a statement", `testCases([{ a: 2 }]);`],
    ["parentheses", `(testCases([{ a: 2 }]));`],
    ["void", `void testCases([{ a: 2 }]);`],
    ["await", `await testCases([{ a: 2 }]);`],
    ["an arrow's result", `[1].forEach(() => testCases([{ a: 2 }]));`],
    ["&&", `true && testCases([{ a: 2 }]);`],
    ["a constant", `export const decorate = testCases([{ a: 2 }]);`],
    ["a spread", `const args: [Record<string, unknown>[]] = [[{ a: 2 }]];\ntestCases(...args);`],
    ["only the function", `declare const t: any;\ntestCases(t);`],
  ])("one of the two left out is an error: %s", (_name, source) => {
    expect(expand(source, RESOLVING).errors).toEqual([
      expect.stringMatching(
        /^\[typesugar\] testCases takes the test function and its cases: testCases\(test, /
      ),
    ]);
  });

  it("the decorator's own call is no error", () => {
    const { errors } = expand(
      `@testCases([{ a: 1 }])\nfunction t(a: number) {}
@(testCases([{ a: 1 }]))\nfunction u(a: number) {}`,
      RESOLVING
    );
    expect(errors.filter((e) => e.includes("takes the test function"))).toEqual([]);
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
    ["a list of holes", [t, new Array(3)], /case #1 must be a list of arguments/],
    // eslint-disable-next-line no-sparse-arrays
    ["a hole in the list", [t, [[1, "x"], , [2, "y"]]], /case #2 must be a list of arguments/],
  ])("%s is an error", (_name, args, message) => {
    vi.stubGlobal("it", () => {});
    expect(() => (runtime.testCases as (...a: unknown[]) => void)(...args)).toThrow(message);
  });

  it.each<[string, () => unknown, RegExp]>([
    ["false", () => false, /the test returned false/],
    ["a promise of false", async () => false, /the test returned false/],
    ["a generator", function* () {}, /returned a generator, which nothing runs/],
    ["an async generator", async function* () {}, /returned a generator, which nothing runs/],
    ["a function", () => () => {}, /returned a function, which nothing runs/],
  ])("a test that returns %s fails", async (_name, test, message) => {
    const tests: Tests = [];
    vi.stubGlobal("it", recorder(tests));
    runtime.testCases(test, [[]]);
    await expect((async () => tests[0].fn())()).rejects.toThrow(message);
  });

  it.each([undefined, null, true, 0, "", {}, [false]])("a test that returns %j passes", (value) => {
    const tests: Tests = [];
    vi.stubGlobal("it", recorder(tests));
    runtime.testCases(() => value, [[]]);
    expect(tests[0].fn()).toBeUndefined();
  });

  it("no `it` is an error, also when the test function has that name", () => {
    vi.stubGlobal("it", undefined);
    const run = runtime.testCases as (...args: unknown[]) => void;
    expect(() => run(t, [[1, "x"]], { it: t })).toThrow(/found no `it`/);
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
