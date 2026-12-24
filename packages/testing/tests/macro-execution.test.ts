/**
 * Execution tests for the @typesugar/testing macros.
 *
 * Each test runs the REAL transformer on a source snippet, transpiles the
 * output, and EXECUTES it against this package's runtime (`../src/index.ts`),
 * so a missing import, a duplicate declaration, a broken string splice or a
 * double evaluation fails here as it would in a user's test suite — not just
 * as a mismatch in output text.
 */

import { describe, it, expect } from "vitest";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import { transformCode } from "@typesugar/transformer";
import * as runtime from "../src/index.js";
import { createMockFn } from "../src/index.js";

// Loading the module registers the testing macros.
import { createMacroTestContext, typeAssertMacro } from "../src/macro.js";

interface Compiled {
  code: string;
  /** The text the type check sees. */
  checked: string;
  diagnostics: string[];
}

function compile(
  source: string,
  fileName = "/virtual/project/x.test.ts",
  others: Record<string, string> = {},
  compilerOptions?: ts.CompilerOptions
): Compiled {
  const r = transformCode(source, {
    fileName,
    compilerOptions,
    readFile: (f) => others[f] ?? ts.sys.readFile(f),
    fileExists: (f) => f in others || ts.sys.fileExists(f),
  });
  return {
    code: r.code,
    checked: (r.checked ?? r).code,
    // `@mock` and `@testCases` are retired: they warn, and work until they are removed.
    diagnostics: r.diagnostics.filter((d) => d.code !== 9232).map((d) => d.message),
  };
}

const BOX = `import "typesugar";
/** @opaque A */
export interface Box<A> { value: A }
export function Box<A>(a: A): Box<A> { return a as unknown as Box<A>; }
`;

interface RunResult {
  exports: Record<string, any>;
  tests: Array<{ name: string; fn: () => unknown }>;
}

/** Transpile `code` to CJS and run it with `@typesugar/testing` bound to this package's runtime. */
function run(
  code: string,
  extraGlobals: Record<string, unknown> = {},
  extraModules: Record<string, unknown> = {}
): RunResult {
  const out = ts.transpileModule(code, {
    reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const syntax = (out.diagnostics ?? []).map((d) =>
    ts.flattenDiagnosticMessageText(d.messageText, "\n")
  );
  expect(syntax, "transformed output must be syntactically valid").toEqual([]);

  const tests: RunResult["tests"] = [];
  const fakeIt = (name: string, fn: () => unknown) => tests.push({ name, fn });
  const modules: Record<string, unknown> = {
    "@typesugar/testing": runtime,
    typesugar: {},
    // An activation marker: imported for its effect on the transform only.
    "@typesugar/std/syntax/eq/ops": {},
    ...extraModules,
  };
  const requireFn = (id: string) => {
    if (id in modules) return modules[id];
    throw new Error(`unexpected import of '${id}' in transformed output`);
  };
  const module = { exports: {} as Record<string, any> };
  const names = ["require", "exports", "module", "it", ...Object.keys(extraGlobals)];
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const fn = new Function(...names, `"use strict";\n${out.outputText}`);
  fn(requireFn, module.exports, module, fakeIt, ...Object.values(extraGlobals));
  return { exports: module.exports, tests };
}

/** Top-level declaration names that occur more than once (TS2393 / SyntaxError in a module). */
function duplicateTopLevelNames(code: string): string[] {
  const sf = ts.createSourceFile("out.ts", code, ts.ScriptTarget.Latest, true);
  const seen = new Map<string, number>();
  for (const st of sf.statements) {
    const names: string[] = [];
    if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name) {
      names.push(st.name.text);
    } else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) names.push(d.name.text);
      }
    } else if (ts.isImportDeclaration(st) && st.importClause) {
      const nb = st.importClause.namedBindings;
      if (nb && ts.isNamedImports(nb)) for (const el of nb.elements) names.push(el.name.text);
      if (st.importClause.name) names.push(st.importClause.name.text);
    }
    for (const n of names) seen.set(n, (seen.get(n) ?? 0) + 1);
  }
  return [...seen].filter(([, c]) => c > 1).map(([n]) => n);
}

