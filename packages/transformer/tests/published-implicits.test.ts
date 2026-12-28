/**
 * The `= implicit()` parameters of a published function (PEP-076). A `.d.ts` has no defaults,
 * so the parameter's type says that a call fills it in: `Implicit<Show<A>>`. Our builds write it.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import * as std from "@typesugar/std";
import { emitDeclarations } from "../src/declarations.js";
import { cliProjects, linkPackagesWith7 } from "./cli-project.js";
import {
  type Files,
  run,
  transformAll,
  transformErrors,
  typecheck,
} from "./external-types-harness.js";

const LIB = `import { implicit, type Implicit } from "typesugar";
/** @typeclass */ export interface Show<A> { show(a: A): string }
export interface Dog { bark: string }
/** @impl */ export const showNumber: Show<number> = { show: (n) => "#" + n };
export interface Twin<A> { two: [A, A] }
/** @impl */ export function showTwin<A>(S: Show<A> = implicit()): Show<Twin<A>> { return { show: (t) => t.two.map(S.show).join("&") }; }
/** Shows it. */
export function shown<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
export const arrow = <A>(a: A, S: Show<A> = implicit()): string => S.show(a);
export function between<A>(a: A, sep = "-", S: Show<A> = implicit()): string { return sep + S.show(a); }
export class Walker<A> {
  constructor(readonly a: A, readonly S: Show<A> = implicit()) {}
  at(): string { return this.S.show(this.a); }
  static of<A>(a: A, S: Show<A> = implicit()): Walker<A> { return new Walker(a, S); }
  field = <B>(b: B, S: Show<B> = implicit()): string => S.show(b);
  with<B>(b: B, S: Show<B> = implicit()): string { return this.at() + S.show(b); }
}
export class Loud<A> extends Walker<A> { loud(): string { return this.at() + "!"; } }
export namespace ns { export function inner<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); } }
export const ops = {
  show<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); },
  size: 3,
  more: { "arrow-too": <A>(a: A, S: Show<A> = implicit()): string => S.show(a) },
} as const;
export class Box<A> { constructor(readonly a: A) {} show(S: Show<A> = implicit()): string { return S.show(this.a); } }
export class Sub<X, B> extends Walker<B> { constructor(b: B, S: Show<B> = implicit()) { super(b, S); } x?: X }
export class Lists<X, B> extends Walker<B[]> { x?: X }
export interface Read<A> { read(text: string): A }
/** @impl */ export const readNumber: Read<number> = { read: Number };
export function parse<A>(text: string, R: Read<A> = implicit()): A { return R.read(text); }
export function defs<A = number>(S: Show<A> = implicit()): string { return typeof S.show; }
export function key<T, K extends keyof T>(t: T, k: K, S: Show<T[K]> = implicit()): string { return S.show(t[k]); }
export function first<A>(S: Show<A> = implicit(), a: A): string { return S.show(a); }
export const later = <A>(a: A) => (S: Show<A> = implicit()): string => S.show(a);
export const laterNumber = later(1);
const name = "computed" as const;
export const odd = { [name]: <A>(a: A, S: Show<A> = implicit()): string => S.show(a), C: class { x = 1 } };
export const Kept = class { at<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); } };
export const typed = (<A>(a: A, S: Show<A> = implicit()): string => S.show(a)) satisfies Function;
export const listed = [<A>(a: A, S: Show<A> = implicit()): string => S.show(a)] as const;
type Auto<A> = Implicit<Show<A>>;
export function brackets(S: (Implicit<Show<number>>) = implicit()): string { return S.show(1); }
export function orNull(S: null | Implicit<Show<number>> = implicit()): string { return S!.show(1); }
export function maybe(S: Show<number> | null = implicit()): string { return S === null ? "null" : S.show(1); }
export function nullAt(S: Implicit<Show<number>> | null = implicit(), more = 1): string { return S === null ? "null" : S.show(more); }
export function aliased<A>(a: A, S: Auto<A> = implicit()): string { return S.show(a); }
export function orUndefined(S: Show<number> | undefined = implicit()): string { return S!.show(1); }
export function untyped(S = implicit<Show<number>>()): string { return S.show(1); }
export class Inlined { ops = { of<A>(a: A, S: Show<A> = implicit()) { return shown(a, S) + shown(a, S); } }; }
export class Fields { ops = { show<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); } }; }
export function make() { return { show<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); } }; }
export namespace ns { export const ops = make(); }
export const twice = <A>(a: A, S: Show<A> = implicit()) => shown(a, S) + shown(a, S);
export const twices = { of<A>(a: A, S: Show<A> = implicit()) { return shown(a, S) + shown(a, S); } };
function kept<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
export { kept as renamed };
export default function <A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
`;

const PACKAGES = { typesugar: std, "@typesugar/std": std };
const project = cliProjects();
const BUNDLED = { module: "ESNext", moduleResolution: "Bundler", declaration: true };
let made = 0;
/** The `.d.ts` that a build writes for each of `files`. */
const declarationsOf = (files: Files, has7 = false, options = {}): Files => {
  const { dir } = project(`lib${made++}`, files, { options: { ...BUNDLED, ...options } });
  if (has7) linkPackagesWith7(dir);
  const result = emitDeclarations({ project: path.join(dir, "tsconfig.json") });
  expect(result.diagnostics.map((d) => d.messageText)).toEqual([]);
  const read = (file: string) => fs.readFileSync(path.join(dir, "out", file), "utf-8");
  return Object.fromEntries(
    Object.keys(files)
      .map((file) => file.replace(/\.ts$/, ".d.ts"))
      .map((f) => [f, read(f)])
  );
};
let dts: string;
let js: Files;

beforeAll(() => {
  dts = declarationsOf({ "lib.ts": LIB })["lib.d.ts"];
  const lib = transformAll({ "lib.ts": LIB });
  expect(transformErrors(lib)).toEqual({});
  js = lib.code;
}, 120_000);

/** What `main` exports as `out`, where all it has of the library is its `.d.ts`. */
function outOf(main: string, declarations = dts): unknown {
  const source = `import def, * as lib from "./lib.js"; import type { Dog, Show } from "./lib.js";
