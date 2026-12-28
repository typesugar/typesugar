/**
 * Which instances fit a type, and which of them is the best match (PEP-073): a wider type, a
 * typeclass of several types, and a type that is written through an alias.
 */
import { describe, expect, it } from "vitest";
import { ALWAYS_EQUAL, mainOf } from "./external-types-harness.js";

const HEAD = `import { summon } from "typesugar";
import type { Eq } from "@typesugar/std";
`;

describe("a typeclass that gives its type through an alias", () => {
  it.each([
    ["an alias of a function", "type Sink<T> = (value: T) => void;"],
    ["an interface", "interface Sink<T> { (value: T): void }"],
  ])("isn't served by a wider primitive: %s", (_, sink) => {
    const { said } = mainOf({
      "main.ts": `import { summon } from "typesugar";
${sink}
/** @typeclass */ interface Samples<A> { each(sink: Sink<A>): void }
/** @impl */ const words: Samples<string> = { each: (sink) => sink("hello") };
export const sizes = summon<Samples<"s" | "m">>();
`,
    });
    expect(said).toContain("[TS9001]");
  });

  it.each([
    ["an alias of an array", "sinks: Sinks<A>"],
    ["an import type", 'sink: import("./sink.js").Sink<A>'],
    ["the type of a generic function", "sink: typeof take<A>"],
    ["a conditional type", "a: A extends string ? (value: A) => void : never"],
    ["a mapped type", "a: { [K in keyof A]: (value: A) => void }"],
    ["an indexed-access type", 'a: { sink(value: A): void }["sink"]'],
    ["an intersection", "a: A & { sink(value: A): void }"],
    ["the instance itself", "a: A, other: Samples<A>"],
    ["this", "a: A, other: this"],
  ])("isn't served by a wider primitive: %s", (_, param) => {
    const { said } = mainOf({
      "sink.ts": "export type Sink<T> = (value: T) => void;\n",
      "main.ts": `import { summon } from "typesugar";
type Sinks<T> = ((value: T) => void)[];
declare function take<T>(value: T): void;
/** @typeclass */ interface Samples<A> { each(${param}): void }
/** @impl */ const words: Samples<string> = null!;
export const sizes = summon<Samples<"s" | "m">>();
export { type Sinks, take };
`,
    });
    expect(said).toContain("[TS9001]");
  });

  it("is served by one if it only takes it, in any of the usual forms", () => {
    const { said, code } = mainOf({
      "main.ts": `import { summon } from "typesugar";
/** @typeclass */ interface Samples<A> {
  one(a: A, more?: readonly A[], ...rest: ReadonlyArray<A>[]): boolean;
  all: (of: { list: [first: A, ...rest: A[]] | null; each(give: (a: A) => void): void }) => string;
  by<K>(key: K, get: (key: K) => A): K;
}
/** @impl */ const words: Samples<string> = null!;
export const sizes = summon<Samples<"s" | "m">>();
`,
    });
    expect(said).toBe("");
    expect(code).toContain("sizes = words");
  });

  it.each([
    ["its base gives it", "interface Source<A> { get(): A }", "Source<A>"],
    [
      "its base takes a function of it",
      "interface Each<B> { each(b: B): void }",
      "Each<(a: A) => void>",
    ],
  ])("isn't served by a wider primitive when %s", (_, base, from) => {
    const { said } = mainOf({
      "main.ts": `import { summon } from "typesugar";
${base}
/** @typeclass */ interface Both<A> extends ${from} { same(a: A, b: A): boolean }
/** @impl */ const words: Both<string> = null!;
export const sizes = summon<Both<"s" | "m">>();
`,
    });
    expect(said).toContain("[TS9001]");
  });

  it("a base of another type doesn't count", () => {
    const { code } = mainOf({
      "main.ts": `import { summon } from "typesugar";
interface Named<B> { name(): B }
/** @typeclass */ interface Size<A> extends Named<string> { size(a: A): number }
/** @impl */ const words: Size<string> = null!;
export const sizes = summon<Size<"s" | "m">>();
`,
    });
    expect(code).toContain("sizes = words");
  });

  it("an array of it is still taken", () => {
    const { code } = mainOf({
      "main.ts": `import { summon } from "typesugar";
/** @typeclass */ interface Total<A> { total(all: readonly A[]): number }
/** @impl */ const words: Total<string> = { total: (all) => all.length };
export const sizes = summon<Total<"s" | "m">>();
`,
    });
    expect(code).toContain("sizes = words");
  });
});