/** Type errors of the expanded code under `strict`, except its imports of other packages. */
function strictErrors(code: string): string[] {
  const fileName = "/virtual/expanded.ts";
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    types: [],
    paths: { "@typesugar/testing": [fileURLToPath(new URL("../src/index.ts", import.meta.url))] },
  };
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (f, v, ...rest) =>
    f === fileName ? ts.createSourceFile(f, code, v, true) : read(f, v, ...rest);
  const program = ts.createProgram([fileName], options, host);
  return ts
    .getPreEmitDiagnostics(program, program.getSourceFile(fileName))
    .map((d) => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`)
    .filter((m) => !m.startsWith("TS2307"));
}

/** The message `fn` throws. */
function messageOf(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error("expected a throw");
}

/** `message` without its leading heading: the assertion and the rows under it. */
const diagramOf = (message: string) =>
  message
    .slice(message.indexOf("  assert("))
    .split("\n")
    .map((l) => l.trimEnd())
    .join("\n");

describe("mock<T>() — executes (finding #9)", () => {
  it("imports its runtime helper and produces a working, tracked mock", () => {
    const { code, diagnostics } = compile(
      [
        `import { mock } from "@typesugar/testing";`,
        `interface Svc { get(id: string): number; "odd-name"(): string; label: string }`,
        `export const s = mock<Svc>();`,
      ].join("\n")
    );
    expect(diagnostics).toEqual([]);
    const { exports } = run(code);
    const s = exports.s;
    s.get.mockReturnValue(42);
    expect(s.get("a")).toBe(42);
    expect(s._calls.get).toEqual([["a"]]);
    s["odd-name"].mockReturnValueOnce("x");
    expect(s["odd-name"]()).toBe("x");
    expect(s["odd-name"]()).toBeUndefined();
    s._reset();
    expect(s._calls.get).toEqual([]);
    expect(s.get("b")).toBeUndefined();
  });

  it("passes the defaults argument through and honours it at runtime", () => {
    const { code, diagnostics } = compile(
      [
        `import { mock } from "@typesugar/testing";`,
        `interface Svc { get(id: string): number; ping(): string; label: string }`,
        `export const s = mock<Svc>({ get: (id) => id.length, label: "hi" });`,
      ].join("\n")
    );
    expect(diagnostics).toEqual([]);
    expect(code).toMatch(/createMockObject<Svc>\(\["get", "ping"\], \{ get: /);
    const { exports } = run(code);
    const s = exports.s;
    expect(s.get("abc")).toBe(3);
    expect(s._calls.get).toEqual([["abc"]]);
    expect(s.label).toBe("hi");
    expect(s.ping()).toBeUndefined();
    s.get.mockReturnValue(9);
    expect(s.get("abc")).toBe(9);
    s.get.mockReset();
    expect(s.get("abc")).toBeUndefined();
  });

  it("runs defaults with the mock as `this`, and _reset() survives a replaced method", () => {
    const { code, diagnostics } = compile(
      [
        `import { mock } from "@typesugar/testing";`,
        `interface Repo { size: number; get(): number }`,
        `export const own = mock<Repo>({ size: 7, get() { return (this as Repo).size; } });`,
        `export const absent = mock<Repo>({ size: 7, get: undefined });`,
      ].join("\n")
    );
    expect(diagnostics).toEqual([]);
    const { own, absent } = run(code).exports;
    expect(own.get()).toBe(7);
    expect(absent.get).toBeUndefined();
    expect(() => absent._reset()).not.toThrow();
    const replacement = createMockFn<() => number>();
    own.get = replacement;
    own.get();
    own._reset();
    expect(replacement.calls).toEqual([]);
  });

  it("mocks optional methods and the methods of a class instance passed as defaults", () => {
    const { code, diagnostics } = compile(
      [
        `import { mock, type MockOf } from "@typesugar/testing";`,
        `interface Svc { ping?(): number; load: (() => string) | (() => Promise<string>); retry: number | (() => number) }`,
        `class Repo { size = 5; get() { return this.size; } toString() { return "repo"; } }`,
        `export const optional = mock<Svc>({ load: () => "a", retry: 1 });`,
        `export const absent = mock<Svc>({ ping: undefined });`,
        `export const inherited = mock<Repo>(new Repo());`,
        `export const bare = mock<Repo>();`,
        `export function types(m: MockOf<Svc>) {`,
        `  m.ping?.mockReturnValue(3);`,
        `  m.load.mockReturnValue("x");`,
        `  m.retry = () => 3;`,
        `  return m._calls.ping.length;`,
        `}`,
      ].join("\n")
    );
    expect(diagnostics).toEqual([]);
    expect(strictErrors(code)).toEqual([]);
    const { optional, absent, inherited, bare } = run(code).exports;
    optional.ping.mockReturnValue(3);
    expect(optional.ping()).toBe(3);
    expect(optional._calls.ping).toEqual([[]]);
    expect(absent.ping).toBeUndefined();
    expect(inherited.get()).toBe(5);
    expect(inherited.toString()).toBe("repo");
    // Not a default: every object inherits a toString.
    expect(bare.toString()).toBeUndefined();
  });

  it("@mock on a generic interface type-checks", () => {
    const { code, diagnostics } = compile(
      [
        `import { mock } from "@typesugar/testing";`,
        `@mock`,
        `interface Store<T, K extends string> { get(k: K): T }`,
        `export { mockStore };`,
      ].join("\n")
    );
    expect(diagnostics).toEqual([]);
    expect(strictErrors(code)).toEqual([]);
    expect(run(code).exports.mockStore.get("a")).toBeUndefined();
  });

  it("reports an error for more than one argument", () => {
    const { diagnostics } = compile(
      [
        `import { mock } from "@typesugar/testing";`,
        `interface Svc { get(id: string): number }`,
        `export const s = mock<Svc>({}, {} as any);`,
      ].join("\n")
    );
    expect(diagnostics.length).toBeGreaterThan(0);
  });

  it("@mock generates a working mock binding", () => {
    const { code, diagnostics } = compile(
      [
        `import { mock } from "@typesugar/testing";`,
        `@mock`,
        `interface Repo { find(id: number): string }`,
        `export { mockRepo };`,
      ].join("\n")
    );
    expect(diagnostics).toEqual([]);
    const { exports } = run(code);
    exports.mockRepo.find.mockImplementation((id: number) => `#${id}`);
    expect(exports.mockRepo.find(7)).toBe("#7");
    expect(exports.mockRepo._calls.find).toEqual([[7]]);
  });
});

describe("@derive(Arbitrary) — two derives in one file (finding #12)", () => {
  it("emits no duplicate top-level declarations and both generators run", () => {
    const { code, diagnostics } = compile(
      [
        `import { derive } from "typesugar";`,
        `import { Arbitrary } from "@typesugar/testing";`,
        `/** @derive(Arbitrary) */`,
        `export interface A { x: number; flag: boolean }`,
        `/** @derive(Arbitrary) */`,
        `export interface B { y: string; "weird-key"?: number }`,
      ].join("\n")
    );
    expect(diagnostics).toEqual([]);
    expect(duplicateTopLevelNames(code)).toEqual([]);
    const { exports } = run(code);
    const a1 = exports.arbitraryA(5);
    expect(a1).toEqual(exports.arbitraryA(5)); // seeded: deterministic
    expect(typeof a1.x).toBe("number");
    expect(typeof a1.flag).toBe("boolean");
    const b = exports.arbitraryB(3);
    expect(typeof b.y).toBe("string");
    expect(b.y.length).toBeGreaterThan(0);
    expect(exports.arbitraryBMany(4, 1)).toHaveLength(4);
    const optionals = exports.arbitraryBMany(200, 1).map((v: any) => typeof v["weird-key"]);
    expect(new Set(optionals)).toEqual(new Set(["number", "undefined"]));
  });
});

