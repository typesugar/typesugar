/**
 * Macro tests for @typesugar/type-system, run through the real transformer.
 */
import { describe, it, expect } from "vitest";
import { expand, run, typeErrors } from "./helpers.js";

describe("TSP-1: macros are scoped to @typesugar/type-system", () => {
  it("does not rewrite a foreign `refine` import", () => {
    const { code, errors } = expand(`import { refine } from "superstruct";
declare const a: any;
export const r = refine(a, "Name", (v: string) => v.length > 0);
`);
    expect(errors).toEqual([]);
    expect(code).toContain(`refine(a, "Name", (v: string) => v.length > 0)`);
    expect(code).not.toContain("a.refine(");
  });

  it("does not rewrite an undeclared `refine`", () => {
    const { code } = expand(`declare const schema: any; declare const check: any;
export const r = (refine as any)(schema, check);
export const s = refine(schema, check);
`);
    expect(code).not.toContain("schema.refine(");
  });

  it("does not touch a foreign type named Max / Lt", () => {
    const { code, errors } = expand(`import type { Max, Lt } from "some-lib";
export type M = Max<[1, 2, 3]>;
export type L = Lt<1, 2>;
`);
    expect(errors).toEqual([]);
    expect(code).toMatch(/Max<\[\s*1,\s*2,\s*3\s*\]>/);
    expect(code).toContain("Lt<1, 2>");
  });

  it("still evaluates arithmetic types imported from @typesugar/type-system", () => {
    const { code, errors } =
      expand(`import type { Add, Mul, Lt, IsEven } from "@typesugar/type-system";
export type S = Add<3, 4>;
export type P = Mul<3, 4>;
export type L = Lt<1, 2>;
export type E = IsEven<4>;
`);
    expect(errors).toEqual([]);
    expect(code).toMatch(/type S = 7/);
    expect(code).toMatch(/type P = 12/);
    expect(code).toMatch(/type L = true/);
    expect(code).toMatch(/type E = true/);
  });

  it("every arithmetic macro name is importable from the runtime entry", () => {
    const names = [
      "Add",
      "Sub",
      "Mul",
      "Div",
      "Mod",
      "Pow",
      "Negate",
      "Abs",
      "Max",
      "Min",
      "Lt",
      "Lte",
      "Gt",
      "Gte",
      "NumEq",
      "Increment",
      "Decrement",
      "IsEven",
      "IsOdd",
    ];
    const errs = typeErrors(`import type { ${names.join(", ")} } from "@typesugar/type-system";
export type T = [${names.map((n) => (["Negate", "Abs", "Increment", "Decrement", "IsEven", "IsOdd"].includes(n) ? `${n}<1>` : `${n}<4, 2>`)).join(", ")}];
`);
    expect(errs).toEqual([]);
  });
});

describe("TSP-3: packExists evaluates its witness once", () => {
  it("does not re-evaluate the argument on every use", () => {
    const { code, errors } = expand(`import { packExists, useExists } from "@typesugar/type-system";
let n = 0;
const p = packExists({ v: n++ });
useExists(p, (w: any) => w.v);
useExists(p, (w: any) => w.v);
export const count = n;
export const same = useExists(p, (w: any) => w) === useExists(p, (w: any) => w);
`);
    expect(errors).toEqual([]);
    const out = run(code);
    expect(out.count).toBe(1);
    expect(out.same).toBe(true);
  });
});