describe("a typeclass of several types", () => {
  const UNITS = `/** @typeclass */ export interface Conv<A, B> { conv(a: A): B }
export interface Metres { value: number }
export interface Feet { value: number }
`;
  const CONVERT = "{ conv: (a) => a }";
  /** What `summon` and `implicit()` give for `Conv<Metres, Metres>`, beside the instances `near`, and `far` in another module. */
  const both = (near: string, far: string) =>
    mainOf({
      "units.ts": UNITS,
      "far.ts": `import type { Conv, Metres, Feet } from "./units.js";
export const other = 1;
${far}`,
      "main.ts": `import { implicit, summon } from "typesugar";
import type { Conv, Metres, Feet } from "./units.js";
import { other } from "./far.js";
${near}
export const summoned = summon<Conv<Metres, Metres>>();
const ask = (c: Conv<Metres, Metres> = implicit()) => c;
export const asked = ask();
export { other };
`,
    });

  it("isn't decided by the first of them", () => {
    const { said } = both(
      `/** @impl */ const toFeet: Conv<Metres, Feet> = ${CONVERT};
/** @impl */ const toMetres: Conv<Feet, Metres> = ${CONVERT};`,
      ""
    );
    expect(
      said.match(/\[TS9052\] Two instances fit Conv<Metres, Metres> equally well/g)
    ).toHaveLength(2);
  });

  it("takes the nearest of those that none is better than", () => {
    const { code, said } = both(
      `/** @impl */ const toMetres: Conv<Feet, Metres> = ${CONVERT};`,
      `/** @impl */ export const toFeet: Conv<Metres, Feet> = ${CONVERT};`
    );
    expect(code).toContain("summoned = toMetres");
    expect(code).toContain("asked = ask(toMetres)");
    // 0.5 had no answer for the `summon`, and compared the first type first for the `implicit()`.
    expect(said.match(/\[TS90\d+\] .*/g)).toEqual([
      "[TS9054] This Conv<Metres, Metres> is now toMetres. typesugar 0.5 used toFeet",
    ]);
  });

  it("takes one that is better for one type and as good for the other, with a warning if it is further", () => {
    const { code, said } = both(
      `/** @impl */ const toFeet: Conv<Metres, Feet> = ${CONVERT};`,
      `/** @impl */ export const exact: Conv<Metres, Metres> = ${CONVERT};`
    );
    expect(code).toContain("summoned = exact");
    expect(code).toContain("asked = ask(exact)");
    expect(
      said.match(/\[TS9053\] This Conv<Metres, Metres> is exact, .*, not toFeet/g)
    ).toHaveLength(2);
    expect(said).toContain("Conv<Metres, Metres> = toFeet;");
  });

  const CONV = `/** @typeclass */ interface Conv<A, B> { conv(a: A): B }
/** @impl */ const filled: Conv<string, boolean> = { conv: (a) => a !== "" };
`;
  it("is found by both", () => {
    const { code, said } = mainOf({
      "main.ts": `import { summon } from "typesugar";
${CONV}export const right = summon<Conv<string, boolean>>();
export const wrong = summon<Conv<string, number>>();
`,
    });
    expect(code).toContain("right = filled");
    expect(code).not.toContain("wrong = filled");
    expect(said).toContain("[TS9001]");
  });

  it.each([
    ["a bare tag", "/** @impl */"],
    ["a long tag", "/** @impl Conv<number, number> */"],
  ])("is served by one for a wider first type, with %s", (_, tag) => {
    const { code, said } = mainOf({
      "main.ts": `import { summon } from "typesugar";
${CONV}${tag} const half: Conv<number, number> = { conv: (a) => a / 2 };
/** @impl */ const shown: Conv<number, string> = { conv: String };
enum Level { Low, High }
export const it = summon<Conv<Level, number>>();
`,
    });
    // Both are for `number`, and only one of them gives a number.
    expect(said).toBe("");
    expect(code).toContain("it = half");
  });

  it("isn't the constant that is being declared", () => {
    const { said } = mainOf({
      "main.ts": `import { summon } from "typesugar";
${CONV}/** @impl */ export const sizes: Conv<string, number> = summon<Conv<string, number>>();
`,
    });
    expect(said).toContain("[TS9001]");
  });

  const MERGE = `import { implicit, summon } from "typesugar";
/** @typeclass */ export interface Merge<A, B> { m(a: A, b: B): string }
export type Size = "s" | "m";
`;

  it("asks for a wider first type only if the typeclass takes that, whatever the second is", () => {
    const { code, said } = mainOf({
      "main.ts": `${MERGE}/** @impl */ export const strings: Merge<string, string> = { m: () => "" };
const ask = (M: Merge<Size, Size> = implicit()) => M;
export const summoned = summon<Merge<Size, Size>>();
export const asked = ask();
`,
    });
    expect(said).not.toMatch(/warning|error/);
    expect(code).toContain("summoned = strings");
    expect(code).toContain("asked = ask(strings)");
  });

  it("compares both types, so that neither decides alone", () => {
    const { said } = mainOf({
      "main.ts": `${MERGE}/** @impl */ export const first: Merge<Size, string> = { m: () => "" };
/** @impl */ export const second: Merge<string, Size> = { m: () => "" };
export const summoned = summon<Merge<Size, Size>>();
`,
    });
    expect(said).toContain("[TS9052] Two instances fit Merge<Size, Size> equally well");
  });

  it.each([
    ["is served", "n(b: B): string", "summoned = one"],
    ["isn't, if it gives the type", "n(): A", "summon<"],
  ])("through the base that takes both types, it %s", (_, member, expected) => {
    const { code } = mainOf({
      "main.ts": `${MERGE}/** @typeclass */ export interface Sub<A, B> extends Merge<A, B> { ${member} }
/** @impl */ export const one: Sub<string, string> = null!;
export const summoned = summon<Sub<Size, Size>>();
`,
    });
    expect(code).toContain(expected);
  });

  it("names every type in TS9052, with a declaration for the one that is wanted", () => {
    const { said } = mainOf({
      "main.ts": `import { summon } from "typesugar";
/** @typeclass */ export interface Conv<A, B> { to(a: A): B; from(b: B): A }
export interface A1 { a: number }
export interface Cm { v: number }
export interface Mm { v: number }
export interface Any { v: number }
/** @impl */ export const one: Conv<A1, Cm> = null!;
/** @impl */ export const two: Conv<A1, Mm> = null!;
export const conv = summon<Conv<A1, Any>>();
`,
    });
    expect(said).toMatchInlineSnapshot(`
      "error: [TS9052] Two instances fit Conv<A1, Any> equally well
        = note: one (main.ts:7) and two (main.ts:8) are for Conv<A1, Cm> and Conv<A1, Mm>, and both are in this file
        = help: Remove the @impl tag from all but the one to use, or declare one for Conv<A1, Any>, such as /** @impl */ const convA1Any: Conv<A1, Any> = one;"
    `);
  });
});

