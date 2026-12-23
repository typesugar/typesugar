/**
 * What an `= implicit()` parameter is filled with: the instance for the type
 * the checker gives the call, or an error at the call. Each case runs the
 * emitted JavaScript.
 */

import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import { transformCode } from "@typesugar/transformer-core";

const ROOT = "/virtual-implicit";

type Files = Record<string, string>;

const SHOW = `export interface Show<A> { show(a: A): string }
`;
const HEAD = `import { implicit } from "typesugar";
import type { Show } from "./show";
/** @impl Show<number> */
export const showNumber: Show<number> = { show: (a) => "num:" + a };
/** @impl Show<string> */
export const showString: Show<string> = { show: (a) => "str:" + a };
`;

/** Transform every file in one program; errors per file, and the emitted code. */
function transform(files: Files) {
  const sources: Files = { "show.ts": SHOW, ...files };
  const text: Files = {};
  for (const [name, code] of Object.entries(sources)) text[`${ROOT}/${name}`] = code;
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
  };
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (f, lv, ...rest) =>
    text[f] !== undefined ? ts.createSourceFile(f, text[f], lv, true) : read(f, lv, ...rest);
  host.fileExists = (f) => text[f] !== undefined || ts.sys.fileExists(f);
  host.readFile = (f) => text[f] ?? ts.sys.readFile(f);
  host.directoryExists = (d) => d === ROOT || ts.sys.directoryExists(d);
  const program = ts.createProgram(Object.keys(text), options, host);
  const code: Files = {};
  const errors: string[] = [];
  for (const name of Object.keys(sources)) {
    const result = transformCode(sources[name], { fileName: `${ROOT}/${name}`, program });
    code[name] = result.code;
    for (const d of result.diagnostics) if (d.severity === "error") errors.push(d.message);
  }
  return { code, errors };
}