void [def, lib];
${main}`;
  const files = { "lib.d.ts": declarations, "main.ts": source };
  const transformed = transformAll(files, ["main.ts"]);
  expect(transformErrors(transformed)).toEqual({});
  expect(typecheck({ "lib.d.ts": declarations, ...transformed.code })).toEqual([]);
  const code = { ...js, ...transformed.code };
  return run(code, "main.ts", PACKAGES).out;
}
const errorsOf = (main: string, declarations = dts): string => {
  const source = `import { first, shown, type Dog } from "./lib.js"; void first; ${main}`;
  const files = { "lib.d.ts": declarations, "main.ts": source };
  return (transformErrors(transformAll(files, ["main.ts"]))["main.ts"] ?? []).join("\n");
};

describe("the declarations", () => {
  it("say which parameters are filled in", () => {
    expect(dts).toContain('shown<A>(a: A, S?: import("typesugar").Implicit<Show<A>>): string;');
    expect(dts).toContain("/** Shows it. */");
  });
  it("say it of the same ones when the project has TypeScript 7.1", () => {
    const { "lib.d.ts": by7 } = declarationsOf({ "lib.ts": LIB }, true);
    const having = (text: string) => text.match(/\w+\??: [^,;(]*Implicit<\w+/g);
    expect(having(by7)).toEqual(having(dts));
  });
  it("name the package that the project has it from", () => {
    const { "lib.d.ts": lib } = declarationsOf({
      "sugar.ts": 'export { implicit as auto } from "@typesugar/macros";',
      "lib.ts": `import { auto } from "./sugar.js";
/** @typeclass */ export interface Show<A> { show(a: A): string }
export function shown<A>(a: A, S: Show<A> = auto()): string { return S.show(a); }`,
    });
    expect(lib).toContain('S?: import("@typesugar/macros").Implicit<Show<A>>');
  });
  it.each([
    ["a constant that stands for `implicit`", "const auto = sugar.implicit;", "auto()"],
    ["one that is taken out", "const { implicit: taken } = sugar;", "taken()"],
    [
      "a property that has it",
      "const { implicit } = sugar; const short = { implicit };",
      "short.implicit()",
    ],
  ])("name it also for %s", (_, before, init) => {
    const { "lib.d.ts": lib } = declarationsOf({
      "lib.ts": `import * as sugar from "@typesugar/macros";