describe("what summon is asked for", () => {
  const asked = (declarations: string, type: string) =>
    mainOf({
      "main.ts": `${HEAD}/** @typeclass */ interface Conv<A, B> { conv(a: A): B }
/** @typeclass */ interface Num<A, R = A> { run(a: A): R }
${declarations}
export const it = summon<${type}>();
`,
    });

  it("is what an alias stands for", () => {
    const { code, said } = asked("type EqOfSet<A> = Eq<Set<A>>;", "EqOfSet<string>");
    expect(said).toBe("");
    expect(code).toMatch(/it = \(eqSet_eqString \?\?= eqSet\(eqString\)\)/);
  });

  it("isn't derived for the argument of an alias", () => {
    const { code, said } = asked(
      "interface Point { x: number }\ntype EqOfSet<A> = Eq<Set<A>>;",
      "EqOfSet<Point>"
    );
    expect(said).toContain("[TS9001]");
    expect(code).toContain("summon<EqOfSet<Point>>()");
  });

  it("is each argument where an alias puts it", () => {
    const { code } = asked(
      `type Flip<B, A> = Conv<A, B>;
/** @impl */ const toBool: Conv<string, boolean> = { conv: (a) => a !== "" };
/** @impl */ const toText: Conv<boolean, string> = { conv: String };`,
      "Flip<string, boolean>"
    );
    expect(code).toContain("it = toText");
  });

  it.each([
    ["the default of an argument", "Num<number, string>", "Num<number>"],
    ["a literal", "Conv<Date, string>", 'Conv<Date, "a">'],
  ])("counts %s", (_, own, type) => {
    expect(asked(`/** @impl */ const other: ${own} = null!;`, type).said).toContain("[TS9001]");
  });

  // Both have the index signature of the first: `[key: number]` and `[key: string]`.
  it.each([
    ["an enum whose values TypeScript doesn't know", "number", "Level"],
    ["any", "string", "any"],
  ])("isn't a Record with another key: %s", (_, key, other) => {
    const { code, said } = asked(
      `enum Level { Low = "x".length }
/** @impl */ const known: Num<Record<${key}, boolean>> = null!;
/** @impl */ const others: Num<Record<${other}, boolean>> = null!;`,
      `Num<Record<${key}, boolean>>`
    );
    expect(said).toBe("");
    expect(code).toContain("it = known");
  });

  it("isn't another type that a generic function gives the same name", () => {
    const { said } = asked(
      `function make<T>(v: T) { type Local = { v: T }; return null! as Local; }
const [one, two] = [make<string>(null!), make<{ by: string }>(null!)];
/** @impl */ const eqOne: Eq<typeof one> = ${ALWAYS_EQUAL};`,
      "Eq<typeof two>"
    );
    expect(said).toContain("[TS9001]");
  });
});