describe("@derive(Arbitrary) — generated values belong to the type", () => {
  /** Derive `name` from `source`, type-check the expansion, and generate 300 values. */
  const generate = (name: string, source: string): any[] => {
    const { code, diagnostics } = compile(
      [
        `import { derive } from "typesugar";`,
        `import { Arbitrary } from "@typesugar/testing";`,
        source,
      ].join("\n"),
      "/virtual/project/x.ts",
      {},
      { strict: true }
    );
    expect(diagnostics).toEqual([]);
    expect(strictErrors(code)).toEqual([]);
    const { exports } = run(code);
    return exports[`arbitrary${name}Many`](300, 0);
  };
  const seen = (values: unknown[]) => new Set(values);

  it("literals, unions, enums, null and bigint", () => {
    const values = generate(
      "Row",
      `export enum Level { Low, High = 5 }
       export enum Color { Red = "red", Blue = "blue" }
       /** @derive(Arbitrary) */
       export interface Row {
         role: "admin" | "user"; one: 1; neg: -2n; on: true; off: false; flag: boolean;
         level: Level; color: Color; single: Color.Red; nick: string | null; age?: number | null;
         big: bigint; mixed: string | number; nothing: undefined; any: unknown;
       }`
    );
    const of = (key: string) => seen(values.map((v) => v[key]));
    expect(of("role")).toEqual(new Set(["admin", "user"]));
    expect(of("one")).toEqual(new Set([1]));
    expect(of("neg")).toEqual(new Set([-2n]));
    expect(of("on")).toEqual(new Set([true]));
    expect(of("off")).toEqual(new Set([false]));
    expect(of("flag")).toEqual(new Set([true, false]));
    expect(of("level")).toEqual(new Set([0, 5]));
    expect(of("color")).toEqual(new Set(["red", "blue"]));
    expect(of("single")).toEqual(new Set(["red"]));
    const kinds = (key: string) =>
      seen(values.map((v) => (v[key] === null ? "null" : typeof v[key])));
    expect(kinds("nick")).toEqual(new Set(["string", "null"]));
    expect(kinds("age")).toEqual(new Set(["number", "null", "undefined"]));
    expect(kinds("big")).toEqual(new Set(["bigint"]));
    expect(kinds("mixed")).toEqual(new Set(["string", "number"]));
  });

  it("nested objects, arrays, tuples, records and library types", () => {
    const values = generate(
      "Order",
      `interface Item { sku: string; qty: number }
       type Tagged = Item & { tag: "t" };
       /** @derive(Arbitrary) */
       export interface Order {
         first: Item; items: Item[]; ro: readonly string[]; pair: [string, number?];
         rest: [boolean, ...number[]]; at: Date; counts: Record<string, number>;
         byKey: Record<"a" | "b", number>; tags: Set<string>; index: ReadonlyMap<string, Item>;
         both: Tagged; part: Partial<Item>; note?(): void;
       }`
    );
    const isItem = (x: any) => typeof x.sku === "string" && typeof x.qty === "number";
    for (const v of values) {
      expect(isItem(v.first) && v.items.every(isItem)).toBe(true);
      expect(v.ro.every((s: unknown) => typeof s === "string")).toBe(true);
      expect(typeof v.pair[0]).toBe("string");
      expect(["number", "undefined"]).toContain(typeof v.pair[1]);
      expect(typeof v.rest[0]).toBe("boolean");
      expect(v.rest.slice(1).every((n: unknown) => typeof n === "number")).toBe(true);
      expect(v.at instanceof Date && !Number.isNaN(v.at.getTime())).toBe(true);
      expect(Object.values(v.counts).every((n) => typeof n === "number")).toBe(true);
      expect(Object.keys(v.byKey)).toEqual(["a", "b"]);
      expect(v.tags).toBeInstanceOf(Set);
      expect(v.index instanceof Map && [...v.index.values()].every(isItem)).toBe(true);
      expect(isItem(v.both) && v.both.tag === "t").toBe(true);
      expect("note" in v).toBe(false);
    }
    expect(seen(values.map((v) => v.items.length)).size).toBeGreaterThan(3);
    expect(values.some((v) => Object.keys(v.counts).length > 0)).toBe(true);
    expect(values.some((v) => v.part.sku === undefined && v.part.qty !== undefined)).toBe(true);
  });

  it("discriminated unions and recursive types, with a bounded depth", () => {
    const trees = generate(
      "Tree",
      `/** @derive(Arbitrary) */
       export type Tree =
         | { kind: "leaf"; value: number }
         | { kind: "node"; left: Tree; right: Tree; extra: Tree | null };`
    );
    const depth = (t: any): number => {
      if (t.kind === "leaf") return typeof t.value === "number" ? 0 : NaN;
      expect(t.kind).toBe("node");
      return 1 + Math.max(depth(t.left), depth(t.right), t.extra === null ? 0 : depth(t.extra));
    };
    const depths = seen(trees.map(depth));
    expect(depths.has(0) && depths.has(2)).toBe(true);
    expect(Math.max(...(depths as Set<number>))).toBeLessThan(8);

    const lists = generate(
      "List",
      `/** @derive(Arbitrary) */
       export interface List { head: number; next?: List; children: List[] }`
    );
    expect(lists.some((l) => l.next?.next && l.children.length > 0)).toBe(true);

    const json = generate(
      "Json",
      `/** @derive(Arbitrary) */
       export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };`
    );
    for (const v of json) expect(JSON.parse(JSON.stringify(v))).toEqual(v);
    expect(json.some((v) => Array.isArray(v) && v.length > 0)).toBe(true);

    // Recursion that doesn't pass through the derived type.
    const wrapped = generate(
      "Box",
      `interface Inner { inner: Inner | null; kids?: Inner[]; n: number }
       /** @derive(Arbitrary) */
       export interface Box { value: Inner }`
    );
    expect(wrapped.every((v) => typeof v.value.n === "number")).toBe(true);
    expect(wrapped.some((v) => v.value.inner?.inner && v.value.inner.inner.inner === null)).toBe(
      true
    );
    expect(wrapped.some((v) => v.value.kids?.length > 0)).toBe(true);
  });

  it("emits a type used in many places once, however the types refer to each other", () => {
    // Inlined, each of these would be repeated along every path through the others.
    const count = 30;
    const names = Array.from({ length: count }, (_, i) => `N${i}`);
    const source = [
      `import { derive } from "typesugar";`,
      `import { Arbitrary } from "@typesugar/testing";`,
      ...names.map((n, i) => `interface ${n} { k: ${i}; l: E; r: E }`),
      `type E = { k: "leaf" } | ${names.join(" | ")};`,
      `/** @derive(Arbitrary) */`,
      `export interface Program { body: E[] }`,
    ].join("\n");
    const { code, diagnostics } = compile(source);
    expect(diagnostics).toEqual([]);
    expect(code.length).toBeLessThan(20_000);
    const programs = run(code).exports.arbitraryProgramMany(200, 0);
    const kinds = new Set(programs.flatMap((p: any) => p.body.map((e: any) => e.k)));
    expect(kinds.size).toBe(count + 1);
  });

  it("leaves out absent optional parts, and handles awkward keys", () => {
    const values = generate(
      "Odd",
      `/** @derive(Arbitrary) */
       export interface Odd {
         gone?: never; maybe?: number; tail: [string, number?, boolean?];
         "__proto__": { z: 1 }; 7: string;
         open: Record<string, string> & { id: number };
         named: { [key: string]: string | number | undefined; a?: number };
         byNumber: { [i: number]: Date };
         mixed: [a: 1, b?: 2, ...c: 3[]];
       }`
    );
    for (const v of values) {
      expect("gone" in v).toBe(false);
      if ("maybe" in v) expect(typeof v.maybe).toBe("number");
      expect(v.tail.map((x: unknown) => typeof x)).toEqual(
        ["string", "number", "boolean"].slice(0, v.tail.length)
      );
      expect(Object.getOwnPropertyDescriptor(v, "__proto__")?.value).toEqual({ z: 1 });
      expect(typeof v[7]).toBe("string");
      const { id, ...rest } = v.open;
      expect(typeof id).toBe("number");
      expect(Object.values(rest).every((x) => typeof x === "string")).toBe(true);
      if ("a" in v.named) expect(typeof v.named.a).toBe("number");
      expect(Object.keys(v.byNumber).every((k) => /^\d+$/.test(k))).toBe(true);
    }
    expect(seen(values.map((v) => v.tail.length))).toEqual(new Set([1, 2, 3]));
    expect(seen(values.map((v) => v.mixed.length)).size).toBeGreaterThan(3);
    expect(values.every((v) => /^1(,2(,3)*)?$/.test(v.mixed.join()))).toBe(true);
    expect(seen(values.map((v) => "maybe" in v))).toEqual(new Set([true, false]));
    expect(values.some((v) => Object.keys(v.byNumber).length > 0)).toBe(true);
  });

  it("two derives that refer to each other, and a class with public fields", () => {
    const values = generate(
      "Team",
      `/** @derive(Arbitrary) */
       export class Person { name: string = ""; team: Team | null = null }
       /** @derive(Arbitrary) */
       export interface Team { members: Person[] }`
    );
    const people = values.flatMap((t) => t.members);
    expect(people.length).toBeGreaterThan(0);
    expect(people.every((p) => typeof p.name === "string" && "team" in p)).toBe(true);
  });

  it.each([
    ["interface X { f: () => void }", /'X\.f'.*is a function/],
    ["interface X { a: { go(): void }[] }", /'X\.a\[\]\.go'.*is a function/],
    ["interface X<T> { a: T }", /'X': it is generic/],
    ['interface X { id: string & { readonly __brand: "Id" } }', /'X\.id'.*not a plain object type/],
    ["interface X { s: symbol }", /'X\.s': 'symbol' has no generator/],
    ["interface X { n: never }", /'X\.n': 'never' has no generator/],
    ["interface X { p: `a${string}` }", /'X\.p'.*has no generator/],
    ["class X { private n = 1 }", /'X\.n'|'X'.*private member/],
    ["interface X { o: { [k: `a${string}`]: number } }", /'X\.o'.*index signature/],
    [
      "interface X { g: Grow<string> }\ninterface Grow<T> { v: T; next?: Grow<T[]> }",
      /nested more than 200 types deep/,
    ],
    [
      "interface X { r: Rows<1> }\ntype Rows<T> = Rows<T[]>[]",
      /'X\.r.*nested more than 200 types deep/,
    ],
    ["interface X { next: X }", /every value contains another/],
    ["interface X { y: Y }\ninterface Y { y: Y }", /every value contains another/],
  ])("reports what it can't generate: %s", (declaration, message) => {
    const { diagnostics } = compile(
      [
        `import { derive } from "typesugar";`,
        `import { Arbitrary } from "@typesugar/testing";`,
        `/** @derive(Arbitrary) */`,
        `export ${declaration}`,
      ].join("\n")
    );
    expect(diagnostics.join("\n")).toMatch(message);
  });
});