${before}
/** @typeclass */ export interface Show<A> { show(a: A): string }
export function shown<A>(a: A, S: Show<A> = ${init}): string { return S.show(a); }`,
    });
    expect(lib).toContain('S?: import("@typesugar/macros").Implicit<Show<A>>');
  });
  it("keep the null of a type that has it", () => {
    expect(dts).toContain('S?: import("typesugar").Implicit<Show<number> | null> | null');
    expect(outOf("export const out = lib.maybe(null);")).toBe("null");
  });
  it("say null without strictNullChecks only where it is written", () => {
    const source = `import { implicit } from "typesugar";
/** @typeclass */ export interface Show<A> { show(a: A): string }
export function shown<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
export function maybe<A>(a: A, S: Show<A> | null = implicit()): string { return S ? S.show(a) : ""; }`;
    const { "lib.d.ts": lib } = declarationsOf({ "lib.ts": source }, false, { strict: false });
    expect(lib).toContain('shown<A>(a: A, S?: import("typesugar").Implicit<Show<A>>): string');
    expect(lib).toContain(".Implicit<Show<A> | null> | null): string");
  });
  it("leave a parameter alone that has its type from where the function is", () => {
    const { "lib.d.ts": lib } = declarationsOf({
      "lib.ts": `import { implicit, type Implicit } from "typesugar";
/** @typeclass */ export interface Show<A> { show(a: A): string }
type Print = (a: number, S?: Implicit<Show<number>>) => string;
export const print: Print = (a, S = implicit()) => S!.show(a);`,
    });
    expect(lib).toContain("print: Print");
  });
  it("stay as they are for a parameter that has the type already", () => {
    const { "lib.d.ts": lib } = declarationsOf({
      "lib.ts": `import { implicit, type Implicit } from "typesugar";
/** @typeclass */ export interface Show<A> { show(a: A): string }
export function shown<A>(a: A, S: Implicit<Show<A>> = implicit()): string { return S.show(a); }`,
    });
    expect(lib).toContain("shown<A>(a: A, S?: Implicit<Show<A>>): string");
  });
});

describe("a call of a published function", () => {
  const calls: [string, string, unknown][] = [
    ["a function", "lib.shown(1)", "#1"],
    ["an arrow function", "lib.arrow(1)", "#1"],
    ["one with an optional parameter before it", "lib.between(1)", "-#1"],
    ["that parameter given", 'lib.between(1, "+")', "+#1"],
    ["a constructor", "new lib.Walker(1).at()", "#1"],
    ["a constructor that a class has from its base", "new lib.Loud(1).loud()", "#1!"],
    ["a class with type parameters of its own", "new lib.Sub<string, number>(1).at()", "#1"],
    ["a static method", "lib.Walker.of(1).at()", "#1"],
    ["a method", "new lib.Walker(1).with(2)", "#1#2"],
    ["a method for the class's type parameter", "new lib.Box(1).show()", "#1"],
    ["a function in a field", "new lib.Walker(1).field(2)", "#2"],
    ["an object in a field", "new lib.Fields().ops.show(2)", "#2"],
    ["a function in a namespace", "lib.ns.inner(1)", "#1"],
    ["what a function made, in a namespace", "lib.ns.ops.show(1)", "#1"],
    ["a method of an object", "lib.ops.show(1)", "#1"],
    ["a function in an object in an object", 'lib.ops.more["arrow-too"](1)', "#1"],
    ["one under a computed name", "lib.odd.computed(1)", "#1"],
    ["a method of a class expression", "new lib.Kept().at(1)", "#1"],
    ["one with satisfies", "lib.typed(1)", "#1"],
    ["one in a list", "lib.listed[0](1)", "#1"],
    ["a method of what a function makes", "lib.make().show(1)", "#1"],
    ["what a function returns", "lib.later(1)()", "#1"],
    ["what one returned to the library", "lib.laterNumber()", "#1"],
    ["one whose body has inlined calls", "lib.twice(1)", "#1#1"],
    ["a method whose body has inlined calls", "lib.twices.of(1)", "#1#1"],
    ["one in a field whose body has inlined calls", "new lib.Inlined().ops.of(1)", "#1#1"],
    ["one with brackets around its type", "lib.brackets()", "#1"],
    ["one that can also be null", "lib.orNull()", "#1"],
    ["a function under another name", "lib.renamed(1)", "#1"],
    ["the default export", "def(1)", "#1"],
    ["one passed by hand", 'lib.shown(1, { show: () => "mine" })', "mine"],
    ["one for a type parameter's default", "lib.defs()", "function"],
    ["one for a property's type", 'lib.key({ n: 1 }, "n")', "#1"],
  ];
  for (const [name, call, out] of calls) {
    it(name, () => expect(outOf(`export const out = ${call};`)).toBe(out));
  }
  it("with an instance of the caller's", () => {
    const main = `/** @impl */ const showDog: Show<Dog> = { show: (d) => d.bark };
