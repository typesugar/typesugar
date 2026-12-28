/**
 * What an `= implicit()` parameter is filled with: the instance for the type
 * the checker gives the call, or an error at the call. Each case runs the
 * emitted JavaScript.
 */

import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import { transformCode } from "@typesugar/transformer-core";
import { mainOf, typecheck } from "./external-types-harness.js";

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

/**
 * The files every program shares (the standard library, `typesugar`'s
 * declarations), parsed once. The tests only change their own files.
 */
const parsed = new Map<string, ts.SourceFile | undefined>();

/** Transform every file in one program; errors per file, and the emitted code. */
function transform(files: Files, { strict = true } = {}) {
  const sources: Files = { "show.ts": SHOW, ...files };
  const text: Files = {};
  for (const [name, code] of Object.entries(sources)) text[`${ROOT}/${name}`] = code;
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict,
    noEmit: true,
    skipLibCheck: true,
  };
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (f, lv, ...rest) => {
    if (text[f] !== undefined) return ts.createSourceFile(f, text[f], lv, true);
    if (!parsed.has(f)) parsed.set(f, read(f, lv, ...rest));
    return parsed.get(f);
  };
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

  it("two type parameters: an instance for a type with the same fields is used, as for one", () => {
    const t = transform({
      "main.ts": `${CONV}interface Wanted { x: number }
interface Given { x: number }
/** @impl Conv<Given, string> */
export const given: Conv<Given, string> = { conv: (a) => "given" + a.x };
const w: Wanted = { x: 1 };
export const r = conv<Wanted, string>(w);
`,
    });
    expect(t.errors).toEqual([]);
  });

  it("two type parameters: an instance for a subtype isn't used", () => {
    const t = transform({
      "main.ts": `${CONV}interface Wanted { x: number }
interface Given extends Wanted { y: number }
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

  const ITEMS = (tag: string) => `${HEAD}
interface Item { x: number }
/** @impl Show<${tag}> */
export const items = { show: (a: any) => "items" };
function f<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
`;

  it("an instance whose members take any type is for the one that its tag names", () => {
    expect(results(`${ITEMS("Item[]")}export const r = f([{ x: 1 }] as Item[]);`)).toBe("items");
    const t = transform({ "main.ts": `${ITEMS("Item[]")}export const r = f([true]);` });
    expect(t.errors).toHaveLength(1);
    expect(t.errors[0]).toContain("No instance found for `Show<boolean[]>`");
    expect(t.messages).not.toContain("Annotate it");
  });

  it("and is named if its tag can't be compared", () => {
    const t = transform({
      "main.ts": `${ITEMS('Item["x"][]')}export const r = f([1]);`,
    });
    expect(t.errors).toHaveLength(1);
    expect(t.messages).toContain("Annotate it: const items: Show<Item[");
  });

  it("but not one that is derived, which has no tag", () => {
    const main = `import { derived, implicit } from "typesugar";
/** @typeclass */ interface Conv<A, B> { conv(a: A): B }
export const c: Conv<number, string> = derived();
function conv<A, B>(a: A, C: Conv<A, B> = implicit()): B { return C.conv(a); }
export const r: string = conv<number, string>(1);
`;
    const { messages } = transform({ "main.ts": main });
    expect(messages).toContain("No instance found for `Conv<number, string>`");
    expect(messages).not.toContain("its tag");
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

  const SINK = `${HEAD}
interface Sink<A, B> { put(a: A, b: B): string }
`;
  it.each([
    ["B | readonly B[]", `"s"`, `"s" as string | number`],
    ["Record<string, B>", `{ x: "s" }`, `{ x: "s" } as Record<string, string | number>`],
    ["{ [k: string]: B }", `{ x: "s" }`, `{ x: "s" } as Record<string, string | number>`],
    ["B | (() => B)", `"s"`, `"s" as string | number`],
    ["B | PromiseLike<B>", `"s"`, `"s" as string | number`],
    ["(b: B) => void", `(s: string) => {}`, `(s: string | number) => {}`],
  ])("two type parameters: an instance has to take what a %s passes", (type, value, wider) => {
    const put = `function put<A, B>(a: A, b: ${type}, C: Sink<A, B> = implicit()): string {
  return C.put(a, "s" as B);
}`;
    expect(
      results(`${SINK}/** @impl Sink<number, string | number> */
export const wide: Sink<number, string | number> = { put: (a, b) => a + ":" + b };
${put}
export const r = put(1, ${value});
`)
    ).toBe("1:s");
    const t = transform({
      "main.ts": `${SINK}/** @impl Sink<number, string> */
export const narrow: Sink<number, string> = { put: (a, b) => a + b.trim() };
${put}
export const r = put(1, ${wider});
`,
    });
    expect(t.errors).toHaveLength(1);
    expect(t.errors[0]).toContain("No instance found for `Sink<number, string | number>`");
  });

  it("two type parameters: a callback that only takes one fixes nothing without an annotation", () => {
    const r = results(`${CONV_OR}
function each<A, B>(a: A, use: (b: B) => string, C: Conv<A, B> = implicit()): string {
  return use(C.conv(a));
}
export const r = each(1, (s) => "u" + s);
`);
    expect(r).toBe("ut1");
  });

  it("two type parameters: an instance that gives and takes the type isn't used for a wider one", () => {
    const t = transform({
      "main.ts": `${HEAD}
interface Foo { f: string }
interface Field<R, V> { get(r: R): V; set(r: R, v: V): R }
/** @impl Field<Foo, string> */
export const f: Field<Foo, string> = { get: (r) => r.f, set: (_r, v) => ({ f: v.trim() }) };
function update<A, B>(a: A, b: B, C: Field<A, B> = implicit()): A { return C.set(a, b); }
const foo: Foo = { f: "" };
export const r = [update(foo, "x"), () => update(foo, undefined as string | undefined)];
`,
    });
    expect(t.errors).toHaveLength(1);
    expect(t.errors[0]).toContain("No instance found for `Field<Foo, string | undefined>`");
  });

  it("a type parameter with a default is compared too", () => {
    const RES = `${HEAD}
interface Res<A, E = Error> { fail(a: A, e: E): string }
/** @impl Res<number> */
export const error: Res<number> = { fail: (_a, e) => "error:" + e.message };
function fail<A, E>(a: A, e: E, R: Res<A, E> = implicit()): string { return R.fail(a, e); }
`;
    const r = results(`${RES}/** @impl Res<number, string> */
export const text: Res<number, string> = { fail: (_a, e) => "text:" + e.trim() };
export const r = [fail(1, "s"), fail(1, new Error("x"))];
`);
    expect(r).toEqual(["text:s", "error:x"]);
    const t = transform({
      "main.ts": `${RES}export const r = fail(1, "s");
`,
    });
    expect(t.errors).toHaveLength(1);
    expect(t.errors[0]).toContain("No instance found for `Res<number, string>`");
  });

  it("an instance annotated with an alias is for what the alias stands for", () => {
    const r = results(`${CONV}
type FromText<B> = Conv<string, B>;
/** @impl */ export const same: FromText<string> = { conv: (s) => "same:" + s };
/** @impl Conv<string, number> */
export const size: FromText<number> = { conv: (s) => s.length };
const s: string = "abc";
const n: number = conv(s), t: string = conv(s);
export const r = [n, t];
`);
    expect(r).toEqual([3, "same:abc"]);
    const t = transform({
      "main.ts": `${HEAD}
type ShowList<A> = Show<A[]>;
/** @impl */ export const flags: ShowList<boolean> = { show: (a) => "flags:" + a.length };
function f<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
export const r = [f([true]), () => f(true)];
`,
    });
    expect(t.errors).toHaveLength(1);
    expect(t.errors[0]).toContain("No instance found for `Show<boolean>`");
  });

  it("two type parameters: an exact instance that isn't exported doesn't hide one that is", () => {
    const r = results(
      `import { implicit } from "typesugar";
import type { Conv } from "./conv";
import "./hidden";
import "./text";
function conv<A, B>(a: A, C: Conv<A, B> = implicit()): B { return C.conv(a); }
export const r: string | null = conv(1);
`,
      {
        "conv.ts": "export interface Conv<A, B> { conv(a: A): B }\n",
        "hidden.ts": `import type { Conv } from "./conv";
/** @impl Conv<number, string | null> */
const hidden: Conv<number, string | null> = { conv: () => "hidden" };
export const used = hidden;
`,
        "text.ts": `import type { Conv } from "./conv";
/** @impl Conv<number, string> */
export const text: Conv<number, string> = { conv: () => "text" };
`,
      }
    );
    expect(r).toBe("text");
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
    expect(t.errors[0]).toMatch(
      /TS9052.*Two instances fit Conv<number, string \| null \| undefined> equally well/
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

  it.each([
    ["Partial<B>", "p: Partial<B>"],
    ["Readonly<B>", "p: Readonly<B>"],
    ["keyof B", "p: B, k?: keyof B"],
    ["a conditional type", "p: B extends object ? B : never"],
  ])("two type parameters: a member that uses one through %s", (_what, params) => {
    const r = results(`import { implicit } from "typesugar";
interface Foo { f: number; g: string }
interface Patch<A, B> { apply(a: A, ${params}): string }
/** @impl Patch<number, Foo> */
export const patchFoo: Patch<number, Foo> = { apply: (a, p) => a + JSON.stringify(p) };
function patch<A, B>(a: A, p: B, C: Patch<A, B> = implicit()): string {
  return C.apply(a, p as never);
}
export const r = patch(1, { f: 1, g: "x" });
`);
    expect(r).toBe('1{"f":1,"g":"x"}');
  });

  it("two type parameters: an instance for another type, used through Partial, isn't used", () => {
    const { errors } = transform({
      "main.ts": `import { implicit } from "typesugar";
interface Patch<A, B> { apply(a: A, p: Partial<B>): string }
/** @impl Patch<number, { f: string }> */
export const other: Patch<number, { f: string }> = { apply: () => "other" };
function patch<A, B>(a: A, p: B, C: Patch<A, B> = implicit()): string { return C.apply(a, p); }
export const r = patch(1, { f: 1 });
`,
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("TS9001");
  });

  it.each([
    ["an empty list", "b: B[]", "[]"],
    ["null", "b: B | null", "null"],
    ["a new Set()", "b: Set<B>", "new Set()"],
    ["a value of a type for nothing", "b: Opt<B>", "none"],
    ["an object without the value", "b: Opt<B>", "{ some: false }"],
  ])("two type parameters: %s fixes nothing", (_what, parameter, value) => {
    const r = results(`import { implicit } from "typesugar";
type Opt<T> = { some: true; value: T } | { some: false };
const none: Opt<never> = { some: false };
interface Codec<A, B> { encode(a: A): B; decode(b: B): A }
/** @impl Codec<number, string> */
export const codec: Codec<number, string> = { encode: (a) => "e" + a, decode: (b) => b.length };
function f<A, B>(a: A, ${parameter}, C: Codec<A, B> = implicit()): B { return C.encode(a); }
export const r = [f(1, ${value})];
`);
    expect(r).toEqual(["e1"]);
  });

  it("two type parameters: a value that holds an unknown fixes the type", () => {
    const { errors } = transform({
      "main.ts": `import { implicit } from "typesugar";
type Opt<T> = { some: true; value: T } | { some: false };
interface Sink<A, B> { put(a: A, b: B): string }
/** @impl Sink<number, string> */
export const sink: Sink<number, string> = { put: (a, b) => a + b.trim() };
function put<A, B>(a: A, b: Opt<B>, C: Sink<A, B> = implicit()): string { return b.some ? C.put(a, b.value) : ""; }
export const r = put(1, { some: true, value: 2 } as Opt<unknown>);
`,
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("Sink<number, unknown>");
  });

  it("two type parameters: an unknown in a declared type fixes the type too", () => {
    const { errors } = transform({
      "main.ts": `import { implicit } from "typesugar";
interface Row { v: unknown }
interface Sink<A, B> { put(a: A, b: B): string }
/** @impl Sink<number, string> */
export const sink: Sink<number, string> = { put: (a, b) => a + b.trim() };
function put<A, B>(a: A, w: { v: B }, C: Sink<A, B> = implicit()): string { return C.put(a, w.v); }
const row: Row = { v: 5 };
export const r = put(1, row);
`,
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("Sink<number, unknown>");
  });

  it("two type parameters: an instance without an annotation that gives a record", () => {
    const r = results(`import { implicit } from "typesugar";
interface Group<A, B> { by(a: A): Record<string, B> }
/** @impl Group<number, string> */
export const group = { by: (a: number): Record<string, string> => ({ k: "g" + a }) };
function by<A, B>(a: A, G: Group<A, B> = implicit()): Record<string, B> { return G.by(a); }
const one: number = 1;
const all: Record<string, string> = by(one);
export const r = all.k;
`);
    expect(r).toBe("g1");
  });

  it("two type parameters: a member that isn't followed counts beside one that is", () => {
    const { errors } = transform({
      "main.ts": `import { implicit } from "typesugar";
interface Animal { name: string } interface Dog extends Animal { bark: number }
interface Repo<K, E> { find(k: K): Readonly<E>; save(e: E): string }
/** @impl Repo<number, Animal> */
export const animals: Repo<number, Animal> = { find: () => ({ name: "a" }), save: (e) => e.name };
function get<K, E>(k: K, e: E, R: Repo<K, E> = implicit()): Readonly<E> { return R.find(k); }
const dog: Dog = { name: "d", bark: 1 };
export const r = get(1, dog);
`,
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("Repo<number, Dog>");
  });

  it("two type parameters: a member's second overload counts", () => {
    const r = results(`import { implicit } from "typesugar";
interface Over<A, B> { put(a: A): string; put(a: A, b: B): string }
/** @impl Over<number, string | null> */
export const over: Over<number, string | null> = { put: (a: number, b?: string | null) => a + "," + b };
function put<A, B>(a: A, b: B, C: Over<A, B> = implicit()): string { return C.put(a, b); }
export const r = put(1, "x");
`);
    expect(r).toBe("1,x");
  });

  it.each([
    ["an optional parameter", "b?: B", "put(1)"],
    ["an optional property", "o: { b?: B } = {}, b = o.b", "put(1)"],
    ["an optional property of an argument", "o: { b?: B }, b = o.b", "put(1, {})"],
  ])("two type parameters: %s that the call leaves out fixes nothing", (_what, params, call) => {
    const r = results(`import { implicit } from "typesugar";
interface Sink<A, B> { put(a: A, b?: B): string }
/** @impl Sink<number, string> */
export const sink: Sink<number, string> = { put: (a, b) => a + "-" + (b ?? "") };
function put<A, B>(a: A, ${params}, C: Sink<A, B> = implicit()): string { return C.put(a, b); }
export const r = ${call};
`);
    expect(r).toBe("1-");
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

  it.each([
    ["any", "item({ v: JSON.parse(JSON.stringify(a)) })"],
    ["a list of any", "list(JSON.parse(JSON.stringify([a])) as any[])", "Show<A[]>"],
    ["any, for a parameter that is a list", "first(JSON.parse(JSON.stringify([a])))"],
    ["any, for a list before an a?: A that is left out", "most(JSON.parse(JSON.stringify([a])))"],
    ["any in a record", "last({ k: a } as Record<string, any>)"],
    ["any in a readonly object", "ro({ v: a as any })"],
  ])("a value inside another of type %s, with a warning", (_what, call, wanted = "Show<A>") => {
    const t = transform({
      "main.ts": `${HEAD}
function f<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
function item<A>(o: { v: A }, S: Show<A> = implicit()): string { return S.show(o.v); }
function first<A>(xs: readonly A[], S: Show<A> = implicit()): string { return S.show(xs[0]); }
function list<A>(xs: A[], S: Show<A[]> = implicit()): string { return S.show(xs); }
function most<A>(xs: A[], a?: A, S: Show<A> = implicit()): string { return S.show(xs[0]); }
function last<A>(o: Record<string, A>, S: Show<A> = implicit()): string { return S.show(o.k); }
function ro<A>(o: Readonly<{ v: A }>, S: Show<A> = implicit()): string { return S.show(o.v); }
function outer<A>(a: A, S: ${wanted}): string;
function outer<A>(a: A, S: ${wanted} = implicit()): string { return ${call}; }
export const r = outer("x", { show: (a: unknown) => "mine:" + a });
`,
    });
    expect(t.errors).toEqual([]);
    expect(t.messages).toContain("without knowing that it is the right one");
    expect(run(t.code).r).toBe("mine:x");
  });

  it.each([
    ["a constant without one", "opt(none)", true],
    ["an object literal without one", "opt({ some: false })", true],
    ["an empty set", "set(new Set<never>())", true],
    ["an empty list, without strictNullChecks", "list([])", false],
  ])("a value that has no A in it: %s", (_what, call, strict) => {
    const t = transform(
      {
        "main.ts": `${HEAD}
type Opt<T> = { some: true; v: T } | { some: false };
const none: Opt<never> = { some: false };
function opt<A>(x: Opt<A>, S: Show<A> = implicit()): string { return S.show(null as any); }
function set<A>(x: Set<A>, S: Show<A> = implicit()): string { return S.show(null as any); }
function list<A>(x: A[], S: Show<A> = implicit()): string { return S.show(null as any); }
function outer<A>(a: A, S: Show<A>): string;
function outer<A>(a: A, S: Show<A> = implicit()): string { return ${call}; }
export const r = outer("x", { show: () => "mine" });
`,
      },
      { strict }
    );
    expect(t.errors).toEqual([]);
    expect(t.messages).not.toContain("without knowing");
    expect(run(t.code).r).toBe("mine");
  });

  it("a value of type any inside another is an error when an instance for any is in scope too", () => {
    const t = transform({
      "main.ts": `${NARROWED}
function outer<A>(a: A, S: Show<A> = implicit()): string { return item({ v: JSON.parse("1") }); }
export const r = outer(1);
`,
    });
    expect(t.errors).toHaveLength(1);
    expect(t.errors[0]).toContain("'S' and 'showAny' could both be the Show");
  });

  it("a value of type any passed itself gets an instance for any, or none", () => {
    const code = (head: string) => ({
      "main.ts": `${head}
function f<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
function outer<A>(a: A, S: Show<A> = implicit()): string { return f(JSON.parse('"x"')); }
export const r = outer(1);
`,
    });
    const withAny = transform(code(NARROWED));
    expect(withAny.errors).toEqual([]);
    expect(run(withAny.code).r).toBe("any:x");
    const { errors } = transform(code(HEAD));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("TS9001");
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

  it("an empty list, or null, of the enclosing function's type", () => {
    const r = results(`${HEAD}
function count<A>(xs: A[], S: Show<A[]> = implicit()): string {
  return xs.length === 0 ? S.show(xs) : count(xs.slice(1)) + count([]);
}
function opt<A>(a: A | null, S: Show<A> = implicit()): string { return a === null ? "-" : S.show(a); }
function both<A>(a: A, S: Show<A> = implicit()): string { return opt(null) + opt(a); }
const lengths: Show<number[]> = { show: (xs) => "L" + xs.length };
export const r = [count([1], lengths), both(1)];
`);
    expect(r).toEqual(["L0L0", "-num:1"]);
  });

  it.each([
    ["an optional field more", "{ n: number }", "{ n: number; by?: string }"],
    ["an optional field more, inside", "{ a: { n: number } }", "{ a: { n: number; by?: string } }"],
    ["a field of type any", "{ n: any }", "{ n: number }"],
    [
      "a function's optional parameter more",
      "(n: number) => void",
      "(n: number, s?: string) => void",
    ],
  ])("not for a type written out with %s", (_what, own, value) => {
    const { errors } = transform({
      "main.ts": `import { implicit } from "typesugar";
interface Eq<A> { equals(a: A, b: A): boolean }
function same<A>(a: A, b: A, E: Eq<A> = implicit()): boolean { return E.equals(a, b); }
export function outer(v: ${value}, E: Eq<${own}> = implicit()): boolean { return same(v, v); }
`,
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("TS9001");
  });

  it("for a type written out with the same fields in another order", () => {
    const { errors } = transform({
      "main.ts": `${HEAD}
function f<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
export function outer(
  v: { a: 1; f(n: number): string; [k: string]: unknown },
  S: Show<{ [k: string]: unknown; f(n: number): string; a: 1 }> = implicit()
): string { return f(v); }
`,
    });
    expect(errors).toEqual([]);
  });

  it.each([
    ["an object literal", "{ s: string }", '{ s: "x" }'],
    ["a function", "(n: number) => string", "(n: number) => String(n)"],
  ])("for the value of %s", (_what, own, value) => {
    const { errors } = transform({
      "main.ts": `${HEAD}
const value = ${value};
function f<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
export function outer(S: Show<${own}> = implicit()): string { return f(value); }
`,
    });
    expect(errors).toEqual([]);
  });

  it("a value of type unknown isn't one of type any, whatever else the call passes", () => {
    const r = results(`${HEAD}
/** @impl Show<unknown> */
export const showUnknown: Show<unknown> = { show: (a) => "unknown:" + a };
function log<A>(context: any, a: A, S: Show<A> = implicit()): string { return S.show(a); }
function outer<A>(context: any, e: unknown, a: A, S: Show<A> = implicit()): string {
  return log(context, e) + log(context, a);
}
export const r = outer({}, "e", 1);
`);
    expect(r).toBe("unknown:enum:1");
  });

  it("a method of a Box<any> inside a Box<A> asks for any, not for A", () => {
    const code = (instance: string) => ({
      "main.ts": `import { implicit } from "typesugar";
import type { Show } from "./show";
${instance}
class Box<A> {
  constructor(readonly v: A) {}
  show(S: Show<A> = implicit()): string { return S.show(this.v); }
  both(o: Box<any>, S: Show<A> = implicit()): string { return o.show() + S.show(this.v); }
}
`,
    });
    const { errors } = transform(code(""));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("TS9001");
    const withAny = transform(
      code(`/** @impl Show<any> */\nexport const showAny: Show<any> = { show: (a) => "any:" + a };`)
    );
    expect(withAny.errors).toEqual([]);
    expect(withAny.code["main.ts"]).toContain("o.show(showAny)");
  });

  it.each([
    ["a renamed key of a pattern", "pick(x, ({ t: q }) => q)"],
    ["a label", "pick(x, () => { lab: for (;;) break lab; return x; })"],
  ])("%s in the call isn't taken for the binding of a let: block", (_what, call) => {
    const { errors, messages, code } = transform({
      "main.ts": `${HEAD}
function pick<A>(x: { t: any }, get: (o: { t: any }) => A, S: Show<A> = implicit()): string {
  return S.show(get(x));
}
export function outer<A>(x: any, a: A, S: Show<A> = implicit()): string { return ${call}; }
`,
    });
    expect(errors).toEqual([]);
    expect(messages).toContain("without knowing that it is the right one");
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

describe("= implicit(): an instance for a type with fewer fields", () => {
  const program = (instances: string, parameter: string, call: string) => `
import { implicit } from "typesugar";
interface Eq<A> { equals(a: A, b: A): boolean }
interface Note { n: number }
interface Memo { n: number; by?: string }
interface Twin { by?: string; n: number }
interface Box<T> { v: T }
${instances}
function g<A>(${parameter} = implicit()): string { return E.equals.name; }
const memo: Memo = { n: 1, by: "x" };
export const r = ${call};
`;
  const instance = (type: string, name: string) =>
    `/** @impl Eq<${type}> */ export const ${name}: Eq<${type}> = { equals: function ${name}() { return true; } };\n`;

  it.each([
    ["Note[]", "a: A, E: Eq<A[]>", "g(memo)", "Memo[]"],
    ["{ n: number }[]", "a: A, E: Eq<A[]>", "g(memo)", "Memo[]"],
    ["{ n: number }[]", "a: A, E: Eq<A[]>", "g(memo as { n: number; by?: string })", "by?: string"],
    ["Box<Note>", "a: A, E: Eq<Box<A>>", "g(memo)", "Box<Memo>"],
    ["Note", "o: { v: A }, E: Eq<A>", "g({ v: memo })", "Memo"],
    ["Note", "xs: A[], E: Eq<A>", "g([memo])", "Memo"],
    ["Note", "xs: A[], a?: A, E: Eq<A>", "g([memo])", "Memo"],
    ["Note", "a?: A, E: Eq<A>", "g(memo)", "Memo"],
    ["Note", "get: () => A, E: Eq<A>", "g(() => memo)", "Memo"],
    ["Note", "a: Memo, E: Eq<Memo>", "g(memo)", "Memo"],
  ])("%s isn't used by f<A>(%s)", (type, parameter, call, wanted) => {
    const { errors, messages } = transform({
      "main.ts": program(instance(type, "near"), parameter, call),
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("TS9001");
    expect(errors[0]).toContain(wanted);
    expect(messages).toContain("`near` is for ");
  });

  it.each([
    ["Memo[]", "a: A, E: Eq<A[]>", "g(memo)"],
    ["Twin[]", "a: A, E: Eq<A[]>", "g(memo)"],
    ["{ by?: string; n: number }", "o: { v: A }, E: Eq<A>", "g({ v: memo })"],
  ])("%s, which has the same fields, is used by f<A>(%s)", (type, parameter, call) => {
    const main = program(instance("Note[]", "near") + instance(type, "own"), parameter, call);
    expect(results(main)).toBe("own");
  });

  it("a generic type's bare name is its default instantiation there too", () => {
    const r = results(`import { implicit } from "typesugar";
interface Eq<A> { equals(a: A, b: A): boolean }
interface Box<T = number> { v: T }
/** @impl Eq<Box> */
export const eqBox = { equals: (a: Box, b: Box) => a.v === b.v };
function g<A>(a: A, b: A, E: Eq<Box<A>> = implicit()): boolean { return E.equals({ v: a }, { v: b }); }
const one: number = 1;
export const r = [g(one, one), g(one, 2)];
`);
    expect(r).toEqual([true, false]);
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

  it("a spread property, unless it is a getter", () => {
    const G = `${HEAD}
const o = { g<A>(a: A, n = 2, S: Show<A> = implicit()): string { return S.show(a) + "," + n; } };
`;
    const r = results(`${G}
class Job {
  constructor(readonly args: [number, number?]) {}
  run(): string { return o.g(...this.args); }
}
const held = { job: new Job([4, 5]) };
export const r = [new Job([1]).run(), o.g(...held.job.args)];
`);
    expect(r).toEqual(["num:1,2", "num:4,5"]);
    const t = transform({
      "main.ts": `${G}
class Job {
  get args(): [number, number?] { return [1]; }
  run(): string { return o.g(...this.args); }
}
export const r = () => new Job().run();
`,
    });
    expect(t.errors.join("\n")).toContain("the implicit parameter 'S' can't be filled");
  });

  it("a spread that may pass the instance, and what comes before it", () => {
    const r = results(`${HEAD}
const o = { f(a: number, b = 7, S: Show<number> = implicit(), c = 8): string { return S.show(a) + "," + b + "," + c; } };
const wrap = (...args: [number, number?, Show<number>?, number?]): string => o.f(...args);
export const r = [wrap(1), wrap(2, 3), wrap(4, 5, { show: () => "mine" }, 6)];
`);
    expect(r).toEqual(["num:1,7,8", "num:2,3,8", "mine,5,6"]);
  });

  it("a spread of a call's result that leaves two or more parameters open is an error", () => {
    const t = transform({
      "main.ts": `${HEAD}
function f(a: number, b?: number, S: Show<number> = implicit()): string { return S.show(a); }
const args = (): [number, number?] => [1];
export const r = f(...args());
`,
    });
    expect(t.errors.join("\n")).toContain("the implicit parameter 'S' can't be filled");
  });

  it("nothing for the parameters after the instance", () => {
    const r = results(`${HEAD}
const o = {
  rest(S: Show<number> = implicit(), ...xs: number[]): string { return xs.map((x) => S.show(x)).join(); },
  count(S: Show<number> = implicit(), n = 1): string { return S.show(arguments.length); },
};
export const r = [o.rest(), o.count()];
`);
    expect(r).toEqual(["", "num:1"]);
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

  it("one that calls typesugar's and does more is an error where it is the default", () => {
    const t = transform({
      "main.ts": `${HEAD.replace("{ implicit }", "{ implicit as given }")}
function implicit<T>(): T { console.log("asked"); return given<T>(); }
function f<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
export const r = [f(1), f(2, showNumber)];
`,
    });
    expect(t.errors).toHaveLength(1);
    expect(t.errors[0]).toContain("[TS9016] No call can fill in `S`");
  });

  const GIVEN = `import { implicit } from "typesugar";
import * as sugar from "typesugar";
import type { Show } from "./show";
/** @impl Show<number> */
export const showNumber: Show<number> = { show: (a) => "num:" + a };
`;

  it.each([
    ["a property", "const given = { get: implicit };"],
    ["a shorthand property", "const get = implicit; const given = { get };"],
    ["a method", "const given = { get<T>(): T { return implicit<T>(); } };"],
    ["a static method", "class given { static get<T>(): T { return implicit<T>(); } }"],
    ["a static property", "class given { static get = sugar.implicit; }"],
    [
      "a function expression",
      "const given = { get: function <T>(): T { return implicit<T>(); } };",
    ],
  ])("%s that only stands for it is", (_what, declaration) => {
    const r = results(`${GIVEN}${declaration}
function f<A>(a: A, S: Show<A> = given.get()): string { return S.show(a); }
export const r = f(1);
`);
    expect(r).toBe("num:1");
  });

  it.each([
    ["that may call it", "", "a: A, S: Show<A> = cfg.S ?? implicit()"],
    [
      "that calls a method which a subclass can replace",
      "class Given { get<T>(): T { return implicit<T>(); } } const given = new Given();",
      "a: A, S: Show<A> = given.get()",
    ],
    ["in a pattern", "", "a: A, { S = implicit() }: { S?: Show<A> } = {}"],
    ["in a list", "", "a: A, [S = implicit()]: Show<A>[]"],
    ["under another key", "", `a: A, { "the-show": S = implicit() }: { "the-show"?: Show<A> }`],
    [
      "in a nested pattern",
      "",
      "a: A, { deps: { S = implicit() } = {} }: { deps?: { S?: Show<A> } }",
    ],
    ["in a pattern's default", "", "a: A, { S }: { S: Show<A> } = { S: implicit() }"],
  ])("a default %s is an error where it is written, with or without calls", (_, before, params) => {
    const t = transform({
      "main.ts": `${GIVEN}const cfg: { S?: Show<any> } = {};
${before}
export function f<A>(${params}): string { return S.show(a); }
`,
    });
    expect(t.errors).toHaveLength(1);
    expect(t.errors[0]).toMatch(/\[TS9016\] No call can fill in `(S|\{ S \})`/);
  });

  it.each([
    ["without it", "(a: number) => string", 1],
    ["with one that calls don't fill in", "(a: number, S?: Show<number>) => string", 1],
    ["with one that they do", "(a: number, S?: Implicit<Show<number>>) => string", 0],
    ["with one that every call passes", "(a: number, S: Show<number>) => string", 0],
    [
      "that is a union of others",
      `((a: number, S?: Show<number>) => string) | ((a: 1 | "x", S?: Show<number>) => string)`,
      1,
    ],
    [
      "that is a union, of which one doesn't have it",
      `((a: any, S: Show<number>) => string) | ((a: number) => string)`,
      1,
    ],
    ["that is a union of one without it and a string", `((a: number) => string) | string`, 1],
    [
      "that is a union, of which each requires it",
      `((a: number, S: Show<number>) => string) | ((a: 1 | "x", S: Show<number>) => string)`,
      0,
    ],
    [
      "that is a union, of which one requires it in one of its overloads",
      `((a: number, S?: Show<number>) => string) | { (a: 1 | "x"): string; (a: 1 | "x", S: Show<number>): string }`,
      1,
    ],
  ])("a function expression in the place of a type %s", (_, type, count) => {
    const { errors } = transform({
      "main.ts": `${HEAD.replace("{ implicit }", "{ implicit, type Implicit }")}
type Given = Implicit<Show<number>>;
export const f: ${type} = (a, S: Show<number> = implicit()) => S.show(a);
`,
    });
    expect(errors).toHaveLength(count);
    if (count > 0) expect(errors[0]).toContain("Add it to that type: S?: Implicit<Show<number>>");
  });

  it("one is an error in a union of objects, whose kind says which function it has", () => {
    const { errors } = transform({
      "main.ts": `${HEAD}
type Handler =
  | { kind: "text"; go: (a: string, S: Show<number>) => string }
  | { kind: "plain"; go: (a: number) => string };
export const use = (h: Handler, S: Show<number>) => (h.kind === "plain" ? h.go(1) : h.go("1", S));
export const make = (kind: Handler["kind"]): Handler =>
  ({ kind, go: (a: any, S: Show<number> = implicit()) => S.show(a) });
`,
    });
    expect(errors).toEqual([
      expect.stringContaining("Add it to that type: S?: Implicit<Show<number>>"),
    ]);
  });

  it.each([
    ["shows it", "S?: Implicit<Show<number>>", 0],
    ["can leave it out", "S?: Show<number>", 1],
  ])(
    "one in the place of a type parameter is right if each type of its union %s",
    (_, S, count) => {
      const { errors } = transform({
        "main.ts": `${HEAD.replace("{ implicit }", "{ implicit, type Implicit }")}
type Fns = { a: (a: number, ${S}) => string; b: (a: 1 | "x", ${S}) => string };
export const make = <F extends Fns["a"] | Fns["b"]>() =>
  ((a: any, S: Show<number> = implicit()) => S.show(a)) as F;
export const ofKey = <K extends keyof Fns>(key: K) =>
  ((a: any, S: Show<number> = implicit()) => S.show(a)) as Fns[K];
`,
      });
      expect(errors).toEqual(Array(count * 2).fill(expect.stringContaining("[TS9016]")));
    }
  );

  it("undefined passed for it is an error, and what may be undefined a warning", () => {
    const { errors, messages } = transform({
      "main.ts": `${HEAD}
function f<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
export function outer<A>(a: A, S?: Show<A>): string { return f(a, S) + (S ? f(a, S) : ""); }
export const r = f(1, undefined);
`,
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("[TS9017] `undefined` is passed for `S`");
    expect(messages.trim().split("\n")).toHaveLength(2);
    expect(messages).toContain("[TS9017] What may be `undefined` is passed for `S`");
  });

  it.each([
    ["none", "function f(a: number): string;", 1],
    ["one that isn't filled in", "function f(a: number, S?: Show<number>): string;", 1],
    ["one that is", "function f(a: number, S?: Implicit<Show<number>>): string;", 0],
    ["one that every call passes", "function f(a: number, S: Show<number>): string;", 0],
  ])("an overload with %s", (_, overload, count) => {
    const { errors } = transform({
      "main.ts": `${HEAD.replace("{ implicit }", "{ implicit, type Implicit }")}
export ${overload}
export function f(a: string, S: Show<number>): string;
export function f(a: number | string, S: Show<number> = implicit()): string { return S.show(+a); }
`,
    });
    expect(errors).toHaveLength(count);
    for (const error of errors) {
      expect(error).toContain("Only the implementation has the parameter. Calls see this overload");
      expect(error).toContain("Add it here: S?: Implicit<Show<number>>");
    }
  });

  it("one with no code to look at is a warning", () => {
    const t = transform({
      "sugar.d.ts": "export declare function implicit<T>(): T;\n",
      "main.ts": `${HEAD.replace("typesugar", "./sugar")}
function f<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
export const r = () => f(1);
`,
    });
    expect(t.errors).toEqual([]);
    expect(t.messages).toContain("Its `implicit` isn't known to be typesugar's");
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

  it("one by another name in a declaration file: a method call that leaves it is an error", () => {
    const t = transform({
      "kit.d.ts": `export { implicit as given } from "typesugar";\n`,
      "ops.ts": `import { given } from "./kit";
import type { Show } from "./show";
/** @extension */
export function shown<A>(a: A, S: Show<A> = given()): string { return S.show(a); }
`,
      "main.ts": `import { shown } from "./ops";
export const r = (1 as number).shown();
`,
    });
    expect(t.errors).toEqual([expect.stringContaining("Write 'shown((1 as number))'")]);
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

describe("a type that someone wrote as that of an empty value", () => {
  const HANDLERS = `import { implicit, summon } from "typesugar";
export interface Dog { bark: string }
/** @typeclass */ export interface Handler<In, Out> { run(a: In): Out }
/** @typeclass */ export interface Cell<In, Out> { key(a: In): string; value: Out }
/** @typeclass */ export interface Later<In, Out> { run(a: In): Promise<Out> }
/** @typeclass */ export interface Sink<In, Out> { put(a: In, b: Out): string }
/** @impl */ export const text: Handler<Dog, string> = { run: (a) => a.bark };
/** @impl */ export const list: Handler<string, string[]> = { run: () => ["x"] };
/** @impl */ export const cell: Cell<Dog, string> = { key: (a) => a.bark, value: "x" };
/** @impl */ export const later: Later<Dog, string> = { run: async (a) => a.bark };
/** @impl */ export const sink: Sink<Dog, string> = { put: (a, b) => a.bark + b };
export function call<A, B>(a: A, b: B, H: Handler<A, B> = implicit()): B { return H.run(a); }
export function one<A>(a: A, H: Handler<A, null> = implicit()): null { return H.run(a); }
export class Late { run(H: Handler<Dog, undefined> = implicit()) { return H.run({ bark: "" }); } }
declare const dog: Dog;
`;
  const use = (expression: string) =>
    mainOf({ "main.ts": `${HANDLERS}export const r = ${expression};\n` });

  // With `text`, a `null` would be a string.
  it.each([
    ["summon<Handler<Dog, null>>()", "Handler<Dog, null>"],
    ["summon<Handler<Dog, undefined>>()", "Handler<Dog, undefined>"],
    ["summon<Handler<Dog, never>>()", "Handler<Dog, never>"],
    ["summon<Handler<string, []>>()", "Handler<string, []>"],
    ["summon<Handler<string, never[]>>()", "Handler<string, never[]>"],
    ["summon<Handler<string, null[]>>()", "Handler<string, null[]>"],
    ["one(dog)", "Handler<Dog, null>"],
    ["new Late().run()", "Handler<Dog, undefined>"],
  ])("has no instance for another type: %s", (expression, type) => {
    expect(use(expression).said).toContain(`[TS9001] No instance found for \`${type}\``);
  });

  it("which the argument says, if it is that type", () => {
    const { said } = use("call<Dog, null>(dog, null)");
    expect(said).toContain("[TS9014] This call has `null` where `text` has `string`");
  });

  it.each([
    ["summon<Handler<Dog, string | null>>()", "const r = text;"],
    ["call(dog, null)", "return a.bark;"],
    ['call("a", [])', 'return ["x"];'],
  ])("but one that gives it serves, and so does one for a value: %s", (expression, output) => {
    const { said, code } = use(expression);
    expect(said).not.toContain("error");
    expect(code).toContain(output);
  });

  it("as for void, where TypeScript takes it", () => {
    const { said, code } = use("summon<Handler<Dog, void>>()");
    expect(said).toBe("");
    expect(code).toContain("const r = text;");
  });

  it.each(["Cell", "Later", "Sink"])("and not where it doesn't: %s", (tc) => {
    expect(use(`summon<${tc}<Dog, void>>()`).said).toContain(
      `[TS9001] No instance found for \`${tc}<Dog, void>\``
    );
  });

  // Where the `null` comes from decides, not only that it is one.
  const FORMS = `${HANDLERS}
export function get<A, B>(a: A, H: Handler<A, B> = implicit()): B { return H.run(a); }
export function dflt<A, B = null>(a: A, H: Handler<A, B> = implicit()): B { return H.run(a); }
export function undef<A, B = undefined>(a: A, H: Handler<A, B> = implicit()): B { return H.run(a); }
export function none<A, B = []>(a: A, H: Handler<A, B> = implicit()): B { return H.run(a); }
export function opt<A, B = null>(a: A, b?: B, H: Handler<A, B> = implicit()): B { return H.run(a); }
export function prop<A, B = null>(a: A, o: { v?: B }, H: Handler<A, B> = implicit()): B { return H.run(a); }
export function limit<A, B extends null>(a: A, H: Handler<A, B> = implicit()): B { return H.run(a); }
export function lists<A, B = null>(a: A, bs: B[], H: Handler<A, B> = implicit()): B { return H.run(a); }
export function some<A, B>(a: A, bs: Exclude<B, null>[], H: Handler<A, B> = implicit()): B { return H.run(a); }
export function made<A, B>(a: A, f: () => B, H: Handler<A, B> = implicit()): B { return H.run(a); }
export function done<A, B>(a: A, f: (b: B) => void, H: Handler<A, B> = implicit()): B { return H.run(a); }
export function doneOr<A, B = null>(a: A, f: (b: B) => void, H: Handler<A, B> = implicit()): B { return H.run(a); }
export function both<A, B>(a: A, bs: B[], f: (b: B) => void, H: Handler<A, B> = implicit()): B { return H.run(a); }
`;
  const PART = `/** @typeclass */ export interface Part<In, Out> { put(a: In, b: Out): string; part(a: In): Partial<Out> }
/** @impl */ export const part: Part<Dog, string | null> = { put: () => "", part: () => "x" };
export function parted<A, B>(a: A, f: (b: B) => void, b?: B, H: Part<A, B> = implicit()): void { f(H.part(a) as B); }
`;
  const inForms = (line: string) => mainOf({ "main.ts": `${FORMS}${PART}${line}\n` });

  // What the arguments don't say, the only instance does (PEP-076).
  it.each([
    ["a default", "export const r: string = dflt(dog);"],
    ["a default undefined", "export const r: string = undef(dog);"],
    ["a default []", 'export const r: string[] = none("a");'],
    ["a default, without the argument", "export const r: string = opt(dog);"],
    ["a default, without the property", "export const r: string = prop(dog, {});"],
    ["a default that a callback takes", "export const r: string = doneOr(dog, (b) => {});"],
  ])("has the one there is, whatever type comes from %s", (_, line) => {
    const { said, code } = inForms(line);
    expect(said).not.toContain("error");
    expect(typecheck({ "main.ts": code })).toEqual([]);
  });

  it.each([
    ["a variable's type", "export const r: null = get(dog);", "null"],
    ["a property's type", "export const r: { v: null } = { v: get(dog) };", "null"],
    ["a parameter's type", "export const r = ((x: null) => x)(get(dog));", "null"],
    ["a result's type", "export function f(): null { return get(dog); }", "null"],
    ["a result never", "export function f(): never { return get(dog); }", "never"],
    ["a promise's result", "export async function f(): Promise<void> { return get(dog); }", "void"],
    ["an assertion", "export const r = get(dog) as null;", "null"],
  ])("has the one there is, and TypeScript says that it isn't %s", (_, line, type) => {
    const { said, code } = inForms(line);
    expect(said).not.toContain("error");
    const [error, ...more] = typecheck({ "main.ts": code });
    expect(error).toMatch(new RegExp(`ype 'string' .*'${type}'`));
    expect(more).toEqual([]);
  });

  it.each([
    ["", "export const r = done(dog, (b: null) => {});", "text` has `string"],
    [", beside []", "export const r = both(dog, [], (b: null) => {});", "text` has `string"],
    [
      ", for an instance that can give more",
      "parted(dog, (b: null) => {});",
      "part` has `string | null",
    ],
  ])("isn't for another type that a callback takes%s", (_, line, has) => {
    expect(inForms(line).said).toContain(`[TS9014] This call has \`null\` where \`${has}\``);
  });

  it.each([
    ["a constraint", "export const r = limit(dog);", "Handler<Dog, null>"],
    [
      "a result, beside a parameter of the function",
      "export function f<A, T>(a: A, H: Handler<A, T> = implicit()): null { return get(a); }",
      "Handler<A, null>",
    ],
    [
      "a default, beside a parameter of the function",
      "export function f<A, T>(a: A, H: Handler<A, T> = implicit()): null { return prop(a, {}); }",
      "Handler<A, null>",
    ],
  ])("has no instance for another type when it comes from %s", (_, line, type) => {
    expect(inForms(line).said).toContain(`[TS9001] No instance found for \`${type}\``);
  });

  it.each([
    ["nothing", "export const r = get(dog);"],
    ["a wider result", "export const r: string | null = get(dog);"],
    ["a result unknown", "export const r: unknown = get(dog);"],
    ["a result void", "export const r = (): void => get(dog);"],
    ["a result readonly", 'export const r: readonly string[] = get("a");'],
    ["an empty list", "export const r = lists(dog, []);"],
    ["an empty list of a type that isn't followed", "export const r = some(dog, []);"],
    ["an empty list and a result", "export const r: null = lists(dog, []);"],
    ["an argument undefined", "export const r = opt(dog, undefined);"],
    ["a property null", "export const r = prop(dog, { v: null });"],
    ["an empty value, for an instance that can give more", "parted(dog, () => {}, null);"],
    ["arguments that are spread", "const two: [Dog, null] = [dog, null]; call(...two);"],
    ["what a callback gives", "export const r = made(dog, () => null);"],
    ["a callback without a type, beside []", "export const r = both(dog, [], (b) => {});"],
    [
      "a parameter of the function",
      "export function f<A, T>(a: A, H: Handler<A, T> = implicit()): T | null { return get(a); }",
    ],
  ])("but has one when it comes from %s", (_, line) => {
    expect(inForms(line).said).not.toContain("error");
  });
});