describe("assertType<T>() — literal and primitive types (findings #10, #25)", () => {
  const src = (body: string) =>
    [
      `import { assertType } from "@typesugar/testing";`,
      `type Ev = { kind: "click" };`,
      `export function check(v: unknown) { ${body} }`,
    ].join("\n");

  it('literal-typed fields ({ tag: "x" }) compile and are checked by value', () => {
    const { code, diagnostics } = compile(src(`assertType<Ev & { tag: "x" }>(v);`));
    expect(diagnostics).toEqual([]);
    const { exports } = run(code);
    expect(() => exports.check({ kind: "click", tag: "x" })).not.toThrow();
    expect(() => exports.check({ kind: "click", tag: "y" })).toThrow(
      /Field 'tag': expected "x", got "y"/
    );
    expect(() => exports.check({ tag: "x" })).toThrow(/Field 'kind': missing/);
    expect(() => exports.check(null)).toThrow(/expected object, got null/);
  });

  it("primitive and literal-union types are accepted (assertType<number>(5) passes)", () => {
    const { code, diagnostics } = compile(
      [
        `import { assertType } from "@typesugar/testing";`,
        `export const num = (v: unknown) => assertType<number>(v);`,
        `export const dir = (v: unknown) => assertType<"up" | "down">(v, "direction");`,
        `export const arr = (v: unknown) => assertType<number[]>(v);`,
      ].join("\n")
    );
    expect(diagnostics).toEqual([]);
    const { exports } = run(code);
    expect(() => exports.num(5)).not.toThrow();
    expect(() => exports.num("5")).toThrow(/expected number, got "5"/);
    expect(() => exports.dir("up")).not.toThrow();
    expect(() => exports.dir("left")).toThrow(/direction: expected "up" \| "down"/);
    expect(() => exports.arr([1, 2])).not.toThrow();
    expect(() => exports.arr({})).toThrow(/expected array/);
  });
});

describe("@testCases — nested macros and awkward labels (finding #18)", () => {
  it("expands macros inside the body and runs each case", () => {
    const { code, diagnostics } = compile(
      [
        `import { testCases, assert } from "@typesugar/testing";`,
        `@testCases([{ a: 1 }, { a: 2 }])`,
        `function t(a: number) {`,
        `  assert(a === 1);`,
        `}`,
      ].join("\n")
    );
    expect(diagnostics).toEqual([]);
    const { tests } = run(code);
    expect(tests.map((t) => t.name)).toEqual(["t (case #1: a=1)", "t (case #2: a=2)"]);
    expect(() => tests[0].fn()).not.toThrow();
    // The nested assert() was expanded: the failure is the power-assert diagram.
    expect(() => tests[1].fn()).toThrow(/Power Assert Failed/);
  });

  it("case values with quotes, backslashes and line breaks give a valid test name", () => {
    const { code, diagnostics } = compile(
      [
        `import { testCases } from "@typesugar/testing";`,
        `@testCases([{ s: "say \\"hi\\"\\n", o: {`,
        `  k: 1,`,
        `} }])`,
        `function t(s: string, o: { k: number }) {`,
        `  if (s.length !== 9 || o.k !== 1) throw new Error("bad binding");`,
        `}`,
      ].join("\n")
    );
    expect(diagnostics).toEqual([]);
    const { tests } = run(code);
    expect(tests).toHaveLength(1);
    expect(tests[0].name).toBe('t (case #1: s="say \\"hi\\"\\n", o={ k: 1, })');
    expect(() => tests[0].fn()).not.toThrow();
  });
});

