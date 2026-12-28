/**
 * A function or method body is inlined, or specialized, by copying its source,
 * and the copy is never expanded. So a body with something the transformer
 * rewrites (a labeled block, a macro call, an extension or `@opaque` method, an
 * operator on a type with an instance, a call that leaves `= implicit()` to be
 * filled in) is called instead. Copied, `requires: { n > 0; }` checked nothing,
 * `k.twice()` was "not a function" and `p === q` compared references.
 */
import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import { transformCode } from "../src/pipeline.js";
import { defineExpressionMacro, globalRegistry } from "@typesugar/core";
import "@typesugar/macros";
import "@typesugar/contracts/macros";
import * as contractsRuntime from "@typesugar/contracts";
import * as optionRuntime from "@typesugar/fp/data/option";
import * as std from "@typesugar/std";
import { run, transformAll, transformErrors, type Files } from "./external-types-harness.js";

const HEAD = `import "@typesugar/contracts/syntax";
import "@typesugar/std/syntax/eq/ops";
import { implicit, comptime, comptime as ct, forward } from "typesugar";
import * as TS from "typesugar";
import { type Eq } from "@typesugar/std";
import { type Option } from "@typesugar/fp";
`;

/** The transformed code, what its `run()` returns (or the name of what it throws), and the warnings. */
function check(body: string) {
  const { code, diagnostics } = transformCode(HEAD + body, { fileName: "inline-unexpanded.ts" });
  expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  const js = ts.transpileModule(code, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const modules: Record<string, unknown> = {
    "@typesugar/contracts": contractsRuntime,
    "@typesugar/fp/data/option": optionRuntime,
    "@typesugar/std": std,
  };
  const req = (spec: string): unknown => modules[spec] ?? {};
  let result: unknown;
  try {
    result = new Function("require", "exports", `${js}\n;return run();`)(req, {});
  } catch (error) {
    result = (error as Error).constructor.name;
  }
  return { code, result, warnings: diagnostics.map((d) => d.message) };
}

const CODEC = `interface Codec<T> { enc(x: T): number }\n`;
const SIZE = `/** @typeclass */
interface Size<A> { size(a: A): number }
/** @impl Size<string> */
const sizeString: Size<string> = { size: (s: string): number => s.length };
/** @extension */
function twice(n: number): number { return n * 2; }
`;

const POINT = `interface P { x: number }
/** @impl Eq<P> */
const eqP: Eq<P> = { equals: (a: P, b: P): boolean => a.x === b.x, notEquals: (a: P, b: P): boolean => a.x !== b.x };
/** @typeclass */
interface Neg<A> {
  /** @op - */
  negate(a: A): A;
}
/** @impl Neg<P> */
const negP: Neg<P> = { negate: (a: P): P => ({ x: 0 - a.x }) };
`;

/** A typeclass's method on data whose type allows any member. */
const ROW = `import "@typesugar/std/syntax/eq";
interface Row { id: number; [more: string]: any }
/** @impl Eq<Row> */
const eqRow: Eq<Row> = { equals: (a: Row, b: Row): boolean => a.id === b.id, notEquals: (a: Row, b: Row): boolean => a.id !== b.id };
`;

describe("a method with syntax the transformer rewrites is not inlined", () => {
  it.each([
    [
      "a constant of a generic interface",
      `${CODEC}const codec: Codec<number> = { enc(n: number): number { requires: { n > 0; } return n / 2; } };
       function run() { return codec.enc(-5); }`,
      "PreconditionError",
    ],
    [
      "a Record",
      `const api: Record<string, (n: number) => number> = { half(n: number) { requires: { n > 0; } return n / 2; } };
       function run() { return api.half(-5); }`,
      "PreconditionError",
    ],
    [
      "a function a Record names",
      `function half(n: number): number { requires: { n > 0; } return n / 2; }
       const api: Record<string, (n: number) => number> = { half };
       function run() { return api.half(-5); }`,
      "PreconditionError",
    ],
    [
      "a Readonly interface",
      `interface Api { half(n: number): number }
       const api: Readonly<Api> = { half(n: number): number { requires: { n > 0; } return n / 2; } };
       function run() { return api.half(-5); }`,
      "PreconditionError",
    ],
    [
      "an ensures: block",
      `${CODEC}const codec: Codec<number> = { enc(n: number): number { ensures: { result > 0; } return n / 2; } };
       function run() { return codec.enc(-5); }`,
      "PostconditionError",
    ],
    [
      "a typeclass instance",
      `${SIZE}/** @impl Size<number> */
       const sizeNumber: Size<number> = { size(n: number): number { requires: { n > 0; } return n; } };
       function run() { return sizeNumber.size(-5); }`,
      "PreconditionError",
    ],
    [
      "a typeclass instance found by implicit()",
      `${SIZE}/** @impl Size<number> */
       const sizeNumber: Size<number> = { size(n: number): number { requires: { n > 0; } return n; } };
       function sizeOf<A>(a: A, S: Size<A> = implicit()): number { return S.size(a) + 1; }
       function run() { return sizeOf(-5); }`,
      "PreconditionError",
    ],
    [
      "an extension method",
      `${SIZE}const codec: Codec<number> = { enc(n: number): number { return n.twice() + 1; } };
       ${CODEC}function run() { return codec.enc(5); }`,
      11,
    ],
    [
      "an extension method the type declares (a `declare global` stub)",
      `${CODEC}import { clamp } from "@typesugar/std";
       const codec: Codec<number> = { enc: (n: number): number => n.clamp(0, 3) };
       function run() { return codec.enc(5); }`,
      3,
    ],
    [
      "a method of an @opaque type",
      `${CODEC}const codec: Codec<Option<number>> = { enc: (o: Option<number>): number => o.getOrElse(() => 7) };
       function run() { return codec.enc(null as unknown as Option<number>); }`,
      7,
    ],
    [
      "an operator",
      `${POINT}interface Rule<T> { holds(x: T): boolean }
       const isOrigin: Rule<P> = { holds: (p: P) => p === ({ x: 0 } as P) };
       function run() { return isOrigin.holds({ x: 0 }); }`,
      true,
    ],
    [
      "a unary operator",
      `${POINT}${CODEC}const codec: Codec<P> = { enc: (p: P): number => (-p as unknown as P).x };
       function run() { return codec.enc({ x: 3 }); }`,
      -3,
    ],
    [
      "an operator in a typeclass instance",
      `${POINT}interface W { p: P }
       /** @impl Eq<W> */
       const eqW: Eq<W> = { equals: (a: W, b: W): boolean => a.p === b.p, notEquals: (a: W, b: W): boolean => a.p !== b.p };
       const w = (): W => ({ p: { x: 1 } });
       function run() { return w() === w(); }`,
      true,
    ],
    [
      "a macro under another name",
      `${CODEC}const codec: Codec<number> = { enc: (n: number): number => n + ct(() => 1 + 2) };
       function run() { return codec.enc(4); }`,
      7,
    ],
    [
      "a macro through a namespace",
      `${CODEC}const codec: Codec<number> = { enc: (n: number): number => n + TS.comptime(() => 1 + 2) };
       function run() { return codec.enc(4); }`,
      7,
    ],
    [
      "a macro through a namespace import of the module that declares it",
      `${CODEC}import * as RT from "@typesugar/macros/runtime";
       const codec: Codec<number> = { enc: (n: number): number => n + RT.comptime(() => 1 + 2) };
       function run() { return codec.enc(4); }`,
      7,
    ],
    [
      "a macro that is a member of an imported object, under another name",
      `import { config as settings } from "@typesugar/core";
       ${CODEC}const codec: Codec<number> = { enc: (n: number): number => n + settings.when("no.such.setting", 1, 2) };
       function run() { return codec.enc(4); }`,
      6,
    ],
    [
      "a call through .call() that leaves out an = implicit() argument",
      `${SIZE}${CODEC}function sizeOf<A>(a: A, S: Size<A> = implicit()): number { return S.size(a); }
       const codec: Codec<string> = { enc: (s: string): number => sizeOf.call(null, s) };
       function run() { return codec.enc("abc"); }`,
      3,
    ],
    [
      "a typeclass's method, on a type with an index signature",
      `${ROW}${CODEC}const codec: Codec<Row> = { enc: (r: Row): number => (r.equals(r) ? 1 : 0) };
       function run() { return codec.enc({ id: 1 }); }`,
      1,
    ],
    [
      "a typeclass's method, on a type with an index signature for some names",
      `${ROW.replace("more: string", "more: `equal${string}`")}${CODEC}
       const codec: Codec<Row> = { enc: (r: Row): number => (r.equals(r) ? 1 : 0) };
       function run() { return codec.enc({ id: 1 }); }`,
      1,
    ],
    [
      "a macro that a tag names",
      `import { tailrec } from "typesugar";
       ${CODEC}const codec: Codec<number> = { enc: (n: number): number => {
         /** @tailrec */
         function count(k: number, acc: number): number { return k === 0 ? acc : count(k - 1, acc + 1); }
         return count(n, 0);
       } };
       function run() { return codec.enc(200_000); }`,
      200_000,
    ],
    [
      "a macro in a class's extends clause",
      `${CODEC}const mk = (n: number) => class { n = n; };
       const codec: Codec<number> = { enc: (n: number): number => {
         class K extends mk(comptime(() => 1 + 2)) {}
         return new K().n + n;
       } };
       function run() { return codec.enc(4); }`,
      7,
    ],
    [
      "a call that leaves out an = implicit() argument",
      `${SIZE}${CODEC}function sizeOf<A>(a: A, S: Size<A> = implicit()): number { return S.size(a); }
       const codec: Codec<string> = { enc: (s: string): number => sizeOf(s) };
       function run() { return codec.enc("abc"); }`,
      3,
    ],
  ])("%s", (_name, body, expected) => {
    expect(check(body).result).toBe(expected);
  });

  it("a macro that is a member of an object of the project's own", () => {
    globalRegistry.register(
      defineExpressionMacro({
        name: "kit.now",
        module: "@typesugar/transformer",
        expand: (ctx) => ctx.factory.createNumericLiteral(7),
      })
    );
    const t = transformAll({
      "kit.ts": `export const kit = { now: (): number => { throw new Error("not expanded"); } };\n`,
      "main.ts": `import { kit } from "./kit";
${CODEC}const codec: Codec<number> = { enc: (n: number): number => n + kit.now() };
export const r = [kit.now(), codec.enc(4)];
`,
    });
    expect(transformErrors(t)).toEqual({});
    expect(run(t.code, "main.ts").r).toEqual([7, 11]);
  });

  it("a method without any is still inlined", () => {
    const { code, result } = check(`${CODEC}
      const codec: Codec<number> = { enc(n: number): number { return n.toFixed(1).length; } };
      function run() { return codec.enc(5); }`);
    expect(code).toMatch(/return 5\.\.toFixed\(1\)\.length/);
    expect(result).toBe(3);
  });
});

describe("a function with syntax the transformer rewrites is not specialized", () => {
  it.each([
    [
      "requires: { min >= 0; }\n return S.size(a) - min;",
      "the block 'requires:'",
      "PreconditionError",
    ],
    ["return comptime(() => 1 + 2) + S.size(a);", "the macro 'comptime'", 6],
    [
      "const o = min as unknown as Option<number>;\n return o.map((n) => n + 1).getOrElse(() => 0) + S.size(a);",
      "'.getOrElse'",
      3,
    ],
    ["const r: Row = { id: min };\n return r.equals(r) ? S.size(a) : 0;", "'.equals'", 3],
    ["return ct(() => 1 + 2) + S.size(a);", "the macro 'ct'", 6],
    ["return TS.comptime(() => 1 + 2) + S.size(a);", "the macro 'TS.comptime'", 6],
    [
      "const p: P = { x: min }, q: P = { x: min };\n return p === q ? S.size(a) : 0;",
      "the operator '==='",
      3,
    ],
  ])("%s", (body, named, expected) => {
    const { code, result, warnings } = check(`${ROW}${SIZE}${POINT}
      function sizeOver<A>(a: A, min: number, S: Size<A> = implicit()): number { ${body} }
      function run() { return sizeOver("abc", -1); }`);
    expect(result).toBe(expected);
    expect(code).toContain('sizeOver("abc", -1, sizeString)');
    expect(warnings.join("\n")).toContain(
      `Auto-specialization of sizeOver skipped — it uses ${named}`
    );
  });

  it.each([
    ["a: P, b: P, E: Eq<P> = implicit(), same: boolean = a === b", "E.equals(a, b) && same"],
    [
      "{ x, y = comptime(() => 1 + 2) }: { x: number; y?: number }, a: P, E: Eq<P> = implicit()",
      "E.equals(a, a) && x + y === 4",
    ],
    [
      "[p, same = p === ({ x: 1 } as P)]: [P, boolean?], a: P, E: Eq<P> = implicit()",
      "E.equals(a, a) && same",
    ],
  ])("a parameter's default: (%s)", (params, body) => {
    const one = "{ x: 1 } as P";
    const args = params.startsWith("a")
      ? `${one}, ${one}`
      : params.startsWith("[")
        ? `[${one}], ${one}`
        : `{ x: 1 }, ${one}`;
    const generic = params.replaceAll(": P,", ": A,").replaceAll("Eq<P>", "Eq<A>");
    const { result, warnings } = check(`${POINT}
      function f<A>(${generic}): boolean { return ${body}; }
      function run() { return f(${args}); }`);
    expect(result).toBe(true);
    expect(warnings.join()).toMatch(/TS9602.*it uses the (operator '==='|macro 'comptime')/);
  });

  it("one that calls an extension is, as with the function call", () => {
    const { code, result, warnings } = check(`${SIZE}${POINT}
      function sizeOver<A>(a: A, S: Size<A> = implicit()): number { return S.size(a).twice(); }
      function run() { return sizeOver("abc"); }`);
    expect(result).toBe(6);
    expect(code).toMatch(/__typesugar___sizeOver_string_\d+__\("abc"\)/);
    expect(warnings).toEqual([]);
  });

  it("a function without any still is, with another library's function named like a macro", () => {
    const { code, warnings } = check(`import { pipe } from "./my-pipe.js";
      ${SIZE}
      function sizeOver<A>(a: A, min: number, S: Size<A> = implicit()): number { return pipe(S.size(a), min); }
      function run() { return sizeOver("abc", -1); }`);
    expect(code).toMatch(/__typesugar___sizeOver_string_\d+__\("abc", -1\)/);
    expect(warnings).toEqual([]);
  });
});

describe("ordinary code in a body is copied as before", () => {
  it.each([
    [
      "an entry of a Record",
      "return handlers.save(1) + S.size(a);",
      "handlers: Record<string, (n: number) => number>",
      "{ save: (n) => n }",
      4,
    ],
    [
      "an entry of a Record<string, any>",
      "return row.save(1) + S.size(a);",
      "row: Record<string, any>",
      "{ save: (n: number) => n }",
      4,
    ],
    [
      "a private method",
      "return new (class { #one() { return 1; } two() { return this.#one() * 2; } })().two() + n + S.size(a);",
      "n: number",
      "1",
      6,
    ],
    [
      "a loop with a label",
      "const g = () => { let n = 0; outer: for (const x of xs) { for (const y of xs) { if (y > 1) continue outer; n += y; } } return n; };\n return g() + S.size(a);",
      "xs: number[]",
      "[1, 2]",
      5,
    ],
    [
      "a member another library adds with declare global",
      "return xs.second() + S.size(a);",
      "xs: number[]",
      "Object.assign([1, 2], { second: () => 2 })",
      5,
    ],
    [
      "an operator on a type without an instance",
      "return (q === q2 ? 1 : 0) + S.size(a);",
      "q: { z: number }, q2: { z: number }",
      "{ z: 1 }, { z: 1 }",
      3,
    ],
  ])("%s", (_name, body, params, args, expected) => {
    const { code, result, warnings } = check(`${SIZE}${POINT}
      declare global { interface Array<T> { second(): T } }
      function f<A>(${params}, a: A, S: Size<A> = implicit()): number { ${body} }
      function run() { return f(${args}, "abc"); }`);
    expect(warnings).toEqual([]);
    expect(code).toMatch(/__typesugar___f_string_\d+__\(/);
    expect(result).toBe(expected);
  });
});

/** Both ways of calling: as written, and through a value the compiler can't see into. */
const HIDE = "const hide = <T,>(x: T): T => [x][0];\n";

describe("a body in, or a type from, another file", () => {
  const same = (files: Files) => {
    const t = transformAll(files);
    expect(transformErrors(t)).toEqual({});
    const { seen, plain } = run(t.code, "main.ts");
    expect(seen).toEqual(plain);
    return seen;
  };

  it("an @adt type's method; its variants' own fields are still copied", () => {
    const li = `import "typesugar";
      /** @adt */ export type Li = Cons | Nil;
      export interface Cons { readonly h: number; total(k: number): number }
      export interface Nil { readonly z: string; total(k: number): number }
      export function total(l: Li, k: number): number { return ((l as any).h ?? 0) + k; }`;
    const main = `import { type Li, type Cons } from "./li";
      ${HIDE}interface Codec<T> { enc(x: T): number }
      const codec: Codec<Li> = { enc: (l: Li): number => l.total(1) };
      const field: Codec<Li> = { enc: (l: Li): number => (l as Cons).h };
      const l = { h: 5 } as unknown as Li;
      export const seen = [codec.enc(l), field.enc(l)];
      export const plain = [hide(codec).enc(l), hide(field).enc(l)];`;
    expect(same({ "li.ts": li, "main.ts": main })).toEqual([6, 5]);
  });

  it("a method on a value made with an extension method, which TypeScript has no type for", () => {
    const ext = `/** @extension */ export function plus(n: number, k: number): number { return n + k; }`;
    const main = `import { plus } from "./ext";
      interface Codec<T> { enc(x: T): number }
      const four = (3).plus(1);
      const codec: Codec<number> = { enc: (n: number): number => (four).plus(n) };
      ${HIDE}export const seen = codec.enc(5);
      export const plain = hide(codec).enc(5);`;
    expect(same({ "ext.ts": ext, "main.ts": main })).toBe(9);
  });

  it.each([
    ["an element", "(4).pair()[0].plus(n)"],
    ["a field, through `!`", "(4).boxed()!.item.plus(n)"],
    ["what a function made with one returns", "(4).adder()(0).plus(n)"],
  ])("a method on a part of such a value: %s", (_, body) => {
    const ext = `/** @extension */ export function plus(n: number, k: number): number { return n + k; }
      /** @extension */ export function pair(n: number): [number, number] { return [n, n]; }
      /** @extension */ export function boxed(n: number): { item: number } { return { item: n }; }
      /** @extension */ export function adder(n: number): (k: number) => number { return (k) => n + k; }`;
    const main = `import { plus, pair, boxed, adder } from "./ext";
      interface Codec<T> { enc(x: T): number }
      const codec: Codec<number> = { enc: (n: number): number => ${body} };
      ${HIDE}export const seen = codec.enc(5);
      export const plain = hide(codec).enc(5);`;
    expect(same({ "ext.ts": ext, "main.ts": main })).toBe(9);
  });

  it("an instance whose own file has the operator's import", () => {
    const rule = `import type { Eq } from "@typesugar/std";
      import "@typesugar/std/syntax/eq/ops";
      export interface P { x: number }
      /** @impl Eq<P> */
      export const eqP: Eq<P> = { equals: (a: P, b: P): boolean => a.x === b.x, notEquals: (a: P, b: P): boolean => a.x !== b.x };
      export interface Rule<T> { holds(x: T): boolean }
      export const isOrigin: Rule<P> = { holds: (p: P) => p === ({ x: 0 } as P) };`;
    const main = `import { isOrigin } from "./rule";
      ${HIDE}export const seen = isOrigin.holds({ x: 0 });
      export const plain = hide(isOrigin).holds({ x: 0 });`;
    expect(same({ "rule.ts": rule, "main.ts": main })).toBe(true);
    // Transformed first, the file that uses it decides the same.
    expect(same({ "main.ts": main, "rule.ts": rule })).toBe(true);
  });
});

it.each(["@since 1.2.0", "@pure", "@invariant the result is even", "@effect none"])(
  "a method documented with %s is inlined",
  (tag) => {
    const { code, result } = check(`${SIZE}/** @impl Size<number> */
      const sizeNumber: Size<number> = {
        /** ${tag} */
        size(n: number): number { return n * 2; }
      };
      function run() { return sizeNumber.size(4); }`);
    expect(result).toBe(8);
    expect(code).toMatch(/function run\(\) \{ return 4 \* 2; \}/);
  }
);

describe("forward() advice with syntax the transformer rewrites is called, not copied", () => {
  it.each([
    ["(2).twice() + comptime(() => 1 + 2)", 7],
    ["op.length", 3],
    ["TS.comptime(() => 1 + 2)", 3],
    ["sizeOf('abc')", 3],
    ["(one === ({ x: 1 } as P) ? 1 : 0)", 1],
  ])("%s", (seen, expected) => {
    const { result } = check(`${SIZE}${POINT}
      const one: P = { x: 1 };
      function sizeOf<A>(a: A, S: Size<A> = implicit()): number { return S.size(a); }
      interface Svc { get(id: number): number }
      const svc: Svc = { get: (id) => id };
      const seen: number[] = [];
      const t = forward<Svc>(svc, { around: (op, _args, body) => { seen.push(${seen}); return body(); } });
      function run() { return t.get(4) === 4 && seen[0]; }`);
    expect(result).toBe(expected);
  });
});
