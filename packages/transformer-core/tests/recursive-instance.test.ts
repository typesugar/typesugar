/**
 * An instance method that calls itself (a list's `Show`, a tree's `Eq`) is
 * inlined once at each call; the self-call left in the inlined body stays a
 * call. Every case is one file of a shared on-disk program; the outputs are
 * transpiled and executed.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as ts from "typescript";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { fileURLToPath } from "url";

import { transformCode } from "../src/transform.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const TYPES = `import type { Eq, Show } from "@typesugar/std";
interface List { v: number; next: List | null }
interface Tree { v: number; l: Tree | null; r: Tree | null }
const list = (...vs: number[]): List | null =>
  vs.length === 0 ? null : { v: vs[0], next: list(...vs.slice(1)) };
`;
const SHOW_LIST = `/** @impl Show<List> */
export const showList: Show<List> = {
  show: (l) => (l.next ? l.v + "," + showList.show(l.next) : String(l.v)),
};
`;

const NAMES = ["A", "B", "C", "D", "E", "F"];

interface Case {
  source: string;
  result: unknown;
  /** How often each text occurs in the output from `result` on. */
  uses?: Record<string, number>;
  /** The most the output may be longer than the source, as a factor. */
  growth?: number;
}

const cases: Record<string, Case> = {
  "only the declaration": {
    source: `${SHOW_LIST}export const result = typeof showList.show;`,
    result: "function",
  },
  "a call": {
    source: `${SHOW_LIST}export const result = showList.show(list(1, 2, 3, 4)!);`,
    result: "1,2,3,4",
    // The body once, and the self-call in it.
    uses: { ".next ?": 1, "showList.show(": 1 },
  },
  "a call through a function that takes the instance": {
    source: `${SHOW_LIST}const f = <A>(a: A, S: Show<A>): string => S.show(a);
      export const result = f(list(1, 2, 3)!, showList);`,
    result: "1,2,3",
  },
  "two self-calls, with a block body": {
    source: `/** @impl Eq<Tree | null> */
      const eqTree: Eq<Tree | null> = {
        equals: (a, b) => {
          if (a === null || b === null) return a === b;
          return a.v === b.v && eqTree.equals(a.l, b.l) && eqTree.equals(a.r, b.r);
        },
        notEquals: (a, b) => !eqTree.equals(a, b),
      };
      const t = (r: number): Tree => ({ v: 1, l: { v: 2, l: null, r: null }, r: { v: r, l: null, r: null } });
      export const result = [eqTree.equals(t(3), t(3)), eqTree.equals(t(3), t(4)), eqTree.notEquals(t(3), t(4))];`,
    result: [true, false, true],
  },
  "an operator": {
    source: `import "@typesugar/std/syntax/eq/ops";
      /** @impl Eq<List> */
      const eqList: Eq<List> = {
        equals: (a, b) =>
          a.v === b.v &&
          (a.next !== null && b.next !== null ? eqList.equals(a.next, b.next) : a.next == null && b.next == null),
        notEquals: (a, b) => !eqList.equals(a, b),
      };
      const x = list(1, 2, 3)!, same = list(1, 2, 3)!, other = list(1, 2, 4)!;
      export const result = [x === same, x === other, x !== other];`,
    result: [true, false, true],
  },
  "a self-call in a callback": {
    source: `interface Rose { v: number; kids: Rose[] }
      /** @impl Show<Rose> */
      const showRose: Show<Rose> = {
        show: (t) => t.v + "[" + t.kids.map((k) => showRose.show(k)).join() + "]",
      };
      export const result = showRose.show({ v: 1, kids: [{ v: 2, kids: [{ v: 3, kids: [] }] }] });`,
    result: "1[2[3[]]]",
  },
  "two instances that call each other": {
    source: `interface Even { e: Odd | null }
      interface Odd { o: Even | null }
      /** @impl Show<Even> */
      const showEven: Show<Even> = { show: (x) => "e" + (x.e ? showOdd.show(x.e) : "") };
      /** @impl Show<Odd> */
      const showOdd: Show<Odd> = { show: (x) => "o" + (x.o ? showEven.show(x.o) : "") };
      export const result = showEven.show({ e: { o: { e: { o: null } } } });`,
    result: "eoeo",
  },
  // Not recursion: the inner call is an argument, evaluated before the outer one.
  "nested calls of one method in another's body": {
    source: `interface Add<A> { add(a: A, b: A): A }
      interface Sum3<A> { sum(a: A, b: A, c: A): A }
      /** @impl Add<number> */
      const addNumber: Add<number> = { add: (a, b) => a + b };
      /** @impl Sum3<number> */
      const sumNumber: Sum3<number> = { sum: (a, b, c) => addNumber.add(addNumber.add(a, b), c) };
      export const result = sumNumber.sum(1, 2, 3);`,
    result: 6,
    uses: { "addNumber.add(": 0, "sumNumber.sum(": 0 },
  },
  "six instances that all call each other": {
    source: `${NAMES.map(
      (a) =>
        `interface ${a} { ${NAMES.filter((b) => b !== a)
          .map((b) => `${b}?: ${b}`)
          .join("; ")} }`
    ).join("\n")}
      ${NAMES.map(
        (a) => `/** @impl Show<${a}> */
      const show${a}: Show<${a}> = {
        show: (x) => "${a}" + ${NAMES.filter((b) => b !== a)
          .map((b) => `(x.${b} ? show${b}.show(x.${b}) : "")`)
          .join(" + ")},
      };`
      ).join("\n")}
      export const result = showA.show({ B: { C: { A: {} } }, F: {} });`,
    result: "ABCAF",
    growth: 10,
  },
  "itself passed to another instance's method": {
    source: `interface Fold<A> { fold(o: A | null, f: (t: A) => string): string }
      interface Via<A> { via(o: A | null, S: Show<A>): string }
      /** @impl Fold<Tree> */
      const foldTree: Fold<Tree> = { fold: (o, f) => (o === null ? "." : f(o)) };
      /** @impl Via<Tree> */
      const viaTree: Via<Tree> = { via: (o, S) => (o === null ? "." : S.show(o)) };
      /** @impl Show<Tree> */
      const showMethod: Show<Tree> = {
        show: (t) => t.v + foldTree.fold(t.l, showMethod.show) + foldTree.fold(t.r, showMethod.show),
      };
      /** @impl Show<Tree> */
      const showWhole: Show<Tree> = {
        show: (t) => t.v + viaTree.via(t.l, showWhole) + viaTree.via(t.r, showWhole),
      };
      const t: Tree = { v: 1, l: { v: 2, l: null, r: null }, r: { v: 3, l: { v: 4, l: null, r: null }, r: null } };
      export const result = [showMethod.show(t), showWhole.show(t)];`,
    result: ["12..34...", "12..34..."],
    growth: 5,
  },
  "itself in an object passed to another instance's method": {
    source: `interface Via<A> { via(o: A | null, p: { S: Show<A> }): string }
      interface Short<A> { short(o: A | null, p: { showTree: Show<A> }): string }
      /** @impl Via<Tree> */
      const viaTree: Via<Tree> = { via: (o, p) => (o === null ? "." : p.S.show(o)) };
      /** @impl Short<Tree> */
      const shortTree: Short<Tree> = { short: (o, p) => (o === null ? "." : p.showTree.show(o)) };
      /** @impl Show<Tree> */
      const showTree: Show<Tree> = {
        show: (t) => t.v + viaTree.via(t.l, { S: showTree }) + shortTree.short(t.r, { showTree }),
      };
      export const result = showTree.show({ v: 1, l: { v: 2, l: null, r: null }, r: null });`,
    result: "12...",
    growth: 5,
  },
  // A plain function's parameters are never replaced, so this is no self-call.
  "itself passed to a plain function": {
    source: `interface Cmp<A> { cmp(a: A, b: A): number; max(a: A, b: A): A }
      interface Clamp<A> { atLeast(a: A): A }
      const maxOf = (C: Cmp<number>, a: number, b: number) => (C.cmp(a, b) > 0 ? a : b);
      /** @impl Cmp<number> */
      const cmpNumber: Cmp<number> = { cmp: (a, b) => a - b, max: (a, b) => maxOf(cmpNumber, a, b) };
      /** @impl Clamp<number> */
      const clampNumber: Clamp<number> = { atLeast: (a) => cmpNumber.max(a, 5) };
      export const result = [clampNumber.atLeast(3), clampNumber.atLeast(7)];`,
    result: [5, 7],
    uses: { "cmpNumber.max(": 0, "clampNumber.atLeast(": 0 },
  },
  "an argument read before an effect in the method it is passed to": {
    source: `interface Get<A> { get(a: A): number }
      interface Pair<A> { pair(a: A): number[] }
      interface Run<A> { run(a: A): number[] }
      interface Box { v: number }
      const box: Box = { v: 1 };
      const bump = () => ((box.v = 2), 0);
      /** @impl Get<Box> */
      const getBox: Get<Box> = { get: (b) => b.v };
      /** @impl Pair<number> */
      const pairNumber: Pair<number> = { pair: (n) => [bump(), n] };
      /** @impl Run<Box> */
      const runBox: Run<Box> = { run: (b) => pairNumber.pair(getBox.get(b)) };
      export const result = runBox.run(box);`,
    result: [0, 1],
  },
};

let dir: string;
let program: ts.Program;
const fileOf = (name: string): string => path.join(dir, `c${Object.keys(cases).indexOf(name)}.ts`);

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "recursive-instance-")));
  fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"), "dir");
  for (const [name, { source }] of Object.entries(cases)) {
    fs.writeFileSync(fileOf(name), TYPES + source);
  }
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
  };
  program = ts.createProgram(
    Object.keys(cases).map(fileOf),
    options,
    ts.createCompilerHost(options, true)
  );
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("an instance method that calls itself", () => {
  it.each(Object.keys(cases))("%s", (name) => {
    const { result, uses, growth } = cases[name];
    const fileName = fileOf(name);
    const { code, diagnostics } = transformCode(program.getSourceFile(fileName)!.text, {
      program,
      fileName,
    });
    expect(diagnostics.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);

    const js = ts.transpileModule(code, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const exports: Record<string, unknown> = {};
    new Function("exports", "require", js)(exports, () => ({}));
    expect(exports.result, code).toEqual(result);
    const use = code.slice(code.indexOf("const result"));
    for (const [text, times] of Object.entries(uses ?? {})) {
      expect(use.split(text).length - 1, `${text} in ${use}`).toBe(times);
    }
    if (growth) expect(code.length / (TYPES + cases[name].source).length).toBeLessThan(growth);
  });
});
