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
  let messages = "";
  for (const name of Object.keys(sources)) {
    const result = transformCode(sources[name], { fileName: `${ROOT}/${name}`, program });
    code[name] = result.code;
    for (const d of result.diagnostics) {
      if (d.severity === "error") errors.push(d.message);
      messages += JSON.stringify(d) + "\n";
    }
  }
  return { code, errors, messages };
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

  it("an explicit type argument, for a typeclass the host can't resolve", () => {
    const r = results(`import { implicit } from "typesugar";
import type { Monoid } from "not-installed";
/** @impl Monoid<number> */
export const sum: Monoid<number> = { empty: 0 };
function empty<A>(M: Monoid<A> = implicit()): A { return M.empty; }
export const r = empty<number>();
`);
    expect(r).toBe(0);
  });

  it("a typeclass with two type parameters", () => {
    const r = results(`${HEAD}
interface Conv<A, B> { conv(a: A): B }
/** @impl Conv<number, string> */
export const text: Conv<number, string> = { conv: (a) => "text:" + a };
/** @impl Conv<number, boolean> */
export const truthy = { conv: (a: number) => a !== 0 };
function conv<A, B>(a: A, C: Conv<A, B> = implicit()): B { return C.conv(a); }
function both<A, B, C>(a: A, X: Conv<A, B> = implicit(), Y: Conv<A, C> = implicit()): [B, C] {
  const b: B = conv(a), c: C = conv(a);
  return [b, c];
}
const s: string = conv(1);
export const r = [s, conv<number, boolean>(1), both<number, string, boolean>(2)];
`);
    expect(r).toEqual(["text:1", true, ["text:2", true]]);
  });

  const CONV = `${HEAD}interface Conv<A, B> { conv(a: A): B }
function conv<A, B>(a: A, C: Conv<A, B> = implicit()): B { return C.conv(a); }
`;

  it("two type parameters: types of one shape, a subtype and an enum are told apart", () => {
    const r = results(`${CONV}
interface Point { x: number } interface Vec { x: number } interface Vec3 extends Vec { z: number }
enum Color { Red }
/** @impl Conv<Point, string> */
export const point: Conv<Point, string> = { conv: (a) => "point" + a.x };
/** @impl Conv<Vec, string> */
export const vec: Conv<Vec, string> = { conv: (a) => "vec" + a.x };
/** @impl Conv<Vec3, string> */
export const vec3: Conv<Vec3, string> = { conv: (a) => "vec3" + a.z };
/** @impl Conv<number, string> */
export const num: Conv<number, string> = { conv: (a) => "num" + a };
/** @impl Conv<Color, string> */
export const color: Conv<Color, string> = { conv: (a) => "color" + a };
export const r = [
  conv<Point, string>({ x: 1 }), conv<Vec, string>({ x: 2 }), conv<Vec3, string>({ x: 3, z: 4 }),
  conv<Color, string>(Color.Red), conv<number, string>(5),
];
`);
    expect(r).toEqual(["point1", "vec2", "vec34", "color0", "num5"]);
  });

  it("two type parameters: a local instance for another type doesn't hide the imported one", () => {
    const r = results(
      `import { implicit } from "typesugar";
import type { Conv, Point } from "./point";
import "./point";
interface Vec { x: number }
/** @impl Conv<Vec, string> */
export const vec: Conv<Vec, string> = { conv: (a) => "vec" + a.x };
function conv<A, B>(a: A, C: Conv<A, B> = implicit()): B { return C.conv(a); }
const p: Point = { x: 1 };
export const r = conv<Point, string>(p);
`,
      {
        "point.ts": `export interface Conv<A, B> { conv(a: A): B }
export interface Point { x: number }
/** @impl Conv<Point, string> */
export const point: Conv<Point, string> = { conv: (a) => "point" + a.x };
`,
      }
    );
    expect(r).toBe("point1");
  });

  it.each([
    ["a type of the same shape", "interface Wanted { x: number } interface Given { x: number }"],
    ["a subtype", "interface Wanted { x: number } interface Given extends Wanted { y: number }"],
  ])("two type parameters: an instance for %s isn't used", (_what, types) => {
    const t = transform({
      "main.ts": `${CONV}${types}
/** @impl Conv<Given, string> */
export const given: Conv<Given, string> = { conv: (a) => "given" + a.x };
const w: Wanted = { x: 1 };
export const r = conv<Wanted, string>(w);
`,
    });
    expect(t.errors.join("\n")).toContain("No instance found for `Conv<Wanted, string>`");
  });

  it("two type parameters, for a typeclass the host can't resolve", () => {
    const head = `import { implicit } from "typesugar";
import type { Conv } from "not-installed";
function conv<A, B>(a: A, C: Conv<A, B> = implicit()): B { return C.conv(a); }
/** @impl Conv<string, number> */
export const length = { conv: (a: string) => a.length };
`;
    const call = `export const r = conv<number, string>(1);\n`;
    const text = `/** @impl Conv<number, string> */\nexport const text`;
    const body = `{ conv: (a: number) => "text:" + a };\n`;
    expect(results(`${head}${text} = ${body}${call}`)).toBe("text:1");
    expect(results(`${head}${text}: Conv<number, string> = ${body}${call}`)).toBe("text:1");
    const t = transform({ "main.ts": head + call });
    expect(t.errors.join("\n")).toContain("No instance found for `Conv<number, string>`");
  });

  it("two type parameters, one of which the call doesn't fix", () => {
    const r = results(`${HEAD}
interface Iso<A, B> { to(a: A): B; from(b: B): A }
/** @impl Iso<number, string> */
export const iso: Iso<number, string> = { to: (a) => "i" + a, from: (b) => Number(b.slice(1)) };
function round<A, B>(a: A, I: Iso<A, B> = implicit()): A { return I.from(I.to(a)); }
const n: number = 2;
export const r = [round(3), round(n), round.call(null, 7)];
`);
    expect(r).toEqual([3, 2, 7]);
  });

  it("two type parameters: the result may go to a wider type", () => {
    const r = results(`${CONV}
interface Wide { s: string } interface Narrow extends Wide { t: number }
enum E { X = "x" }
/** @impl Conv<number, string> */
export const text: Conv<number, string> = { conv: (a) => "text" + a };
/** @impl Conv<string, Narrow> */
export const narrow: Conv<string, Narrow> = { conv: (s) => ({ s, t: 1 }) };
/** @impl Conv<boolean, E> */
export const e: Conv<boolean, E> = { conv: () => E.X };
const a: string | undefined = conv(1);
const b: Wide = conv("w");
const c: string = conv(true);
const d: any = conv(2);
const nullable = (n: number): string | null => conv(n);
export const r = [a, b.s, c, d, nullable(3), conv<number, string | undefined>(4)];
`);
    expect(r).toEqual(["text1", "w", "x", "text2", "text3", "text4"]);
  });

  it("two type parameters: the enclosing function's own type parameter is no other type", () => {
    const t = transform({
      "main.ts": `${CONV}
/** @impl Conv<number, string> */
export const text: Conv<number, string> = { conv: (a) => "text" + a };
export function outer<B>(n: number): B { return conv(n); }
`,
    });
    expect(t.errors.join("\n")).toContain("No instance found for `Conv<number, B>`");
  });

  it("two type parameters: an instance for another literal type isn't used", () => {
    const t = transform({
      "main.ts": `${HEAD}
interface Tagged<A, T> { show(a: A): string }
/** @impl Tagged<number, "b"> */
export const b: Tagged<number, "b"> = { show: (a) => "b" + a };
function tagged<T>(a: number, S: Tagged<number, T> = implicit()): string { return S.show(a); }
export const r = [tagged<"b">(1), tagged<"a">(1)];
`,
    });
    expect(t.errors).toHaveLength(1);
    expect(t.errors[0]).toContain('No instance found for `Tagged<number, "a">`');
  });

  it("two type parameters: the tag counts when the annotation says any", () => {
    const r = results(`${CONV}
interface Point { x: number }
/** @impl Conv<Point, string> */
export const point: Conv<any, any> = { conv: (a) => "point" + a.x };
export const r = conv<Point, string>({ x: 1 });
`);
    expect(r).toBe("point1");
  });

  it("another module's generic type over a type of the same name", () => {
    const t = transform({
      "box.ts": `import type { Show } from "./show";
interface Item { y: string }
export interface Box<T> { v: T }
/** @impl Show<Box<Item>> */
export const box = { show: (b: Box<Item>) => "box" + b.v.y.length };
`,
      "main.ts": `${HEAD}import type { Box } from "./box";
import "./box";
interface Item { x: number }
function f<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
const b: Box<Item> = { v: { x: 1 } };
export const r = f(b);
`,
    });
    expect(t.errors.join("\n")).toContain("No instance found for `Show<Box<Item>>`");
  });

  it("two type parameters: a value of type unknown takes no other type's instance", () => {
    const t = transform({
      "main.ts": `${CONV}
/** @impl Conv<number, string> */
export const num: Conv<number, string> = { conv: (a) => a.toFixed(1) };
interface Rev<A, B> { rev(b: B): A }
/** @impl Rev<string, number> */
export const rev: Rev<string, number> = { rev: (b) => b.toFixed(1) };
function back<A, B>(b: B, R: Rev<A, B> = implicit()): A { return R.rev(b); }
const u: unknown = "x";
export const r = [conv<unknown, string>(u), back<string, unknown>(u)];
export const s: string = back(u);
`,
    });
    expect(t.errors).toHaveLength(3);
  });

  it.each([
    [
      "a list, on a value with no annotation",
      "string[]",
      "{ conv: (s: string) => s.split(' ') }",
      ["a", "b"],
    ],
    [
      "a list, with satisfies",
      "string[]",
      "{ conv: (s) => s.split(' ') } satisfies Conv<string, string[]>",
      ["a", "b"],
    ],
    ["a list, on a class's object", "string[]", "new Words()", ["a", "b"]],
    [
      "a list, on a sub-interface",
      "string[]",
      "{ conv: (s) => s.split(' '), back: (b) => b.join() }; codec",
      ["a", "b"],
    ],
    ["a list, on an alias", "string[]", "{ conv: (s) => s.split(' ') }; alias", ["a", "b"]],
    ["a type written out", "{ s: string }", "{ conv: (s: string) => ({ s }) }", { s: "a b" }],
    ["any, on a value of that type", "any", "{ conv: (s) => [s] }; any", ["a b"]],
  ])("two type parameters: a tag that names %s", (_what, type, value, expected) => {
    const [code, annotation] = value.split("; ");
    const annotated = {
      codec: ": Codec<string, string[]>",
      alias: ": FromString<string[]>",
      any: ": Conv<string, any>",
    };
    const r = results(`${CONV}
interface Codec<A, B> extends Conv<A, B> { back(b: B): A }
type FromString<B> = Conv<string, B>;
class Words implements Conv<string, string[]> { conv(s: string) { return s.split(" "); } }
/** @impl Conv<string, ${type}> */
export const text${annotation ? annotated[annotation as "any"] : ""} = ${code};
const w: ${type === "any" ? "string[]" : type} = conv("a b");
export const r = [w, conv<string, ${type}>("a b")];
`);
    expect(r).toEqual([expected, expected]);
  });

  it("a type written out, on a value with no annotation", () => {
    const r = results(`${HEAD}
/** @impl Show<[number, string]> */
export const pair = { show: (p: [number, string]) => p.join("/") };
/** @impl Show<(n: number) => string> */
export const fn = { show: (f: (n: number) => string) => "fn" + f(1) };
function f<A>(o: { v: A }, S: Show<A> = implicit()): string { return S.show(o.v); }
const p: [number, string] = [1, "a"];
export const r = [f({ v: p }), f({ v: (n: number) => "=" + n })];
`);
    expect(r).toEqual(["1/a", "fn=1"]);
  });

  it("an instance whose members take any type is used only when its tag can be read", () => {
    const t = transform({
      "main.ts": `${HEAD}
interface Item { x: number }
/** @impl Show<Item[]> */
export const items = { show: (a: any) => "items" };
function f<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
export const r = f([true]);
`,
    });
    expect(t.errors).toHaveLength(1);
    expect(t.errors[0]).toContain("No instance found for `Show<boolean[]>`");
    expect(t.messages).toContain("const items: Show<Item[]>");
  });

  it("two type parameters: a literal in a tag tells instances apart", () => {
    const r = results(`${HEAD}
interface Unit<A, U> { to(n: A): string }
/** @impl Unit<number, "km"> */
export const km = { to: (n: number) => n + "km" };
/** @impl Unit<number, 'mi'> */
export const mi = { to: (n: number) => n + "mi" };
/** @impl Unit<number, 1> */
export const one = { to: (n: number) => n + "one" };
/** @impl Unit<number, true> */
export const yes = { to: (n: number) => n + "yes" };
function fmt<U>(n: number, X: Unit<number, U> = implicit()): string { return X.to(n); }
export const r = [fmt<"km">(1), fmt<"mi">(2), fmt<1>(3), fmt<true>(4)];
`);
    expect(r).toEqual(["1km", "2mi", "3one", "4yes"]);
  });

  const CONV_OR = `${CONV}
interface Animal { name: string } interface Dog extends Animal { bark: string }
interface Page { items: string[]; total: number }
function convOr<A, B>(a: A, d: B, C: Conv<A, B> = implicit()): B { return a ? C.conv(a) : d; }
/** @impl Conv<string, string[]> */
export const words: Conv<string, string[]> = { conv: (s) => s.split(" ") };
/** @impl Conv<number, string> */
export const text: Conv<number, string> = { conv: (n) => "t" + n };
/** @impl Conv<Date, Page> */
export const page: Conv<Date, Page> = { conv: () => ({ items: ["a"], total: 1 }) };
`;

  it.each([
    ["an empty list", `const w: string[] = convOr("a b", []);`, ["a", "b"]],
    ["null", `const w: string | null = convOr(1, null);`, "t1"],
    ["undefined", `const w: string | undefined = convOr(1, undefined);`, "t1"],
    ["a wider union", `const w = convOr(1, null as string | null);`, "t1"],
    ["any", `const w = convOr(1, JSON.parse("0"));`, "t1"],
    [
      "an object holding an empty list",
      `const w: Page = convOr(new Date(0), { items: [], total: 0 });`,
      { items: ["a"], total: 1 },
    ],
    [
      "a supertype",
      `/** @impl Conv<boolean, Dog> */
export const dog: Conv<boolean, Dog> = { conv: () => ({ name: "Rex", bark: "w" }) };
const w = convOr(true, { name: "" } as Animal).name;`,
      "Rex",
    ],
  ])("two type parameters: an argument that is %s", (_what, use, expected) => {
    expect(
      results(`${CONV_OR}${use}
export const r = w;
`)
    ).toEqual(expected);
  });

  it.each([
    [
      "gives less than the call's type",
      `/** @impl Conv<boolean, Animal> */
export const animal: Conv<boolean, Animal> = { conv: () => ({ name: "Rex" }) };
export const r = convOr(true, { name: "", bark: "" } as Dog).bark;`,
      "Conv<boolean, Dog>",
    ],
    [
      "gives less than the call's type, which may be null",
      `/** @impl Conv<boolean, Animal> */
export const animal: Conv<boolean, Animal> = { conv: () => ({ name: "Rex" }) };
export const r = convOr(true, null as Dog | null)?.bark;`,
      "Conv<boolean, Dog | null>",
    ],
    [
      "takes less than the call's type",
      `interface Sink<A, B> { put(a: A, b: B): string }
/** @impl Sink<number, string> */
export const up: Sink<number, string> = { put: (a, b) => a + b.toUpperCase() };
function sink<A, B>(a: A, X: Sink<A, B> = implicit()): (b: B) => string { return (b) => X.put(a, b); }
export const r = sink<number, string | number>(1)(5);`,
      "Sink<number, string | number>",
    ],
  ])("two type parameters: an instance that %s isn't used", (_what, use, asked) => {
    const t = transform({ "main.ts": CONV_OR + use });
    expect(t.errors).toHaveLength(1);
    expect(t.errors[0]).toContain(`No instance found for \`${asked}\``);
  });

  it("two type parameters: an exact instance is preferred, and two others are ambiguous", () => {
    const wide = `${CONV_OR}/** @impl Conv<number, string | null> */
export const none: Conv<number, string | null> = { conv: () => null };
`;
    expect(
      results(`${wide}const a: string | null = conv(1), b: string = conv(1);
export const r = [a, b];
`)
    ).toEqual([null, "t1"]);
    const t = transform({
      "main.ts": `${wide}export const r: string | null | undefined = conv(1);\n`,
    });
    expect(t.errors).toHaveLength(1);
    expect(t.errors[0]).toContain(
      "Ambiguous Conv instance for 'number, string | null | undefined'"
    );
  });

  it("two type parameters: another module's instances that aren't exported aren't ambiguous", () => {
    const t = transform({
      "conv.ts": `export interface Conv<A, B> { conv(a: A): B }
/** @impl Conv<number, string> */
const a: Conv<number, string> = { conv: () => "a" };
/** @impl Conv<number, string> */
const b: Conv<number, string> = { conv: () => "b" };
export const both = [a, b];
`,
      "main.ts": `import { implicit } from "typesugar";
import type { Conv } from "./conv";
import "./conv";
function conv<A, B>(a: A, C: Conv<A, B> = implicit()): B { return C.conv(a); }
export const r = conv<number, string>(1);
`,
    });
    expect(t.errors).toHaveLength(1);
    expect(t.errors[0]).toContain("No instance found for `Conv<number, string>`");
  });

  it("a typeclass over a generic type named without its arguments", () => {
    const r = results(`import { implicit } from "typesugar";
interface Box<T> { value: T }
interface Pair<T> { a: T; b: T }
/** @typeclass */
interface Mapper<F> { map<A, B>(fa: F<A>, f: (a: A) => B): F<B> }
/** @impl Mapper<Box> */
export const mapBox = { map: (fa: any, f: any) => ({ value: f(fa.value) }) };
/** @impl Mapper<Pair> */
export const mapPair = { map: (fa: any, f: any) => ({ a: f(fa.a), b: f(fa.b) }) };
function lift<F>(fa: any, M: Mapper<F> = implicit()) { return M.map(fa, (x: number) => x + 1); }
function pair(p: Pair<number>, M: Mapper<Pair> = implicit()) { return M.map(p, (x) => x + 1); }
function both(b: Box<number>, p: Pair<number>, M: Mapper<Box> = implicit()) {
  return [M.map(b, (x) => x + 1), pair(p)];
}
export const r = [lift<Box>({ value: 1 }), ...both({ value: 1 }, { a: 1, b: 2 })];
`);
    expect(r).toEqual([{ value: 2 }, { value: 2 }, { a: 2, b: 3 }]);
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

  const NARROWED = `${HEAD}
const loud: Show<string> = { show: (a) => "LOUD:" + a };
/** @impl Show<any> */
export const showAny: Show<any> = { show: (a) => "any:" + a };
function item<A>(o: { v: A }, S: Show<A> = implicit()): string { return S.show(o.v); }
`;

  it.each([
    ["checked for undefined", "return a === undefined ? '' : item({ v: a });"],
    ["checked for truth", "return a ? item({ v: a }) : '';"],
    [
      "found in a list",
      "const h = [a].find(() => true); return h === undefined ? '' : item({ v: h });",
    ],
    [
      "checked with typeof",
      "return typeof a === 'string' || typeof a === 'number' ? item({ v: a }) : '';",
    ],
    ["read through any", "return item({ v: JSON.parse(JSON.stringify(a)) });"],
  ])("a value that is %s", (_what, body) => {
    const r = results(`${NARROWED}
function outer<A>(a: A, S: Show<A> = implicit()): string { ${body} }
export const r = [outer(1), outer("x", loud)];
`);
    expect(r).toEqual(["num:1", "LOUD:x"]);
  });

  it("an awaited value", async () => {
    const r = results(`${NARROWED}
async function outer<A>(load: () => Promise<A>, S: Show<A> = implicit()): Promise<string> {
  return item({ v: await load() });
}
export const r = Promise.all([outer(async () => 1), outer(async () => "x", loud)]);
`);
    expect(await r).toEqual(["num:1", "LOUD:x"]);
  });

  it("a narrowed value whose type an outer function's parameter extends", () => {
    const r = results(`${NARROWED}
function outer<A, B extends A>(a: A, b: B, S: Show<A> = implicit(), T: Show<B> = implicit()): string {
  return (a ? item({ v: a }) : "") + (b ? item({ v: b }) : "");
}
export const r = outer("a", "b", { show: () => "S" }, { show: () => "T" });
`);
    expect(r).toBe("ST");
  });

  it("a value read through any, which two of them could be for, is an error", () => {
    const t = transform({
      "main.ts": `${NARROWED}
function outer<A, B>(a: A, b: B, S: Show<A> = implicit(), T: Show<B> = implicit()): string {
  return item({ v: a as any });
}
export const r = outer(1, 2);
`,
    });
    expect(t.errors).toHaveLength(1);
    expect(t.errors[0]).toContain("could both be the Show that 'S' needs");
  });

  it("not for a value of a concrete type, which has an instance of its own", () => {
    const r = results(`${NARROWED}
interface Animal { name: string } interface Dog extends Animal { bark: string }
/** @impl Show<Dog> */
export const dog: Show<Dog> = { show: () => "dog" };
function outer(a: Animal, S: Show<Animal> = implicit()): string {
  const d: Dog = { name: "", bark: "" };
  return item({ v: d }) + item({ v: a as any });
}
export const r = outer({ name: "" }, { show: () => "animal" });
`);
    expect(r).toBe("dogany:[object Object]");
  });

  it("the second type argument of a narrowed value", () => {
    const r = results(`${HEAD}
interface Conv<A, B> { conv(a: A): B }
/** @impl Conv<string, string[]> */
export const words: Conv<string, string[]> = { conv: (s) => s.split(" ") };
function convOr<A, B>(a: A, d: B, C: Conv<A, B> = implicit()): B { return C.conv(a); }
function outer<A, B>(a: A, d: B, C: Conv<A, B> = implicit()): B { return d ? convOr(a, d) : d; }
export const r = outer("a b", ["z"]);
`);
    expect(r).toEqual(["a", "b"]);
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

  it("a spread that may pass the instance itself", () => {
    const r = results(`${HEAD}
const o = { f<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); } };
const wrap = (...args: [number, Show<number>?]): string => o.f(...args);
export const r = [wrap(1), wrap(2, { show: () => "mine" })];
`);
    expect(r).toEqual(["num:1", "mine"]);
  });

  it("a spread that may pass the instance itself, to a function that could be specialized", () => {
    const r = results(`${HEAD}
function f<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
const wrap = (...args: [number, Show<number>?]): string => f(...args);
export const r = [wrap(1), wrap(2, { show: () => "mine" })];
`);
    expect(r).toEqual(["num:1", "mine"]);
  });

  it("an instance passed after a spread with an optional element", () => {
    const r = results(`${HEAD}
function f(a: number | undefined, S: Show<number> = implicit()): string { return S.show(a ?? 0); }
const args: [number?] = [3];
export const r = f(...args, { show: (a) => "mine:" + a });
`);
    expect(r).toBe("mine:3");
  });

  it("a spread variable with an optional element before the instance", () => {
    const r = results(`${HEAD}
const o = { f<A>(a: A, n = 2, S: Show<A> = implicit()): string { return S.show(a) + "," + n; } };
const wrap = (...args: [number, number?]): string => o.f(...args);
export const r = [wrap(1), wrap(1, 5)];
`);
    expect(r).toEqual(["num:1,2", "num:1,5"]);
  });

  it.each([
    ["of a call's result", "[number, number?]"],
    ["that may pass the instance", "[number, number?, Show<number>?]"],
  ])("a spread %s that leaves two or more parameters open is an error", (what, type) => {
    const spread = what === "of a call's result" ? "args()" : "list";
    const t = transform({
      "main.ts": `${HEAD}
function f(a: number, b?: number, S: Show<number> = implicit()): string { return S.show(a); }
const list: ${type} = [1];
const args = (): ${type} => list;
export const r = f(...${spread});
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

  it.each([
    ["an ambient function", "declare function implicit<T = any>(): T;"],
    ["an ambient const", "declare const implicit: <T>() => T;"],
    ["a function that calls it", "function implicit<T>(): T { return given<T>(); }"],
    ["a const that names it", "const implicit = given;"],
    [
      "a function that calls it through a namespace",
      "function implicit<T>(): T { return sugar.implicit<T>(); }",
    ],
  ])("%s is", (_what, declaration) => {
    const r = results(`import { implicit as given } from "typesugar";
import * as sugar from "typesugar";
import type { Show } from "./show";
/** @impl Show<number> */
export const showNumber: Show<number> = { show: (a) => "num:" + a };
${declaration}
function f<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
export const r = f(1);
`);
    expect(r).toBe("num:1");
  });

  it.each([
    ["taken from a namespace", "const { implicit } = sugar;"],
    [
      "taken from a namespace under another name",
      "const { implicit: mine } = sugar, implicit = mine;",
    ],
    ["a function that casts what it gives", "const implicit = <T,>(): T => given<any>() as T;"],
  ])("one that is %s is", (_what, declaration) => {
    const r = results(`import { implicit as given } from "typesugar";
import * as sugar from "typesugar";
import type { Show } from "./show";
/** @impl Show<number> */
export const showNumber: Show<number> = { show: (a) => "num:" + a };
${declaration}
function f<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
export const r = f(1);
`);
    expect(r).toBe("num:1");
  });

  it.each([
    [
      "a module declared with it",
      `declare module "typesugar" { export function implicit<T = any>(): T; }`,
    ],
    ["a module declared without its exports", `declare module "typesugar";`],
  ])("one from %s is", (_what, shim) => {
    const r = results(
      `${HEAD}
function f<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
export const r = f(1);
`,
      { "shim.d.ts": shim + "\n" }
    );
    expect(r).toBe("num:1");
  });

  it("one that another file re-exports, also under another name, is", () => {
    const r = results(
      `${HEAD.replace("typesugar", "./sugar")}import { auto } from "./sugar";
function f<A>(a: A, S: Show<A> = auto()): string { return S.show(a); }
function g<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
function outer<A>(a: A, S: Show<A> = auto()): string { return f(a) + g(a); }
export const r = [f(1), g(2), outer(3), outer(4, { show: () => "mine" })];
`,
      { "sugar.ts": `export { implicit, implicit as auto } from "typesugar";\n` }
    );
    expect(r).toEqual(["num:1", "num:2", "num:3num:3", "minemine"]);
  });

  it("a method with that name isn't", () => {
    const r = results(
      `import type { Show } from "./show";
(globalThis as any).di = { implicit: () => ({ show: () => "di" }) };
/** @impl Show<number> */
export const showNumber: Show<number> = { show: (a) => "num:" + a };
function f<A>(a: A, S: Show<A> = di.implicit()): string { return S.show(a); }
export const r = f(1);
`,
      { "di.d.ts": "interface DI { implicit<T>(): T }\ndeclare const di: DI;\n" }
    );
    expect(r).toBe("di");
  });

  it("one that calls typesugar's and does more is an error at the call", () => {
    const t = transform({
      "main.ts": `${HEAD.replace("{ implicit }", "{ implicit as given }")}
function implicit<T>(): T { console.log("asked"); return given<T>(); }
function f<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
export const r = [f(1), f(2, showNumber)];
`,
    });
    expect(t.errors).toHaveLength(1);
    expect(t.errors[0]).toContain("'S' is not filled in here");
  });

  it("one with no code to look at is a warning at the call", () => {
    const t = transform({
      "sugar.d.ts": "export declare function implicit<T>(): T;\n",
      "main.ts": `${HEAD.replace("typesugar", "./sugar")}
function f<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
export const r = () => f(1);
`,
    });
    expect(t.errors).toEqual([]);
    expect(t.messages).toContain("'S' is not filled in here");
  });

  it("a global declared in the project's .d.ts is", () => {
    const r = results(
      `${HEAD.replace(`import { implicit } from "typesugar";\n`, "")}
function f<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
export const r = f(1);
`,
      { "globals.d.ts": "declare function implicit<T = any>(): T;\n" }
    );
    expect(r).toBe("num:1");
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