/** Run `main.ts`; a package import gets `implicit()` as it is without the transformer. */
function run(code: Files): Record<string, unknown> {
  const loaded = new Map<string, Record<string, unknown>>();
  const load = (name: string): Record<string, unknown> => {
    const hit = loaded.get(name);
    if (hit) return hit;
    const js = ts.transpileModule(code[name], {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const mod = { exports: {} as Record<string, unknown> };
    loaded.set(name, mod.exports);
    const require = (spec: string) =>
      spec.startsWith("./")
        ? load(`${spec.slice(2)}.ts`)
        : {
            implicit: () => {
              throw new Error("implicit() was not filled in");
            },
          };
    new Function("module", "exports", "require", js)(mod, mod.exports, require);
    return mod.exports;
  };
  return load("main.ts");
}

function results(main: string, files: Files = {}): unknown {
  const t = transform({ ...files, "main.ts": main });
  expect(t.errors).toEqual([]);
  return run(t.code).r;
}

describe("= implicit(): the type comes from the call, through the checker", () => {
  it("a callback's return type", () => {
    const r = results(`${HEAD}
interface User { name: string; age: number }
function by<V>(get: (u: User) => V, S: Show<V> = implicit()): (u: User) => string {
  return (u) => S.show(get(u));
}
const al: User = { name: "Al", age: 7 };
const age = (u: User) => u.age;
export const r = [by((u) => u.age)(al), by((u: User) => u.name)(al), by(age)(al), by<number>(age)(al)];
`);
    expect(r).toEqual(["num:7", "str:Al", "num:7", "num:7"]);
  });

  it("an object's property, a Map's key, an element of a readonly array", () => {
    const r = results(`${HEAD}
function prop<A>(o: { v: A }, S: Show<A> = implicit()): string { return S.show(o.v); }
function keys<A, B>(m: Map<A, B>, S: Show<A> = implicit()): string {
  return [...m.keys()].map((k) => S.show(k)).join();
}
function first<A>(xs: readonly A[], S: Show<A> = implicit()): string { return S.show(xs[0]); }
export const r = [prop({ v: 1 }), keys(new Map([["k", 2]])), first([3, 4])];
`);
    expect(r).toEqual(["num:1", "str:k", "num:3"]);
  });

  it("the type the result is assigned to", () => {
    const r = results(`${HEAD}
function shower<A>(S: Show<A> = implicit()): (a: A) => string { return (a) => S.show(a); }
const s: (a: string) => string = shower();
export const r = s("x");
`);
    expect(r).toBe("str:x");
  });

  it("a typeclass applied to a type built from the type parameter", () => {
    const r = results(`${HEAD}
/** @impl Show<number[]> */
export const showNumbers: Show<number[]> = { show: (a) => "nums:" + a.length };
type ShowList<T> = Show<T[]>;
function one<A>(a: A, S: Show<A[]> = implicit()): string { return S.show([a]); }
function alias<A>(a: A, S: ShowList<A> = implicit()): string { return S.show([a, a]); }
export const r = [one(1), alias(1)];
`);
    expect(r).toEqual(["nums:1", "nums:2"]);
  });

  it("a typeclass reached through a namespace import", () => {
    const r = results(`${HEAD}import type * as T from "./show";
function f<A>(a: A, S: T.Show<A> = implicit()): string { return S.show(a); }
export const r = f(1);
`);
    expect(r).toBe("num:1");
  });

  it("the arguments of f.call(self, …)", () => {
    const r = results(`${HEAD}
function first<A>(this: unknown, xs: readonly A[], S: Show<A> = implicit()): string {
  return S.show(xs[0]);
}
const xs: number[] = [5];
export const r = first.call(null, xs);
`);
    expect(r).toBe("num:5");
  });
});

describe("= implicit(): an enclosing function's instance is passed on for the same type only", () => {
  it("two functions that both call their type parameter A", () => {
    const r = results(`${HEAD}
const loud: Show<string> = { show: (a) => a.toUpperCase() };
function inner<A>(o: { v: A }, S: Show<A> = implicit()): string { return S.show(o.v); }
function outer<A>(a: A, S: Show<A> = implicit()): string {
  return S.show(a) + " " + inner({ v: 42 }) + " " + inner({ v: a });
}
export const r = outer("x", loud);
`);
    expect(r).toBe("X num:42 X");
  });

  it("through a type built from the type parameter", () => {
    const r = results(`${HEAD}
const count: Show<string[]> = { show: (a) => "n:" + a.length };
function inner<B>(xs: B[], S: Show<B[]> = implicit()): string { return S.show(xs); }
function outer<A>(xs: A[], S: Show<A[]> = implicit()): string { return inner(xs); }
export const r = outer(["x"], count);
`);
    expect(r).toBe("n:1");
  });
});

describe("= implicit(): an instance is never chosen by its type's name", () => {
  it("another module's type of the same name", () => {
    const t = transform({
      "a.ts": `export class Point { constructor(public x: number, readonly at = () => 0) {} }`,
      "b.ts": `import type { Show } from "./show";
export class Point { constructor(public label: string) {} }
/** @impl Show<Point> */
export const showPoint: Show<Point> = { show: (p) => "b:" + p.label };
`,
      "main.ts": `${HEAD}import { Point } from "./a";
import "./b";
function f<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
export const r = f(new Point(1));
`,
    });
    expect(t.errors.join("\n")).toContain("No instance found for `Show<Point>`");
  });

  it("an outer type that the call's local type shadows", () => {
    const t = transform({
      "main.ts": `import { implicit } from "typesugar";
import type { Eq } from "@typesugar/std";
interface P { x: number }
function same<A>(a: A, b: A, E: Eq<A> = implicit()): boolean { return E.equals(a, b); }
function local(): boolean {
  interface P { y: number }
  const a: P = { y: 1 }, b: P = { y: 2 };
  return same(a, b);
}
export const r = local();
export const outer: P = { x: 1 };
`,
    });
    expect(t.errors).toEqual([]);
    expect(run(t.code).r).toBe(false);
  });
});

describe("= implicit(): which arguments a call passes", () => {
  it("a spread tuple fills as many parameters as it has elements", () => {
    const r = results(`${HEAD}
function two<A>(a: A, b: A, S: Show<A> = implicit()): string {
  let out = "";
  for (const x of [a, b]) out += S.show(x);
  return out;
}
const pair: [number, number] = [1, 2];
export const r = two(...pair);
`);
    expect(r).toBe("num:1num:2");
  });

  it("a spread tuple that already passes the instance", () => {
    const r = results(`${HEAD}
const mine: Show<number> = { show: (a) => "mine:" + a };
function f<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
const args: [number, Show<number>] = [1, mine];
export const r = f(...args);
`);
    expect(r).toBe("mine:1");
  });

  it("a spread of unknown length is an error", () => {
    const t = transform({
      "main.ts": `${HEAD}
function f(a: number, b?: number, S: Show<number> = implicit()): string { return S.show(a); }
const args: [number, number?] = [1];
export const r = f(...args);
`,
    });
    expect(t.errors.join("\n")).toContain("the implicit parameter 'S' can't be filled");
  });
});

describe("= implicit(): which function is implicit", () => {
  it("a renamed or namespace import is", () => {
    const r = results(`${HEAD}import { implicit as given } from "typesugar";
import * as sugar from "typesugar";
function f<A>(a: A, S: Show<A> = given()): string { return S.show(a); }
function g<A>(a: A, S: Show<A> = sugar.implicit()): string { return S.show(a); }
function outer<A>(a: A, S: Show<A> = given()): string { return f(a); }
export const r = [f(1), g(2), outer(3), outer(4, { show: (a) => "mine:" + a })];
`);
    expect(r).toEqual(["num:1", "num:2", "num:3", "mine:4"]);
  });

  it("a function of the file's own with that name isn't", () => {
    const r = results(`import type { Show } from "./show";
/** @impl Show<number> */
export const showNumber: Show<number> = { show: (a) => "num:" + a };
function implicit(): Show<unknown> { return { show: () => "own" }; }
function f<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
export const r = f(1);
`);
    expect(r).toBe("own");
  });
});

describe("= implicit(): a parameter no instance can be found for", () => {
  it("is an error at the call when its type isn't a typeclass applied to a type", () => {
    const t = transform({
      "main.ts": `${HEAD}
function f(a: number, log: { write(s: string): void } = implicit()): void { log.write("" + a); }
export const r = () => f(1);
`,
    });
    expect(t.errors.join("\n")).toContain("the parameter 'log' can't be filled");
  });
});