describe("a type that is written, and not inferred from the call", () => {
  const called = (param: string, call: string) =>
    mainOf({
      "main.ts": `import { implicit } from "typesugar";
/** @typeclass */ interface Name<A> { all: A[] }
/** @impl */ const words: Name<string> = { all: [] };
function first<A>(a: A, of: ${param} = implicit()) { return of; }
export const it = ${call};
`,
    });

  it.each([
    ["in the parameter", 'Name<"a">', "first(1)"],
    ["in the call", "Name<A>", 'first<"a">("a")'],
  ])("is asked for as it is: %s", (_, param, call) => {
    expect(called(param, call).said).toContain('Name<"a">');
  });

  it("is widened when it is inferred", () => {
    const { code, said } = called("Name<A>", 'first("a")');
    expect(said).not.toContain("[TS9001]");
    expect(code).toContain('first("a", words)');
  });
});

describe("derived() for an alias of an applied typeclass", () => {
  const WRAPPED = `import { derived, summon } from "typesugar";
import type { Eq } from "@typesugar/std";
interface Point { x: number }
type EqOfBox<A> = Eq<{ v: A; w: number }>;
`;
  it("is for what the alias says", () => {
    const { code, said } = mainOf({
      "main.ts": `${WRAPPED}export const eqNumbers = derived<EqOfBox<number>>();
export const again = summon<Eq<{ v: number; w: number }>>();
`,
    });
    expect(said).toBe("");
    expect(code).toMatch(/a\.v === b\.v && a\.w === b\.w/);
    expect(code).toContain("again = eqNumbers");
  });

  it("isn't an instance for the alias's argument", () => {
    const { said } = mainOf({
      "main.ts": `${WRAPPED}export const eqPoints = derived<EqOfBox<Point>>();\n`,
    });
    expect(said).toContain("field `v`: Eq<Point> — no instance in scope");
  });
});

it("a record whose fields can be absent isn't one of a plain index signature", () => {
  const { code } = mainOf({
    "main.ts": `${HEAD}type Some<K extends string, V> = { [P in K]?: V };
/** @impl */ function eqSome<K extends string, V>(k: Eq<K>, v: Eq<V>): Eq<Some<K, V>> { return ${ALWAYS_EQUAL}; }
export const eq = summon<Eq<{ [sku: string]: number }>>();
`,
  });
  expect(code).toMatch(/eq = .*\beqRecord\(eqNumber\)/);
});