describe("the check reads a call as written, not what it compiles to", () => {
  it.each([
    ["wrap", `export const id: Id = wrap<Id>(1);`, 1],
    ["unwrap", `const one = wrap<Id>(1); export const id: number = unwrap(one);`, 1],
    ["newtypeCtor", `const make = newtypeCtor<Id>(); export const id: Id = make(1);`, 1],
    ["unsafeRefine", `export const id: Port = unsafeRefine<Port>(1);`, 1],
    [
      "packExists and useExists",
      `interface ShowWitness<T> { readonly value: T; readonly show: (t: T) => string }
function showable<T>(value: T, show: (t: T) => string): Exists<ShowWitness<unknown>> {
  return packExists({ value, show } as ShowWitness<unknown>);
}
export const id: string = useExists(showable(1, String), ({ value, show }) => show(value));`,
      "1",
    ],
  ])("%s", (_, text, value) => {
    const { code, checked, errors } = expand(`import {
  type Exists, type Newtype, newtypeCtor, packExists, type Port, unsafeRefine, unwrap, useExists, wrap,
} from "@typesugar/type-system";
type Id = Newtype<number, "Id">;
${text}
`);
    expect(errors).toEqual([]);
    expect(typeErrors(checked)).toEqual([]);
    expect(code).not.toMatch(/(wrap|newtypeCtor|unsafeRefine|packExists|useExists)[(<]/);
    expect(run(code).id).toBe(value);
  });

  // What each compiles to has no error, so only the call as written can give it.
  it.each([
    ["unwrap", `export const id: string = unwrap(wrap<Id>(1));`],
    ["unsafeRefine", `export const id: Port = unsafeRefine<Port>("1");`],
    ["packExists", `export const id: { v: number } = packExists<{ v: number }>({ v: 1 });`],
    [
      "useExists",
      `declare const e: Exists<{ v: number }>; export const id: string = useExists(e, (w) => w.v);`,
    ],
  ])("%s, and finds what is wrong with it", (_, text) => {
    const { checked } = expand(`import {
  type Exists, type Newtype, packExists, type Port, unsafeRefine, unwrap, useExists, wrap,
} from "@typesugar/type-system";
type Id = Newtype<number, "Id">;
${text}
`);
    expect(typeErrors(checked)).toHaveLength(1);
  });
});

describe("TSP-5: @pure / @effect checking", () => {
  it("reports a @pure function calling an @effect function", () => {
    const { errors } = expand(`import { pure, effect } from "@typesugar/type-system";
/** @effect("io") */ function log(msg: string) { console.log(msg); }
/** @pure */ function f() { log("x"); return 1; }
export { f };
`);
    expect(errors.join("\n")).toMatch(/@pure function 'f' cannot call .*'log'/);
  });

  it("is order-independent (callee declared after the caller)", () => {
    const { errors } = expand(`import { pure, effect } from "@typesugar/type-system";
/** @pure */ function f() { log("x"); return 1; }
/** @effect("io") */ function log(msg: string) { console.log(msg); }
export { f };
`);
    expect(errors.join("\n")).toMatch(/cannot call/);
  });

  it("does not match an unrelated method with the same name", () => {
    const { errors } = expand(`import { pure, effect } from "@typesugar/type-system";
/** @effect("io") */ function save() {}
const store = { save: () => 1 };
/** @pure */ function f() { return store.save(); }
export { f };
`);
    expect(errors).toEqual([]);
  });

  it("reports undeclared effects in an @effect caller", () => {
    const { errors } = expand(`import { effect } from "@typesugar/type-system";
/** @effect("io") */ function log(msg: string) { console.log(msg); }
/** @effect("async") */ function g() { log("x"); }
export { g };
`);
    expect(errors.join("\n")).toMatch(/not declared in 'g'/);
  });
});

describe("@pure may write only to its own variables (PEP-069 Wave 1)", () => {
  const errorsOf = (body: string, before = "") =>
    expand(`import { effect, pure } from "@typesugar/type-system";
let n = 0; const seen = new Map<string, number>(); const state = { n: 0, xs: [1] };
const buffer = new ArrayBuffer(8); const rows = [[1]];
function add(_: number[], i: number, all: number[][]) { all.push([i]); }
${before}
${body}
export { f };
`).errors;

  it.each([
    ["an outer variable", "/** @pure */ function f() { return ++n; }", /assigns n/],
    [
      "through destructuring",
      "/** @pure */ function f() { [n] = [1]; ({ n } = { n: 2 }); }",
      /assigns n/,
    ],
    ["in a loop header", "/** @pure */ function f() { for (n of [1]) {} }", /assigns n/],
    ["a property", "/** @pure */ function f() { state.n = 1; }", /writes to state\.n/],
    ["an element", "/** @pure */ function f() { state.xs[0]++; }", /writes to state\.xs\[0\]/],
    [
      "a parameter's property",
      "/** @pure */ function f(o: { a: number }) { o.a = 1; }",
      /writes to o\.a/,
    ],
    ["delete", "/** @pure */ function f(o: { a?: number }) { delete o.a; }", /deletes o\.a/],
    [
      "in a nested function",
      "/** @pure */ function f() { return [1].map(() => n++); }",
      /assigns n/,
    ],
    ["in a parameter default", "/** @pure */ function f(a = n++) { return a; }", /assigns n/],
    ["its own name", "/** @pure */ function f() { (f as any) = 1; }", /assigns f/],
    ["a const arrow with the tag", "/** @pure */ const f = () => ++n;", /assigns n/],
  ])("reports %s", (_name, source, message) => {
    const errors = errorsOf(source);
    expect(
      errors.some((e) => message.test(e) && /@pure function 'f'/.test(e)),
      errors.join("\n")
    ).toBe(true);
  });

  it("allows its own variables and parameters", () => {
    expect(
      errorsOf(`/** @pure */ function f(xs: number[], total = 0) {
  let n = 0;
  for (const x of xs) { n += x; total++; }
  const bump = () => { n++; };
  let a, b;
  [a, { b }] = [1, { b: 2 }];
  return n + total + a + b;
}`)
    ).toEqual([]);
  });

  it("allows writing to the objects it creates and keeps in a const", () => {
    expect(
      errorsOf(`/** @pure */ function f(xs: readonly number[]) {
  const seen: Record<number, boolean> = {};
  const out: number[] = [];
  const copy = xs.slice().sort();
  const slots = new Array<number>(3).fill(0);
  for (const x of xs) { seen[x] = true; out[out.length] = x; }
  copy[0] = slots[1]++;
  delete seen[1];
  return out;
}`)
    ).toEqual([]);
  });

  it.each([
    [
      "a table",
      "const d: number[][] = []; for (const x of xs) { d[x] = []; d[x][0] = 1; } d.push([1], [2]); d[0][1]++; return d;",
    ],
    ["a table from Array.from", "const d = Array.from(xs, () => [0]); d[0][0] = 1;"],
    ["a table from map", "const d = xs.map(() => new Array<number>(3).fill(0)); d[0][0] = 1;"],
    [
      "a table filled with null",
      "const d = new Array<number[] | null>(3).fill(null); d[0] ??= []; d[0]![1] = 1;",
    ],
    [
      "groups",
      "const g: Record<string, { n: number }> = {}; for (const x of xs) { g[x] ??= { n: 0 }; g[x].n += x; } return g;",
    ],
    [
      "a record of counts",
      "const acc = { total: 0, byDay: {} as Record<number, number> }; acc.byDay[1] = 1; acc.total++;",
    ],
    ["Object.assign with a literal", "const o = Object.assign({ n: 0 }, state); o.n = 1;"],
    ["Object.create(null)", "const o = Object.create(null) as { n: number }; o.n = 1;"],
    [
      "a typed array",
      "const o = new Uint8Array(xs.length); o[0] = 1; const c = o.slice(); c[0] = 1; const d = new Float64Array(xs); d[0]++;",
    ],
    ["structuredClone", "const o = structuredClone(state); o.n = 1; o.xs[0] = 1;"],
    [
      "a table sorted or reversed in place",
      "const d = xs.map((x) => [x]); d.sort((a, b) => a[0] - b[0]); (d.reverse()); d.copyWithin(0, 1); d[0][0] = 1; return d.reverse();",
    ],
    [
      "a table that is read as it is sorted",
      "const d = xs.map((x) => [x]); const s = d.sort((a, b) => a[0] - b[0]).map((r) => r[0]); d.reverse().push([1]); d[0][0] = d.sort().reverse().length; return s;",
    ],
    [
      "a table that callbacks read",
      "const last = (row: number[]) => row[0]; const d = xs.map((x) => [x]); d.forEach((row, i) => { d[i][0] = row[0]; }); const s = d.map(last).concat(d.reduce((n, row, i) => n + row[i], 0)); d[0][0] = d.filter(Boolean).length + d.map(function (this: void, row) { return row[0]; })[0]; return s;",
    ],
    [
      "a table read in other ways",
      "const d = xs.map((x) => [x]); const e = d.concat([xs]).length + d.slice(1).length + d.join().length; const [first] = d.at(0)!; d.pop(); d[0][0] = e + first; return d.includes(xs);",
    ],
  ])("such as %s", (_, body) => {
    expect(errorsOf(`/** @pure */ function f(xs: number[]) { ${body} }`)).toEqual([]);
  });

  it.each([
    [
      "Object.assign into another object",
      "const o = Object.assign(state, { n: 1 }); o.n = 2;",
      /o\.n/,
    ],
    ["an object with a prototype", "const o = Object.create(state); o.n = 1;", /o\.n/],
    ["a view of a buffer", "const o = new Uint8Array(buffer); o[0] = 1;", /o\[0\]/],
    [
      "a table given another's row",
      "const d: number[][] = []; d[0] = xs; d[0][0] = 1;",
      /d\[0\]\[0\]/,
    ],
    ["a table that starts with one", "const d = [xs]; d[0][0] = 1;", /d\[0\]\[0\]/],
    [
      "a table one is pushed to",
      "const d: number[][] = []; d.push(xs); d[0][0] = 1;",
      /d\[0\]\[0\]/,
    ],
    [
      "a table one is spliced into",
      "const d: number[][] = []; d.splice(0, 0, xs); d[0][0] = 1;",
      /d\[0\]\[0\]/,
    ],
    [
      "a table filled in a loop header",
      "const d: number[][] = []; for (d[0] of [xs]) {} d[0][0] = 1;",
      /d\[0\]\[0\]/,
    ],
    [
      "a table with another name",
      "const d: number[][] = []; const e = d; e.push(xs); d[0][0] = 1;",
      /d\[0\]\[0\]/,
    ],
    [
      "a table a closure returns",
      "const d: number[][] = []; const g = () => { return d; }; g().push(xs); d[0][0] = 1;",
      /d\[0\]\[0\]/,
    ],
    ["a copy's rows", "const d = rows.slice(); d[0][0] = 1;", /d\[0\]\[0\]/],
    ...[
      // Methods that return the table.
      ["d.reverse().push(xs)", "what reverse returns"],
      ["d.sort().unshift(xs)", "what sort returns"],
      ["d.fill([]).push(xs)", "what fill returns"],
      ["d.copyWithin(0, 1).push(xs)", "what copyWithin returns"],
      ["(d.reverse()!)[0] = xs", "what reverse returns, by index"],
      ["const e = d.sort(); e.push(xs)", "what sort returns, by name"],
      ["(d.valueOf() as number[][]).push(xs)", "what valueOf returns"],
      ["((d.reverse)()).push(xs)", "what reverse returns, in parentheses"],
      ["d.sort().reverse().push(xs)", "what a chain returns"],
      ["[d.sort()[0]] = [xs]", "what sort returns, in a pattern"],
      ["d.sort().forEach((_, i, all) => all.push(xs))", "a callback after sort"],
      ["const g = () => d.reverse(); g().push(xs)", "what an arrow returns"],
      ["const g = () => { return d.reverse(); }; g().push(xs)", "what a closure returns"],
      // Methods that hand it to their callback.
      ["d.forEach((_, i, all) => all.push(xs))", "a third parameter"],
      ["d.map((...a) => a[2].push(xs))", "a rest parameter"],
      ["d.some(function () { return arguments[2].push(xs); })", "arguments"],
      [
        "d.forEach(function (_, { [arguments[2].push(xs)]: n }: any) {})",
        "arguments, in a parameter",
      ],
      ["d.reduce((n, _, i, all) => all.push(xs), 0)", "a fourth parameter of reduce"],
      [
        "const g = (_: number[], i: number, all: number[][]) => all.push(xs); d.forEach(g)",
        "a named function",
      ],
      ["d.forEach(add)", "a declared function"],
      ["d.flatMap((_, i, all) => all)[0] = xs; d.find((_, i, all) => all.push(xs))", "find"],
      ["d.map(Array)[0][2] = xs", "a built-in function"],
      // Neither a call nor a read.
      ["(d.concat as any)`a`.push(xs)", "a template tag"],
    ].map(([use, name]): [string, string, RegExp] => [
      `a table after ${use} (${name})`,
      `const d = [[0], [1]]; ${use}; d[1][0] = 9;`,
      /writes to d\[1\]\[0\]/,
    ]),
    ["mapped rows", "const d = rows.map((r) => r); d[0][0] = 1;", /d\[0\]\[0\]/],
    ["an alias of a parameter", "const o = xs; o[0] = 1;", /writes to o\[0\]/],
    ["an object inside one it created", "const o = { xs }; o.xs[0] = 1;", /writes to o\.xs\[0\]/],
    [
      "a let, which can hold another",
      "let o: number[] = []; o = xs; o[0] = 1;",
      /writes to o\[0\]/,
    ],
    ["what a sort returns", "const o = xs.sort(); o[0] = 1;", /writes to o\[0\]/],
    ["a call's result", "const same = (a: number[]) => a; const o = same(xs); o[0] = 1;", /o\[0\]/],
  ])("but not to %s", (_, body, message) => {
    expect(errorsOf(`/** @pure */ function f(xs: number[]) { ${body} }`).join()).toMatch(message);
  });

  it("takes the tag on any const as a promise, but not on a let", () => {
    const memo = "const memo = <A, B>(g: (a: A) => B) => g;";
    expect(errorsOf(`${memo}\n/** @pure */ const f = memo((n: number) => n > 0);`)).toEqual([]);
    expect(errorsOf(`${memo}\n/** @pure */ let f = memo((n: number) => n > 0);`).join()).toMatch(
      /const variables/
    );
  });

  it("works on accessors, and leaves the tag", () => {
    const { code, errors } = expand(`import { pure } from "@typesugar/type-system";
export class C {
  #n = 1;
  /** @pure */
  get n(): number { return this.#n; }
  /** @pure */
  get next(): number { return ++this.#n; }
}
`);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/@pure function 'next' writes to this\.#n/);
    expect(code).toMatch(/@pure\s*\*\/\s*get n\(\)/);
    expect(run(code)).toBeDefined();
  });

  it.each([
    ["a method", "class C { x = 0;\n/** @pure */\nf() { n++; } }"],
    ["a static method", "class C {\n/** @pure */\nstatic f() { n++; } }"],
    ["a getter", "class C {\n/** @pure */\nget f() { return ++n; } }"],
    ["a field", "class C {\n/** @pure */\nf = () => ++n; }"],
    ["a private method", "class C {\n/** @pure */\n#f() { n++; } }"],
    ["an object's method", "const o = {\n/** @pure */\nf() { n++; } };"],
    ["an object's getter", "const o = {\n/** @pure */\nget f() { return ++n; } };"],
    ["an object's property", "const o = {\n/** @pure */\nf: (_: number) => ++n };"],
    ["a method another macro expands", "class C {\n/** @pure\n * @effect() */\nf() { n++; } }"],
  ])("is checked as a tag on %s", (_, source) => {
    const errors = errorsOf(source.concat("\nconst f = 0;"));
    expect(errors.filter((e) => /@pure function '#?f' assigns n/.test(e))).toHaveLength(1);
  });

  it("takes a member's tag as a promise where there is no function to check", () => {
    const memo = "const memo = <A, B>(g: (a: A) => B) => g;";
    expect(
      errorsOf(`${memo}
class C {
  /** @pure */
  f = memo((x: number) => ++n);
  /** @pure */
  sum(xs: number[]): number;
  sum(xs: number[]): number { let t = 0; for (const x of xs) t += x; return t; }
}
interface I {
  /** @pure */
  f(): number;
}
const f = 0;`)
    ).toEqual([]);
  });

  it("is still an error on anything that is not a function", () => {
    expect(errorsOf("/** @pure */ class f {}").join()).toMatch(/functions, methods, accessors/);
  });
});

describe("TSP-11: @existential codegen", () => {
  const SRC = `import { existential } from "@typesugar/type-system";
/** @existential */
interface Handler<T> {
  value: T;
  show(v: T): string;
}
const h = packHandler({ value: 41, show: (v: number) => String(v + 1) });
export const shown = useHandler(h, (w) => w.show(w.value));
`;

  it("does not export helpers for a non-exported interface, and runs", () => {
    const { code, errors } = expand(SRC);
    expect(errors).toEqual([]);
    expect(code).not.toMatch(/export function packHandler/);
    expect(code).not.toMatch(/export type AnyHandler/);
    expect(run(code).shown).toBe("42");
  });

  it("exports helpers when the interface is exported", () => {
    const { code } = expand(SRC.replace("interface Handler", "export interface Handler"));
    expect(code).toMatch(/export function packHandler/);
    expect(code).toMatch(/export function useHandler/);
  });

  it("generated code type-checks", () => {
    const { code } = expand(SRC);
    expect(typeErrors(code)).toEqual([]);
  });
});

describe("TSP-13: type-level arithmetic rejects invalid results", () => {
  it("reports non-finite results instead of emitting NaN / Infinity", () => {
    const { code, errors } = expand(`import type { Pow } from "@typesugar/type-system";
export type A = Pow<-8, 0.5>;
export type B = Pow<10, 400>;
`);
    expect(code).not.toMatch(/NaN|Infinity/);
    expect(errors.length).toBe(2);
  });

  it("requires integers for IsEven / IsOdd / Div / Mod", () => {
    const { code, errors } =
      expand(`import type { IsOdd, IsEven, Div, Mod } from "@typesugar/type-system";
export type A = IsOdd<2.5>;
export type B = IsEven<2.5>;
export type C = Div<7.5, 2>;
export type D = Mod<7, 2.5>;
`);
    expect(errors.length).toBe(4);
    expect(code).not.toMatch(/type A = true/);
  });
});