export const out = lib.shown({ bark: "wuff" } as Dog);`;
    expect(outOf(main)).toBe("wuff");
  });
  it("with a generic instance that takes one itself", () => {
    const main = "export const out = lib.shown<lib.Twin<number>>({ two: [1, 2] });";
    expect(outOf(main)).toBe("#1&#2");
  });
  it("in a generic function that has the instance", () => {
    const main = `import { implicit } from "typesugar";
function twice<A>(a: A, S: Show<A> = implicit()) { return lib.shown(a) + new lib.Walker(a).at() + new lib.Box(a).show(); }
export const out = twice(1);`;
    expect(outOf(main)).toBe("#1#1#1");
  });
  it("for the type that its result goes to", () => {
    const main = 'const n: number = lib.parse("41"); export const out = n + 1;';
    expect(outOf(main)).toBe(42);
  });
  it("for a list that a class has from its base", () => {
    const main = `/** @impl */ const showList: Show<number[]> = { show: (l) => l.join("+") };
export const out = new lib.Lists<string, number>([1, 2]).at();`;
    expect(outOf(main)).toBe("1+2");
  });
  it("in a function type, an interface and an overload", () => {
    const main = `import type { Implicit as Auto } from "typesugar";
type Shown = <A>(a: A, S?: Auto<Show<A>>) => string;
interface Shows { show<A>(a: A, S?: Auto<Show<A>>): string }
function over<A>(a: A, S?: Auto<Show<A>>): string;
function over(a: unknown, S?: Show<unknown>): string { return S!.show(a); }
const shown: Shown = (a, S) => S!.show(a);
const shows: Shows = { show: (a, S) => S!.show(a) };
export const out = shown(1) + shows.show(2) + over(3);`;
    expect(outOf(main)).toBe("#1#2#3");
  });
  it("in a function that only says it by the type passes the caller's instance on", () => {
    const main = `import { type Implicit } from "typesugar";
function byType(a: number, S?: Implicit<Show<number>>): string { return lib.shown(a); }
function over<A>(a: A, S?: Implicit<Show<A>>): string;
function over<A>(a: A, S?: Implicit<Show<A>>): string { return lib.shown(a); }
const mine: Show<number> = { show: (n) => "mine" + n };
export const out = [byType(1), byType(1, mine), over(2), over(2, mine)];`;
    expect(outOf(main)).toEqual(["#1", "mine1", "#2", "mine2"]);
  });
  it("with a spread that may have the instance", () => {
    const main = `const mine: Show<number> = { show: (n) => "mine" + n };
const wrap = (...args: Parameters<typeof lib.shown<number>>): string => lib.shown(...args);
export const out = [wrap(1), wrap(1, mine)];`;
    expect(outOf(main)).toEqual(["#1", "mine1"]);
  });
  it("for a parameter whose type only its default says", () => {
    expect(outOf("export const out = lib.untyped();")).toBe("#1");
  });
  it("with a spread that may have null for it", () => {
    const main = `const wrap = (...args: [(Show<number> | null)?]): string => lib.nullAt(...args);
export const out = [wrap(), wrap(null)];`;
    expect(outOf(main)).toEqual(["#1", "null"]);
  });
  it("without an instance is an error", () => {
    expect(errorsOf('shown({ bark: "wuff" } as Dog);')).toContain("Show<Dog>");
  });
  it.each([
    ["orUndefined()", "can't be filled"],
    ["aliased(1)", "TS9001"],
  ])(
    "for a parameter that can't be filled in is an error, as in one project: %s",
    (call, error) => {
      const inside = transformErrors(transformAll({ "lib.ts": `${LIB}\n${call};` }))["lib.ts"];
      expect(inside?.join()).toContain(error);
      const outside = errorsOf(`import { aliased, orUndefined } from "./lib.js";