it("a parameter that stands in two places is one type", () => {
  const { said, code } = mainOf({
    "main.ts": `${HEAD}interface Pair<A, B> { a: A; b: B }
/** @impl */ function eqTwin<A>(E: Eq<A>): Eq<Pair<A, A>> {
  return { equals: (x, y) => E.equals(x.a, y.a), notEquals: (x, y) => !E.equals(x.a, y.a) };
}
void eqTwin;
export const twin = summon<Eq<Pair<number, number>>>();
export const other = summon<Eq<Pair<number, string>>>();
`,
  });
  expect(code).toContain("eqTwin(eqNumber)");
  expect(code.match(/= eqTwin\(/g)).toHaveLength(1);
  expect(said).toContain("[TS9001] No instance found for `Eq<Pair<number, string>>`");
});

describe("typeclasses that share a name", () => {
  it("are told apart where an import type names them", () => {
    const show = (says: string) =>
      `/** @typeclass */ export interface Show<A> { ${says}(a: A): string }\n`;
    const { said, code } = mainOf({
      "a.ts": show("a"),
      "b.ts": show("b"),
      "main.ts": `import { summon } from "typesugar";
import type { Show as ShowA } from "./a.js";
import type { Show as ShowB } from "./b.js";
interface Point { x: number }
interface Size { w: number }
/** @impl */ const point: import("./a.js").Show<Point> = { a: () => "a" };
/** @impl */ const size: import("./b.js").Show<Size> = { b: () => "b" };
void [point, size];
export const a = summon<ShowA<Point>>();
export const b = summon<ShowB<Size>>();
`,
    });
    expect(said).toBe("");
    expect(code).toMatch(/const a = point;\s*export const b = size;/);
  });

  it("the long tag says it of a function, whose result is of another", () => {
    const { said, code } = mainOf({
      "main.ts": `${HEAD}import type { Ord } from "@typesugar/std";
class Box<A> { constructor(readonly of: A) {} }
/** @impl Eq<Box<A>> */ function ordBox<A>(E: Eq<A>): Ord<Box<A>> { void E; return null!; }
void ordBox;
export const eq = summon<Eq<Box<number>>>();
`,
    });
    expect(said).toBe("");
    expect(code).toContain("ordBox(eqNumber)");
  });
});

describe("a tag that names a type in a namespace, without a type beside it", () => {
  const SHAPES = `import { summon } from "typesugar";
/** @typeclass */ export interface Size<A> { size(a: A): number }
export namespace Shapes {
  export class Point { constructor(readonly x: number) {} }
  export class Round extends Point { constructor(readonly r: number) { super(0); } }
}
/** @impl Size<Shapes.Point> */ export const point = { size: () => 1 };
`;

  it("is as good as one that says its type beside it", () => {
    const { said } = mainOf({
      "main.ts": `${SHAPES}/** @impl */ const other: Size<Shapes.Point> = { size: () => 2 };
export const size = summon<Size<Shapes.Point>>();
`,
    });
    // TypeScript names a type without its namespace.
    expect(said).toContain("[TS9052] Two instances fit Size<Point> equally well");
  });

  it("gives way to one that is for less", () => {
    const { said, code } = mainOf({
      "main.ts": `${SHAPES}/** @impl Size<Shapes.Round> */ const round = { size: () => 2 };
export const [a, b] = [summon<Size<Shapes.Round>>(), summon<Size<Shapes.Point>>()];
`,
    });
    expect(said).toBe("");
    expect(code).toContain("[a, b] = [round, point]");
  });

  it("gives way to one of the file, when it is imported", () => {
    const { said, code } = mainOf({
      "shapes.ts": SHAPES,
      "main.ts": `import { summon } from "typesugar";
import { type Shapes, type Size } from "./shapes.js";
/** @impl Size<Shapes.Point> */ const mine = { size: () => 2 };
export const size = summon<Size<Shapes.Point>>();
`,
    });
    expect(said).toBe("");
    expect(code).toContain("size = mine");
  });
});