describe("assert() — evaluates each sub-expression once (finding #17)", () => {
  it("does not re-run side effects on failure, and still draws the diagram", () => {
    const { code, diagnostics } = compile(
      [
        `import { assert } from "@typesugar/testing";`,
        `export let n = 0;`,
        `export function go() { assert(n++ === 5); }`,
        `export function get() { return n; }`,
      ].join("\n")
    );
    expect(diagnostics).toEqual([]);
    const { exports } = run(code);
    let message = "";
    try {
      exports.go();
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/Power Assert Failed/);
    expect(message).toContain("assert(n++ === 5)");
    expect(message).toContain("false");
    expect(exports.get()).toBe(1);
  });

  // The diagram showed neither an erased read nor what it was read from.
  it("shows the values of erased @opaque reads", () => {
    const { code, diagnostics, checked } = compile(
      [
        `import "typesugar";`,
        `import { assert } from "@typesugar/testing";`,
        `import { Box } from "./box.js";`,
        `const b = Box(41);`,
        `const limit = { max: Box({ k: 7 }) };`,
        `const none = undefined as undefined | { b: Box<{ k: number }> };`,
        `const some = { b: Box({ k: 8 }) } as undefined | { b: Box<{ k: number }> };`,
        `export const fails = [`,
        `  () => assert(b.value === 42),`,
        `  () => assert(limit.max.value.k > 10 && b.value > 1),`,
        `  () => assert(Box(b.value + 1).value === 0),`,
        `  () => assert(none?.b.value.k === 1),`,
        `  () => assert(some?.b?.value.k === 1),`,
        `];`,
      ].join("\n"),
      "/virtual/project/x.test.ts",
      { "/virtual/project/box.ts": BOX }
    );
    expect(diagnostics).toEqual([]);
    const { exports } = run(code, {}, { "./box.js": { Box: () => expect.fail("Box is erased") } });
    const message = (i: number): string => {
      try {
        exports.fails[i]();
      } catch (e) {
        return (e as Error).message;
      }
      return "passed";
    };
    expect(message(0).match(/41/g)).toHaveLength(2);
    expect(message(0)).toContain("false");
    expect(message(1)).toContain('{"max":{"k":7}}');
    expect(message(1).match(/\b7\b(?!})/g)).toHaveLength(1);
    expect(message(2)).toContain("42");
    expect(message(3)).toContain("undefined");
    expect(message(4)).toMatch(/\b8\b(?!})/);
    // The checked text has the reads, in chains that are still whole.
    expect(checked).toContain("none?.b.value.k");
    expect(checked).toContain("some?.b?.value.k");
  });

  it("shows an erased @opaque read under `!`", () => {
    const { code, diagnostics } = compile(
      [
        `import "typesugar";`,
        `import { assert } from "@typesugar/testing";`,
        `import { Box } from "./box.js";`,
        `const b = Box(41 as number | undefined);`,
        `export const fails = () => assert(b.value! === 42);`,
      ].join("\n"),
      "/virtual/project/x.test.ts",
      { "/virtual/project/box.ts": BOX }
    );
    expect(diagnostics).toEqual([]);
    const { exports } = run(code, {}, { "./box.js": { Box: () => expect.fail("Box is erased") } });
    expect(diagramOf(messageOf(exports.fails))).toBe(
      [
        "  assert(b.value! === 42)",
        "         | |      |",
        "         41|      false",
        "           41",
        "",
      ].join("\n")
    );
  });

  it("keeps `this` for method calls, optional chains and short-circuiting intact", () => {
    const { code, diagnostics } = compile(
      [
        `import { assert } from "@typesugar/testing";`,
        `const box = { v: 2, get() { return this.v; } };`,
        `const maybe: { a?: { b: number } } = {};`,
        `let calls = 0;`,
        `const side = () => { calls++; return true; };`,
        `export function ok() { assert(box.get() === 2 && maybe.a?.b === undefined); }`,
        `export function shortCircuit() { assert(false && side()); }`,
        `export function getCalls() { return calls; }`,
      ].join("\n")
    );
    expect(diagnostics).toEqual([]);
    const { exports } = run(code);
    expect(() => exports.ok()).not.toThrow();
    expect(() => exports.shortCircuit()).toThrow(/Power Assert Failed/);
    expect(exports.getCalls()).toBe(0);
  });

  // Round-2 docs finding: the argument used to be instrumented BEFORE the
  // macros inside it expanded, so `summon<…>()` became `(vals[i] = summon)()`
  // and threw "summon() must be processed by the typesugar transformer" at
  // run time, and a receiver wrapped in `(vals[i] = xs)` lost the type that
  // extension / method-syntax rewriting needs. No diagnostic either way.
  it("expands summon, extend, typeclass method syntax and @extension calls inside the argument", () => {
    const { code, diagnostics } = compile(
      [
        `import { assert } from "@typesugar/testing";`,
        `import { summon, extend } from "typesugar";`,
        `/** @typeclass */`,
        `interface Show<A> { show(a: A): string }`,
        `/** @impl Show<number> */`,
        "const showNumber: Show<number> = { show: (n) => `#${n}` };",
        `/** @extension */`,
        `function twice(n: number): number { return n * 2; }`,
        `function showAll<A>(xs: A[], S: Show<A>): string { return xs.map((x) => S.show(x)).join(","); }`,
        `const xs = [1, 2];`,
        `const n = 3;`,
        `export function viaSummon() { assert(showAll(xs, summon<Show<number>>()) === "#1,#2"); }`,
        `export function viaExtend() { assert(extend(n).show() === "#3"); }`,
        `export function viaMethodSyntax() { assert(n.show() === "#3"); }`,
        `export function viaExtension() { assert(n.twice() === 6); }`,
        `export function failing() { assert(n.twice() === summon<Show<number>>().show(n).length); }`,
      ].join("\n")
    );
    expect(diagnostics).toEqual([]);
    expect(code).not.toMatch(/=\s*summon\)|=\s*extend\)/);
    const { exports } = run(code);
    expect(() => exports.viaSummon()).not.toThrow();
    expect(() => exports.viaExtend()).not.toThrow();
    expect(() => exports.viaMethodSyntax()).not.toThrow();
    expect(() => exports.viaExtension()).not.toThrow();
    // Still a power assertion: the diagram shows the user's source and the
    // values of the source sub-expressions the expansion kept (`n`, the
    // `.length` of the summoned instance's result). A call a macro rewrote
    // (`n.twice()` -> `twice(n)`) has no source column, so no value.
    let message = "";
    try {
      exports.failing();
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/Power Assert Failed/);
    expect(message).toContain("assert(n.twice() === summon<Show<number>>().show(n).length)");
    expect(message).toContain('"#3"');
    expect(message).toMatch(/\b3\s+2\b/);
    expect(message).toContain("false");
  });

  it("a typeclass operator inside the argument: the diagram shows the operands' values", () => {
    // The operator rewrite (`p === q` -> `eqP.equals(p, q)`) passes copies of
    // the operands, which have no source position; the diagram was empty
    // (`__powerAssertFail("p === q", [], ...)`). A copy is drawn at its
    // original's column.
    const cases = {
      // A derived companion from std's Eq: `P.Eq.equals(p, q)`.
      derived: [
        `import { assert } from "@typesugar/testing";`,
        `import "@typesugar/std/syntax/eq/ops";`,
        `import type { Eq } from "typesugar";`,
        `/** @derive(Eq) */`,
        `interface P { x: number }`,
      ],
      // An in-file instance, whose method is inlined: `p.x === q.x`.
      inlined: [
        `import { assert } from "@typesugar/testing";`,
        `/** @typeclass */`,
        `interface Same<A> {`,
        `  /** @op === */ same(a: A, b: A): boolean;`,
        `}`,
        `interface P { x: number }`,
        `/** @impl Same<P> */`,
        `const sameP: Same<P> = { same: (a, b) => a.x === b.x };`,
      ],
    };
    for (const [name, head] of Object.entries(cases)) {
      const { code, diagnostics } = compile(
        [
          ...head,
          `const p: P = { x: 1 }, q: P = { x: 2 };`,
          `export function go() { assert(p === q); }`,
          `export function ok() { assert(p === { x: 1 }); }`,
        ].join("\n"),
        // In the repo, so `@typesugar/std/syntax/eq/ops` resolves.
        `${process.cwd()}/__power_assert_operator_${name}__.test.ts`
      );
      expect(diagnostics, name).toEqual([]);
      expect(code, name).not.toMatch(/p === q;?\s*\)/);
      expect(code, name).not.toMatch(/__powerAssertFail\("p === q", \[\]/);
      const { exports } = run(code);
      expect(() => exports.ok(), name).not.toThrow();
      let message = "";
      try {
        exports.go();
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message, name).toMatch(/Power Assert Failed/);
      expect(message, name).toContain("assert(p === q)");
      expect(message, name).toMatch(/x.*1/);
      expect(message, name).toMatch(/x.*2/);
    }
  });

  it("supports await inside the assertion", async () => {
    const { code, diagnostics } = compile(
      [
        `import { assert } from "@typesugar/testing";`,
        `export async function go(x: number) { assert((await Promise.resolve(x)) === 1); }`,
      ].join("\n")
    );
    expect(diagnostics).toEqual([]);
    const { exports } = run(code);
    await expect(exports.go(1)).resolves.toBeUndefined();
    await expect(exports.go(2)).rejects.toThrow(/Power Assert Failed/);
  });
});