void [aliased, orUndefined]; ${call};`);
      expect(outside).toContain(error);
    }
  );
  it("that passes undefined is an error", () => {
    expect(errorsOf("shown(1, undefined);")).toContain("undefined is passed for 'S'");
    expect(errorsOf("first(undefined, 1);")).toContain("undefined is passed for 'S'");
  });
});

describe("Implicit", () => {
  it.each(["S: Implicit<Show<A>> = implicit()", "S: Implicit<Show<A>>", "S?: Implicit<Show<A>>"])(
    "in a generic instance says what it needs: %s",
    (parameter) => {
      const source = `import { implicit, summon, type Implicit } from "typesugar"; void implicit;
/** @typeclass */ interface Show<A> { show(a: A): string }
interface Twin<A> { two: [A, A] }
/** @impl */ export const showNumber: Show<number> = { show: (n) => "#" + n };
/** @impl */ export function showTwin<A>(${parameter}): Show<Twin<A>> {
  return { show: (t) => t.two.map(S!.show).join("&") };
}
export const out = summon<Show<Twin<number>>>().show({ two: [1, 2] });`;
      const { "main.ts": code } = transformAll({ "main.ts": source }).code;
      expect(transformErrors(transformAll({ "main.ts": source }))).toEqual({});
      expect(run({ "main.ts": code }, "main.ts", PACKAGES).out).toBe("#1&#2");
    }
  );
  it("is typesugar's, not another type of that name", () => {
    const source = `type Implicit<T> = T;
interface Show<A> { show(a: A): string }
/** @impl */ export const showNumber: Show<number> = { show: String };
function shown<A>(a: A, S?: Implicit<Show<A>>): string { return S ? S.show(a) : "none"; }
export const out = shown(1);`;
    const { code } = transformAll({ "main.ts": source });
    expect(run(code, "main.ts").out).toBe("none");
  });
});

describe("new", () => {
  const WALKER = LIB.replace(/export default .*\n/, "");
  const outHere = (main: string): unknown => {
    const transformed = transformAll({ "main.ts": `${WALKER}\n${main}` });
    expect(transformErrors(transformed)).toEqual({});
    expect(typecheck(transformed.code)).toEqual([]);
    return run(transformed.code, "main.ts", PACKAGES).out;
  };
  const calls: [string, string, unknown][] = [
    ["fills the constructor's parameters in", "export const out = new Walker(1).at();", "#1"],
    ["with type arguments", "export const out = new Walker<number>(1).at();", "#1"],
    [
      "of a class expression",
      "const W = class { constructor(readonly S: Show<number> = implicit()) {} };\nexport const out = new W().S.show(2);",
      "#2",
    ],
    [
      "without brackets",
      "const W = class { constructor(readonly S: Show<number> = implicit()) {} };\nexport const out = (new W).S.show(2);",
      "#2",
    ],
    [
      "through super()",
      "class Three extends Walker<number> { constructor() { super(3); } }\nexport const out = new Three().at();",
      "#3",
    ],
    [
      "with a macro or a call to fill in its arguments",
      "export const out = new Walker(shown(1).length).at();",
      "#2",
    ],
    [
      "in a function that is copied",
      "function made<A>(a: A, S: Show<A> = implicit()) { return new Walker(a).at(); }\nexport const out = made(1) + made(2);",
      "#1#2",
    ],
    ["as the callee of a call", "export const out = (new Walker(1)).with(2);", "#1#2"],
  ];
  for (const [name, main, out] of calls) it(name, () => expect(outHere(main)).toBe(out));
  it("without an instance is an error", () => {
    const { "main.ts": errors = [] } = transformErrors(
      transformAll({ "main.ts": `${WALKER}\nnew Walker({ bark: "wuff" } as Dog);` })
    );
    expect(errors.join()).toContain("Show<Dog>");
  });
  it("by an overload that doesn't say it is an error", () => {
    const over = `class Over { constructor(a: number); constructor(a: number, S: Show<number> = implicit()) {} }
new Over(1);`;
    const { "main.ts": errors = [] } = transformErrors(
      transformAll({ "main.ts": `${WALKER}\n${over}` })
    );
    expect(errors.join()).toContain("Write 'S?: Implicit<Show<number>>' in the overload");
  });
});