describe("assert() — code that must mean the same inside it", () => {
  it("a method called through `!` or parentheses keeps its `this`", () => {
    const { code, diagnostics } = compile(
      [
        `import { assert } from "@typesugar/testing";`,
        `class Box { v = 2; get?() { return this.v; } always() { return this.v; } }`,
        `const box = new Box();`,
        `const maybe: { b?: { c?: Box } } = { b: { c: box } };`,
        `const none: { b?: { c?: Box } } = {};`,
        `export function bang() { assert(box.get!() === 2); }`,
        `export function parens() { assert((box.always)() === 2); }`,
        `export function element() { assert(box["always"]!() === 2); }`,
        `export function chain() { assert(maybe.b?.c!.get!() === 2); }`,
        `export function brokenChain() { assert(none.b?.c!.always() === undefined); }`,
      ].join("\n")
    );
    expect(diagnostics).toEqual([]);
    const { exports } = run(code);
    for (const name of ["bang", "parens", "element", "chain", "brokenChain"]) {
      expect(() => exports[name](), name).not.toThrow();
    }
  });

  it("`#x in obj` is a brand check, not a value", () => {
    const { code, diagnostics } = compile(
      [
        `import { assert } from "@typesugar/testing";`,
        `export class P { #x = 1; static check(o: object) { assert(#x in o); } }`,
      ].join("\n")
    );
    expect(diagnostics).toEqual([]);
    const { P } = run(code).exports;
    expect(() => P.check(new P())).not.toThrow();
    expect(() => P.check({})).toThrow(/Power Assert Failed/);
  });

  it("`yield` stays in its generator; the failure has no diagram, and a warning says so", () => {
    const { code, diagnostics } = compile(
      [
        `import { assert } from "@typesugar/testing";`,
        `export function* gen(): Generator<string, void, number> {`,
        `  assert((yield "first") === 5);`,
        `  assert(1 > 2, yield* message());`,
        `}`,
        `function* message(): Generator<string, string, number> { yield "asked"; return "late"; }`,
        `export function nested() {`,
        `  assert([...(function* () { yield 1; })()].length === 1);`,
        `}`,
      ].join("\n")
    );
    expect(diagnostics).toEqual([
      expect.stringContaining("contains `yield`"),
      expect.stringContaining("contains `yield`"),
    ]);
    const { exports } = run(code);
    const passing = exports.gen();
    expect(passing.next().value).toBe("first");
    expect(passing.next(5).value).toBe("asked");
    expect(() => passing.next()).toThrow(/Power Assert Failed: late/);
    const failing = exports.gen();
    failing.next();
    expect(() => failing.next(4)).toThrow(/assert\(\(yield "first"\) === 5\)/);
    expect(() => exports.nested()).not.toThrow();
  });
});

describe("assert() — the diagram", () => {
  it("names values JSON can't, and cuts long ones", () => {
    const { code, diagnostics } = compile(
      [
        `import { assert } from "@typesugar/testing";`,
        `export function same(a: unknown) { assert(a === 1); }`,
      ].join("\n")
    );
    expect(diagnostics).toEqual([]);
    const { same } = run(code).exports;
    const shown = (v: unknown) => {
      const lines = messageOf(() => same(v)).split("\n");
      return lines.map((l) => l.replace(/^ {9}/, "").replace(/ *(false)?$/, "")).filter(Boolean);
    };
    const cycle: Record<string, unknown> = { a: 1 };
    cycle.self = cycle;
    const cases: Array<[unknown, string]> = [
      [NaN, "NaN"],
      [-Infinity, "-Infinity"],
      [-0, "-0"],
      [new Map([["k", new Set([1, 2])]]), 'Map(1) {"k" => Set(2) {1,2}}'],
      [new TypeError("boom\nbang"), "[TypeError: boom\\nbang]"],
      [Object.assign({ a: 1 }, { toJSON: () => ({ b: 2, toJSON: () => 3 }) }), '{"b":2,"toJSON"'],
      [{ a: undefined, b: 1n, c: [null] }, '{"a":undefined,"b":1n,"c":[null]}'],
      [cycle, '{"a":1,"self":[Circular]}'],
      [
        new (class Point {
          x = 1;
        })(),
        'Point {"x":1}',
      ],
      [new Date(0), '"1970-01-01T00:00:00.000Z"'],
      [Object.create(null), "{}"],
      [
        {
          get x() {
            throw new Error("no");
          },
        },
        "[object]",
      ],
    ];
    for (const [value, text] of cases) expect(shown(value).join("\n")).toContain(text);
    const long = messageOf(() => same(Array.from({ length: 5000 }, (_, i) => i)));
    expect(long.length).toBeLessThan(600);
    expect(long).toContain("… (length 5000)");
    expect(messageOf(() => same("x".repeat(5000)))).toContain("… (length 5000)");
  });

  it("draws each value at its own place, and each source line with its own values", () => {
    const { code, diagnostics } = compile(
      [
        `import { assert } from "@typesugar/testing";`,
        `const f = (n: number) => n * 2;`,
        `const xs = [1, 2];`,
        `export function call() { assert(f(3) === 7); }`,
        `export function method() { assert(xs.includes(xs[0] + 2)); }`,
        `export function lines() {`,
        `  assert(`,
        `    xs.length === 2 &&`,
        `      f(1) === 3`,
        `  );`,
        `}`,
        `export function tabs() {`,
        `\tassert(xs.length === 2 &&`,
        `\t\t\tf(1) === 3 &&`,
        `\t\t\t\tf(1) === 2);`,
        `}`,
      ].join("\n")
    );
    expect(diagnostics).toEqual([]);
    const { exports } = run(code);
    expect(diagramOf(messageOf(() => exports.call()))).toBe(
      ["  assert(f(3) === 7)", "         |    |", "         6    false", ""].join("\n")
    );
    expect(diagramOf(messageOf(() => exports.method()))).toBe(
      [
        "  assert(xs.includes(xs[0] + 2))",
        "         |  |        | |   |",
        "         |  |        | 1   3",
        "         [1,2]       [1,2]",
        "            false",
        "",
      ].join("\n")
    );
    expect(diagramOf(messageOf(() => exports.lines()))).toBe(
      [
        "  assert(xs.length === 2 &&",
        "         |  |      |     |",
        "         |  2      true  false",
        "         [1,2]",
        "    f(1) === 3)",
        "    |    |",
        "    2    false",
        "",
      ].join("\n")
    );
    expect(diagramOf(messageOf(() => exports.tabs()))).toContain(
      ["    f(1) === 3 &&", "    |    |     |", "    2    false false", "     f(1) === 2)"].join(
        "\n"
      )
    );
  });

  it("reads through a call the expansion rewrote", () => {
    // `xs.uniq()` becomes `uniq(xs)`, which has no source position, inside
    // nodes that keep theirs.
    const conditions = {
      property: "xs.uniq().length === 9",
      element: "xs.uniq()[1] === 9",
      method: "xs.uniq().indexOf(2) === 9",
      methodByName: 'xs.uniq()["indexOf"](2) === 9',
      callResult: "n.adder()(1) === 9",
      plus: "n.twice() + n.twice() === 9",
      conditional: "(n.twice() ? n.twice() : 0) === 9",
      condition: "n.twice() > 9 ? n.twice() : 0",
      nonNull: "xs.first()! === 9",
      nonNullProperty: "xs.uniq()!.length === 9",
      and: "n.twice() === 6 && xs.uniq().length === 9",
      not: "!n.twice()",
      optional: "xs.uniq()?.length === 9",
    };
    const { code, diagnostics } = compile(
      [
        `import { assert } from "@typesugar/testing";`,
        `/** @extension */`,
        `function uniq(xs: number[]): number[] { return [...new Set(xs)]; }`,
        `/** @extension */`,
        `function first(xs: number[]): number | undefined { return xs[0]; }`,
        `/** @extension */`,
        `function twice(n: number): number { return n * 2; }`,
        `/** @extension */`,
        `function adder(n: number): (m: number) => number { return (m) => n + m; }`,
        `const xs = [1, 2, 2];`,
        `const n = 3;`,
        ...Object.entries(conditions).map(
          ([name, condition]) => `export function ${name}() { assert(${condition}); }`
        ),
      ].join("\n")
    );
    expect(diagnostics).toEqual([]);
    const { exports } = run(code);
    const diagrams = Object.keys(conditions).map((name) => diagramOf(messageOf(exports[name])));
    expect(diagrams.join("\n")).toMatchInlineSnapshot(`
      "  assert(xs.uniq().length === 9)
               |         |      |
               |         2      false
               [1,2,2]

        assert(xs.uniq()[1] === 9)
               |        |   |
               |        2   false
               [1,2,2]

        assert(xs.uniq().indexOf(2) === 9)
               |         |          |
               |         1          false
               [1,2,2]

        assert(xs.uniq()["indexOf"](2) === 9)
               |        |              |
               |        1              false
               [1,2,2]

        assert(n.adder()(1) === 9)
               |            |
               4            false
               3

        assert(n.twice() + n.twice() === 9)
               |         | |         |
               3         | 3         false
                         12

        assert((n.twice() ? n.twice() : 0) === 9)
               ||         | |              |
               6|         6 3              false
                3

        assert(n.twice() > 9 ? n.twice() : 0)
               |         |   |
               3         |   0
                         false

        assert(xs.first()! === 9)
               |           |
               |           false
               [1,2,2]

        assert(xs.uniq()!.length === 9)
               |          |      |
               |          2      false
               [1,2,2]

        assert(n.twice() === 6 && xs.uniq().length === 9)
               |         |     |  |         |      |
               3         |     |  |         2      false
                         true  false
                                  [1,2,2]

        assert(!n.twice())
               ||
               |3
               false

        assert(xs.uniq()?.length === 9)
               |          |      |
               |          2      false
               [1,2,2]
      "
    `);
  });

  it("shows an operand the expansion reads in a branch that ran, whichever it was", () => {
    // The instance's body is inlined, so `p` and `q` are each read more than once.
    const bodies = {
      conditional: "strict ? a.x === b.x : a.y === b.y",
      or: "(strict && a.x === b.x) || a.y === b.y",
      both: "(!strict && a.x === b.x) && a.y === b.y",
    };
    for (const [name, body] of Object.entries(bodies)) {
      const { code, diagnostics } = compile(
        [
          `import { assert } from "@typesugar/testing";`,
          `/** @typeclass */`,
          `interface Same<A> {`,
          `  /** @op === */ same(a: A, b: A): boolean;`,
          `}`,
          `interface P { x: number; y: number }`,
          `const strict = false;`,
          `/** @impl Same<P> */`,
          `const sameP: Same<P> = { same: (a, b) => ${body} };`,
          `const p: P = { x: 1, y: 1 }, q: P = { x: 1, y: 2 };`,
          `export function go() { assert(p === q); }`,
        ].join("\n")
      );
      expect(diagnostics, name).toEqual([]);
      expect(diagramOf(messageOf(run(code).exports.go)), name).toBe(
        [
          "  assert(p === q)",
          "         |     |",
          '         {"x":1,"y":1}',
          '               {"x":1,"y":2}',
          "",
        ].join("\n")
      );
    }
  });

  it("does not show a value at parentheses the expansion added", () => {
    const { code, diagnostics } = compile(
      [
        `import { assert } from "@typesugar/testing";`,
        `import { Some } from "@typesugar/fp";`,
        `const n = 3;`,
        `export function go() { assert(-Some(n + 1) === 9); }`,
      ].join("\n"),
      // In the repo, so `@typesugar/fp` resolves.
      `${process.cwd()}/__power_assert_parentheses__.test.ts`
    );
    expect(diagnostics).toEqual([]);
    expect(diagramOf(messageOf(run(code).exports.go))).toBe(
      [
        "  assert(-Some(n + 1) === 9)",
        "         ||    | |    |",
        "         |4    3 4    false",
        "         -4",
        "",
      ].join("\n")
    );
  });

  it("shows the value of `(…)!` when the operand is not a plain read", async () => {
    const { code, diagnostics } = compile(
      [
        `import { assert } from "@typesugar/testing";`,
        `const load = async () => ({ ok: false });`,
        `export async function go() { assert((await load())!.ok); }`,
      ].join("\n")
    );
    expect(diagnostics).toEqual([]);
    await expect(run(code).exports.go()).rejects.toThrow('{"ok":false}');
  });

  it("literals and narrowing under `!` keep their types", () => {
    const { code, diagnostics } = compile(
      [
        `import { assert } from "@typesugar/testing";`,
        `const us = [{ id: 1, name: "a" }];`,
        `const pick = (o: { kind: "a" | "b" }): { ok: boolean } | undefined => ({ ok: o.kind === "a" });`,
        `assert(us.find((u) => u.id === 1)!.name === "a");`,
        `assert(pick({ kind: "a" })!.ok);`,
        `assert(pick(us.length > 0 ? { kind: "a" } : { kind: "b" })!.ok);`,
        `const x: { b: string | null } = { b: "b" };`,
        `const same = (v: boolean): boolean | undefined => v;`,
        `assert(same(x.b !== null && x.b.length > 0)!);`,
        `assert((x.b ? x.b.length : undefined)! > 0);`,
        `assert(us[x.b !== null ? x.b.length - 1 : 0]!.id === 1);`,
      ].join("\n")
    );
    expect(diagnostics).toEqual([]);
    expect(strictErrors(code)).toEqual([]);
    run(code);
  });

  it("the failing call maps to the assertion's own line, and is the top stack frame", () => {
    const source = [
      `import { assert } from "@typesugar/testing";`,
      `const a = 1;`,
      `assert(a === 1);`,
      `const b = 2;`,
      `export function go() {`,
      `  assert(b === 3);`,
      `}`,
    ].join("\n");
    const { code, mapper } = transformCode(source, { fileName: "/virtual/project/x.test.ts" });
    const lines = [...code.matchAll(/__powerAssertFail\(/g)].map((call) => {
      const original = mapper.toOriginal(call.index);
      return original === null ? null : source.slice(0, original).split("\n").length;
    });
    expect(lines).toEqual([3, 6]);

    let stack = "";
    try {
      run(code).exports.go();
    } catch (e) {
      stack = (e as Error).stack!;
    }
    expect(stack.slice(stack.indexOf("\n    at "))).not.toContain("__powerAssertFail");
  });
});

describe("typeAssert<T>() — a condition that doesn't hold fails the build", () => {
  it("reports false and non-boolean conditions, and accepts true", () => {
    const { diagnostics } = compile(
      [
        `import { typeAssert } from "@typesugar/testing";`,
        `type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;`,
        `typeAssert<Same<1, 1>>();`,
        `typeAssert<Same<1, 2>>();`,
        `typeAssert<never>();`,
      ].join("\n")
    );
    expect(diagnostics).toEqual([
      expect.stringContaining("typeAssert<Same<1, 2>> resolved to false"),
      expect.stringContaining("typeAssert<never> resolved to never"),
    ]);
  });

  it("names the resolved type when the type argument was generated", () => {
    const ctx = createMacroTestContext(
      `type Differ = 1 extends 2 ? true : false;\ntypeAssert<Differ>();`
    );
    const call = (ctx.sourceFile.statements[1] as ts.ExpressionStatement)
      .expression as ts.CallExpression;
    const typeArg = ts.setOriginalNode(
      ts.factory.createTypeReferenceNode("Differ"),
      call.typeArguments![0]
    );
    const generated = ts.factory.updateCallExpression(call, call.expression, [typeArg], []);
    const errors: string[] = [];
    const reportError = (_: ts.Node, message: string) => void errors.push(message);
    typeAssertMacro.expand({ ...ctx, reportError }, generated, []);
    expect(errors).toEqual(["Type assertion failed: typeAssert<false> resolved to false"]);
  });
});

describe("staticAssert() imported from @typesugar/testing", () => {
  it("fails the build on a false condition and leaves nothing behind on a true one", () => {
    const { code, diagnostics } = compile(
      [
        `import { staticAssert } from "@typesugar/testing";`,
        `staticAssert(1 + 1 === 2, "holds");`,
        `staticAssert(1 + 1 === 3, "does not hold");`,
      ].join("\n")
    );
    expect(diagnostics).toEqual([expect.stringContaining("does not hold")]);
    expect(code).not.toContain("staticAssert(");
  });
});

describe("assertSnapshot() — stable snapshot key (finding #13)", () => {
  it("uses a project-relative path and no line number", () => {
    const fileName = `${process.cwd()}/some/dir/snap.test.ts`;
    const { code, diagnostics } = compile(
      [
        `import { assertSnapshot } from "@typesugar/testing";`,
        `export function go(v: number) { assertSnapshot(v + 1); }`,
      ].join("\n"),
      fileName
    );
    expect(diagnostics).toEqual([]);
    const labels: string[] = [];
    const fakeExpect = (value: unknown) => ({
      toMatchSnapshot: (label: string) => labels.push(`${label}=${value}`),
    });
    const { exports } = run(code, { expect: fakeExpect });
    exports.go(1);
    expect(labels).toEqual(["some/dir/snap.test.ts — v + 1=2"]);
  });
});

describe("forAll() — executes", () => {
  it("runs the property for each generated value and reports the failing input", () => {
    const { code, diagnostics } = compile(
      [
        `import { forAll } from "@typesugar/testing";`,
        `export const seen: number[] = [];`,
        `export function ok() { forAll((i: number) => i, 3, (v: number) => { seen.push(v); }); }`,
        `export function bad() { forAll((i: number) => i, (v: number) => { if (v === 2) throw new Error("two"); }); }`,
      ].join("\n")
    );
    expect(diagnostics).toEqual([]);
    const { exports } = run(code);
    exports.ok();
    expect(exports.seen).toEqual([0, 1, 2]);
    expect(() => exports.bad()).toThrow(
      /Property failed after 3 tests\.\nFailing input: 2\nError: two/
    );
  });
});

describe("forAll() — the transformed file type-checks", () => {
  it("unannotated generator and property parameters stay typed (check --strict)", () => {
    const { code, diagnostics } = compile(
      [
        `import { forAll } from "@typesugar/testing";`,
        `export const seen: number[] = [];`,
        `export function ok() { forAll((seed) => ({ n: seed }), 3, (value) => { seen.push(value.n); }); }`,
      ].join("\n")
    );
    expect(diagnostics).toEqual([]);
    expect(strictErrors(code)).toEqual([]);
    const { exports } = run(code);
    exports.ok();
    expect(exports.seen).toEqual([0, 1, 2]);
  });
});

describe("createMockFn — Vitest/Jest precedence (finding #25)", () => {
  it("the latest persistent stub wins, and *Once stubs share one ordered queue", () => {
    const fn = createMockFn<() => number>();
    fn.mockImplementation(() => 1);
    fn.mockReturnValue(2); // later persistent stub replaces the implementation
    expect(fn()).toBe(2);
    fn.mockReturnValue(3);
    fn.mockImplementation(() => 4); // ...and vice versa
    expect(fn()).toBe(4);

    fn.mockImplementationOnce(() => 10);
    fn.mockReturnValueOnce(11);
    fn.mockImplementationOnce(() => 12);
    expect([fn(), fn(), fn(), fn()]).toEqual([10, 11, 12, 4]);

    fn.mockClear();
    expect(fn.calls).toEqual([]);
    expect(fn()).toBe(4); // mockClear keeps the implementation
    fn.mockReset();
    expect(fn()).toBeUndefined();
  });
});
