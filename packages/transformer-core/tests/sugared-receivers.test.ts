/**
 * `.method()` on a value that TypeScript has no type for, because an extension
 * call made it: a second call of an extension declared in the same file, and
 * a property, an element or a native method's result of an extension's result.
 *
 * Each was left as written (`mapAll([1], f).mapAll(f)`) and threw at run time.
 * The checker says nothing about a method of an error type, so `check` had
 * no error either.
 *
 * Each test transforms a real on-disk program and executes the output.
 */

import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";

import "@typesugar/macros";

import { transformCode, type TransformCodeResult } from "../src/transform.js";

const EXT = `
export function mapAll<A, B>(self: readonly A[], f: (a: A) => B): B[] { return self.map(f); }
export function firstOf<A>(self: readonly A[]): A | undefined { return self[0]; }
export function twice(self: number): number { return self * 2; }
export function shout(self: string): string { return self.toUpperCase() + "!"; }
export interface Team {
  name: string;
  people: { name: string; age: number }[];
  byId: Record<string, { age: number }>;
  pair: [string, number];
}
const team = (name: string): Team =>
  ({ name, people: [{ name: "ann", age: 3 }], byId: { x: { age: 4 } }, pair: ["p", 5] });
export function toTeam(self: string): Team { return team(self); }
export function load(self: string): Promise<Team> { return Promise.resolve(team(self)); }

/** \`label\` is a method of an Item, and an extension of what has an id. */
export interface HasId { id: number }
export class Item implements HasId {
  constructor(readonly id: number) {}
  label(): string { return "own " + this.id; }
}
export function label(self: HasId): string { return "extension " + self.id; }
export function byId<A extends HasId>(self: readonly A[], id: number): A | undefined {
  return self.find((a) => a.id === id);
}
export function loadFirst<A>(self: readonly A[]): Promise<A> { return Promise.resolve(self[0]); }
export function boxed<A>(self: readonly A[]): { first?: A } { return { first: self[0] }; }
export function mergeAll<A extends object, B extends object>(self: readonly A[], b: B): A & B {
  return Object.assign(self[0], b);
}
export function freezeFirst<A extends HasId>(self: readonly A[]): Readonly<A> { return self[0]; }
type Element<T> = T extends readonly (infer E)[] ? E : HasId;
export function elementOf<A extends readonly HasId[]>(self: A): Element<A> { return self[0] as Element<A>; }
export class Holder<T> {
  constructor(readonly value: T) {}
  pluck<K extends keyof T>(key: K): T[K][] { return [this.value[key]]; }
  only(): T extends { item: infer I extends HasId } ? I : HasId { return (this.value as any).item; }
  frozen(): Readonly<T> { return this.value; }
}
export class Name {
  constructor(readonly text: string) {}
  add(more: string): this { return new Name(this.text + more) as this; }
}
export function toName(self: string): Name { return new Name(self); }
export function held<A>(self: readonly A[]): Holder<{ item: A }> { return new Holder({ item: self[0] }); }
export function pick(v: unknown): any { return (v as unknown[])[0]; }
export function mapValues<T extends object, V>(self: T, f: (v: T[keyof T]) => V): { [K in keyof T]: V } {
  return Object.fromEntries(Object.entries(self).map(([k, v]) => [k, f(v)])) as { [K in keyof T]: V };
}
export function without<T extends object, K extends keyof T>(self: T, key: K): Omit<T, K> {
  const { [key]: _, ...rest } = self;
  return rest;
}
export function namesOf<T extends object>(self: T): string[] { return Object.keys(self); }
export function withTag<A extends object>(self: A, tag: string): A & { tag: string } {
  return Object.assign(self, { tag });
}
export function tagOf(self: { tag: string }): string { return self.tag; }
export function same<A>(self: A): A[] { return [self]; }
export function total<A>(self: readonly A[]): string { return "of " + self.length; }
`;

/**
 * Extensions whose types show in different ways what the value is made of. A `Tagged` has a
 * method `tagOf` of its own, and `tagOf` is an extension of any value.
 */
const MADE = `
export interface HasId { id: number }
export class Tagged { id = 9; tagOf(): string { return "own"; } }
export function tagOf<T>(self: T): string { return "extension"; }
export function decode<T>(self: string): T & HasId { return new Tagged() as unknown as T & HasId; }
export function prop<T extends object, K extends keyof T>(self: T, k: K): T[K] { return self[k]; }
export function mapOne<A, B>(self: A, f: (a: A) => B): B & HasId { return f(self) as B & HasId; }
export function resolveBy<T>(self: string, make: { new (): T }): T & HasId { return new make() as T & HasId; }
type First<T extends readonly unknown[]> = T extends readonly [infer F, ...unknown[]] ? F : T[number] | undefined;
export function head<T extends readonly object[]>(self: T): First<T> { return self[0] as First<T>; }
type Few<T extends readonly object[]> = { [K in keyof T]: T[K] };
export function sortBy<T extends readonly object[]>(self: T, f: (a: T[number]) => number): Few<T> {
  return [...self].sort((a, b) => f(a) - f(b)) as unknown as Few<T>;
}
export function omit<T extends object, K extends keyof T>(self: T, keys: readonly K[]): Omit<T, K> {
  const all: any = { ...self };
  for (const k of keys) delete all[k];
  return all;
}
type Groups<K extends string, T> = string extends K ? Record<K, T[]> : { [P in K]?: T[] };
export function groupBy<T, K extends string>(self: readonly T[], f: (a: T) => K): Groups<K, T> {
  const all: any = {};
  for (const a of self) (all[f(a)] ??= []).push(a);
  return all;
}
export function values<T extends object>(self: T): unknown[] { return Object.values(self); }
export function withTag<A extends object>(self: A, tag: string): A & { tag: string } {
  return Object.assign(self, { tag });
}
export function firstTagged<A extends object>(self: readonly A[], tag: string): A & { tag: string } {
  return Object.assign(self[0], { tag });
}
export function chunk<T extends readonly unknown[]>(self: T, n: number): T[number][][] { return [[...self]]; }
export function info(self: { tag: string }): string { return "by tag"; }
export function total<A>(self: readonly A[]): string { return "of " + self.length; }
export function map<A, B>(self: readonly A[], f: (a: A) => B): string { return "extension"; }
export function open(self: string, kind: "plain"): HasId;
export function open(self: string, kind: "tagged"): Tagged;
export function open(self: string, kind: string): HasId { return kind === "plain" ? { id: 1 } : new Tagged(); }
export function openLater(self: string, kind: "plain"): Promise<HasId>;
export function openLater(self: string, kind: "tagged"): Promise<Tagged>;
export async function openLater(self: string, kind: string): Promise<HasId> { return new Tagged(); }
export function find(self: string, kind: "plain"): HasId | undefined;
export function find(self: string, kind: "tagged"): Tagged | undefined;
export function find(self: string, kind: string): HasId | undefined { return new Tagged(); }
export function mix<A extends object, B>(self: A, ...others: B[]): (A & B) | undefined { return Object.assign(self, ...(others as object[])); }
export function orElse<A, B>(self: A | undefined, ...others: B[]): A | B | undefined { return self ?? others[0]; }
export function parse(self: string): any { return JSON.parse(self); }
`;

/** Another file of the program that uses the extensions of ext.ts. */
const TEAMS = `
import { toTeam } from "./ext";
export const team = "a".toTeam();
export const makeTeam = () => "a".toTeam();
export class Repo { team = "a".toTeam(); find() { return "a".toTeam(); } }
`;

/** A published package with an `@opaque` type, and what its functions do. */
const OPT = `
/** @opaque A | null */
export interface Opt<A> {
  map<B>(f: (a: A) => B): Opt<B>;
  orElse(other: A): A;
}
export declare function map<A, B>(o: Opt<A>, f: (a: A) => B): Opt<B>;
export declare function orElse<A>(o: Opt<A>, other: A): A;
export declare function firstOpt<A>(self: readonly A[]): Opt<A>;
`;
const OPT_RUNTIME = {
  map: (o: unknown, f: (a: unknown) => unknown) => (o === null ? null : f(o)),
  orElse: (o: unknown, other: unknown) => o ?? other,
  firstOpt: (self: readonly unknown[]) => (self.length > 0 ? self[0] : null),
};

const FILES: Record<string, string> = {
  "ext.ts": EXT,
  "made.ts": MADE,
  "teams.ts": TEAMS,
  "node_modules/opt/package.json": JSON.stringify({ name: "opt", types: "index.d.ts" }),
  "node_modules/opt/index.d.ts": OPT,
};

function transform(main: string, options: ts.CompilerOptions = {}): TransformCodeResult {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sugared-receivers-")));
  try {
    for (const [name, content] of Object.entries({ ...FILES, "main.ts": main })) {
      const file = path.join(dir, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
    }
    const fileName = path.join(dir, "main.ts");
    const program = ts.createProgram([fileName], {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      types: [],
      ...options,
    });
    return transformCode(program.getSourceFile(fileName)!.text, { program, fileName });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function load(code: string, args: Record<string, unknown> = {}): Record<string, unknown> {
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exported = {};
  const require = (m: string) => (m === "opt" ? OPT_RUNTIME : load(m === "./made" ? MADE : EXT));
  new Function("exports", "require", ...Object.keys(args), js)(
    exported,
    require,
    ...Object.values(args)
  );
  return exported;
}

const HEAD = `
import { mapAll, firstOf, twice, shout, toTeam, load } from "./ext";
import { firstOpt } from "opt";
declare function log(v: unknown): void;
const inc = (n: number) => n + 1;
`;

/** The transform of `body`, what it logs, and its diagnostics. */
function run(body: string, options?: ts.CompilerOptions) {
  const { code, diagnostics } = transform(HEAD + body, options);
  const logged: unknown[] = [];
  load(code, { log: (v: unknown) => logged.push(v) });
  return { code, logged, diagnostics: diagnostics.map((d) => `${d.severity}: ${d.message}`) };
}

describe("an extension called on what another one returned", () => {
  it("declared in the same file", () => {
    const { code, logged, diagnostics } = run(`
/** @extension */
function addTo(self: number[], n: number): number[] { return self.map((x) => x + n); }
/** @extension */
const Lists = { total(self: number[]): number { return self.reduce((a, b) => a + b, 0); } };
log([1, 2].addTo(1).addTo(2));
const more = [1, 2].addTo(3);
log(more.addTo(1).total());`);
    expect(diagnostics).toEqual([]);
    expect(code).toContain("addTo(addTo([1, 2], 1), 2)");
    expect(code).toContain("Lists.total(addTo(more, 1))");
    expect(logged).toEqual([[4, 5], 11]);
  });

  it("one of this file's and one imported, both ways around", () => {
    const { logged, diagnostics } = run(`
/** @extension */
function addTo(self: readonly number[], n: number): number[] { return self.map((x) => x + n); }
/** @extension */
function count<A>(self: readonly A[]): number { return self.length; }
log([1, 2].addTo(1).mapAll(inc));
log(["ab"].mapAll(String).count());`);
    expect(diagnostics).toEqual([]);
    expect(logged).toEqual([[3, 4], 1]);
  });

  it.each([
    [`"a".toTeam().name.shout()`, "A!"],
    [`"a".toTeam().people[0].name.shout()`, "ANN!"],
    [`"a".toTeam().people[0]!.age.twice()`, 6],
    [`"a".toTeam().byId["x"].age.twice()`, 8],
    [`"a".toTeam().byId.x.age.twice()`, 8],
    [`"a".toTeam().pair[1].twice()`, 10],
    [`"a".toTeam()["name"].shout()`, "A!"],
    [`"a".toTeam().people.length.twice()`, 2],
    [`[1, 2].mapAll(inc).filter((n: number) => n > 2).mapAll(inc)`, [4]],
    [`[1, 2].mapAll(inc).concat([9]).slice(1).mapAll(inc)`, [4, 10]],
    [`[1, 2].mapAll(inc).map((n: number) => n * 2).mapAll(inc)`, [5, 7]],
    [`[1, 2].mapAll(inc).join("").shout()`, "23!"],
    [`("a".toTeam()).name.slice(0).shout()`, "A!"],
  ])("a part of the result: %s", (expr, value) => {
    const { logged, diagnostics } = run(`log(${expr});\nconst v = ${expr};\nlog(v);`);
    expect(diagnostics).toEqual([]);
    expect(logged).toEqual([value, value]);
  });

  it.each([
    [`u.mapValues(inc).namesOf()`, ["a", "b"]],
    [`u.mapValues(inc).mapValues(inc).without("a")`, { b: 4 }],
    [`u.without("a").withTag("t").tagOf()`, "t"],
    [`u.withTag("t").withTag("s").tagOf().shout()`, "S!"],
    [`[1, 2].firstOf().same()`, [1]],
    [`"a".toName().add("b").add("c").text.shout()`, "ABC!"],
  ])("an object with fields of the type it was made from: %s", (expr, value) => {
    const { logged, diagnostics } = run(
      `import { mapValues, without, namesOf, withTag, tagOf, same, toName } from "./ext";
const u = { a: 1, b: 2 };
log(${expr});`
    );
    expect(diagnostics).toEqual([]);
    expect(logged).toEqual([value]);
  });

  it("the value of a promise", () => {
    const { code, diagnostics } = run(
      `export async function f() { const t = await "a".load(); return [t.name.shout(), (await "b".load()).name.shout()]; }`
    );
    expect(diagnostics).toEqual([]);
    expect(code).toContain("shout(t.name)");
    expect(code).toContain(`shout((await load("b")).name)`);
  });

  it("a method of an @opaque type", () => {
    const { code, logged, diagnostics } = run(
      `log([1, 2].firstOpt().map(inc).orElse(0));\nconst o = [5].firstOpt();\nlog(o.map(inc).orElse(0));`
    );
    expect(diagnostics).toEqual([]);
    expect(code).toMatch(/orElse\w*\(map\w*\(firstOpt\(\[1, 2\]\), inc\), 0\)/);
    expect(logged).toEqual([2, 6]);
  });

  it("many calls deep", () => {
    const calls = 60;
    const { logged, diagnostics } = run(`log([0]${".mapAll(inc)".repeat(calls)});`);
    expect(diagnostics).toEqual([]);
    expect(logged).toEqual([[calls]]);
  });
});

describe("a receiver whose type can't be told", () => {
  const warning = (name: string, method: string) =>
    expect.stringMatching(
      new RegExp(
        `^warning: .*can't tell the type of ${name}, so it left '\\.${method}\\(\\)' as it is`
      )
    );
  const it_ = "the value it is called on";

  it.each([
    // The value of a type parameter, which the public checker API can't infer.
    [`const n = [1, 2].mapAll(inc)[0]; export const f = () => n.twice();`, "'n'", "twice"],
    [`export const f = () => [1, 2].firstOf()!.twice();`, it_, "twice"],
    [`export const f = () => { const n = [1].firstOf(); return n!.twice(); };`, it_, "twice"],
    // Two overloads that return different types.
    [
      `export const f = () => "a".toTeam().people.reduce((s: string) => s, "").shout();`,
      it_,
      "shout",
    ],
    // What the walk doesn't look into.
    [`const [n] = [1, 2].mapAll(inc); export const f = () => n.twice();`, "'n'", "twice"],
    [`export function f() { for (const n of [1].mapAll(inc)) n.twice(); }`, "'n'", "twice"],
    [
      `const make = () => [1].mapAll(inc); export const f = () => make().mapAll(inc);`,
      it_,
      "mapAll",
    ],
    [
      `export const f = () => (Math.random() > 1 ? [1].mapAll(inc) : [2]).mapAll(inc);`,
      it_,
      "mapAll",
    ],
  ])("is a warning when an extension has that name: %s", (body, name, method) => {
    expect(run(body).diagnostics).toEqual([warning(name, method)]);
  });

  describe("keeps a method of its own, though an extension has the name", () => {
    const ITEMS = `
import { label, byId, loadFirst, boxed, mergeAll, freezeFirst, elementOf, held, withTag, pick, Item } from "./ext";
const items = [new Item(1)];
const same = (i: Item) => i;
`;
    it.each([
      `items.firstOf()!`,
      `items.byId(1)!`,
      `items.mapAll(same).at(0)!`,
      `items.mapAll(same).find((i: Item) => i.id === 1)!`,
      `items.held().pluck("item")[0]`,
      `items.held().value.item`,
      `items.held().only()`,
      `items.held().frozen().item`,
      `items.boxed().first!`,
      `items.mergeAll({ n: 1 })`,
      `items.freezeFirst()`,
      `items.elementOf()`,
      `new Item(1).withTag("t")`,
      `items.freezeFirst().withTag("t")`,
      `items.held().withTag("t").value.item`,
    ])("%s", (expr) => {
      const { logged, diagnostics } = run(`${ITEMS}log(${expr}.label());`);
      expect(logged).toEqual(["own 1"]);
      expect(diagnostics).toEqual([warning(it_, "label")]);
    });

    it("a promise's value", () => {
      const { code, diagnostics } = run(
        `${ITEMS}export const f = async () => (await items.loadFirst()).label();`
      );
      expect(code).toContain("(await loadFirst(items)).label()");
      expect(diagnostics).toEqual([warning(it_, "label")]);
    });

    it("a value declared any, without a warning", () => {
      const { logged, diagnostics } = run(`${ITEMS}log(pick(items).label());`);
      expect(logged).toEqual(["own 1"]);
      expect(diagnostics).toEqual([]);
    });
  });

  describe("whatever its type is made of", () => {
    const MADE_HEAD = `
import { Tagged, tagOf, decode, prop, mapOne, resolveBy, head, sortBy, omit, groupBy, values, withTag, firstTagged, chunk, parse } from "./made";
`;
    it.each([
      // An element, also of an object of which the type says no more than `object`.
      `[new Tagged()].head()!`,
      `[{ owner: new Tagged() }].head()!.owner`,
      `[new Tagged()].sortBy((t) => t.id).head()!`,
      `[new Tagged()].sortBy((t) => t.id).firstTagged("t")`,
      `[new Tagged()].sortBy((t) => t.id).slice(0).firstTagged("t")`,
      `[new Tagged()].chunk(2)[0].firstOf()!`,
      `({ owner: new Tagged() }).omit(["id" as never]).owner`,
      // A property by its key, a function's result, a type argument that is written, a class.
      `({ item: new Tagged() }).prop("item")`,
      `({ item: new Tagged() }).mapOne((h: { item: Tagged }) => h.item)`,
      `"x".decode<Tagged>()`,
      `"x".resolveBy(Tagged)`,
    ])("the value's own method runs, with a warning: %s", (expr) => {
      const { logged, diagnostics } = run(`${MADE_HEAD}log(${expr}.tagOf());`);
      expect(logged).toEqual(["own"]);
      expect(diagnostics).toEqual([warning(it_, "tagOf")]);
    });

    it("also from a variable that is given it later", () => {
      const { logged, diagnostics } = run(
        `${MADE_HEAD}let v = [{ id: 1 }].head()!;\nv = new Tagged();\nlog(v.tagOf());`
      );
      expect(logged).toEqual(["own"]);
      expect(diagnostics).toEqual([warning("'v'", "tagOf")]);
    });

    it("also from a variable", () => {
      const { logged, diagnostics } = run(
        `${MADE_HEAD}const f = [new Tagged()].head();\nlog(f!.tagOf());`
      );
      expect(logged).toEqual(["own"]);
      expect(diagnostics).toEqual([warning(it_, "tagOf")]);
    });

    it.each([
      // Another object than what it is made from.
      [`[new Tagged()].groupBy((t) => "k").tagOf()`, "extension"],
      [`[new Tagged()].sortBy((t) => t.id).tagOf()`, "extension"],
      // An object with some of its fields, which has no method of its class.
      [`new Tagged().omit(["id"]).tagOf()`, "extension"],
      [`new Tagged().withTag("t").omit(["id"]).tagOf()`, "extension"],
      // Values that have no such method.
      [`({ id: 1 }).mapOne((h) => h).tagOf()`, "extension"],
      [`({ item: { id: 1 } }).mapOne((h) => h.item).tagOf()`, "extension"],
      [`({ id: 1 }).withTag("t").tagOf()`, "extension"],
      [`({ item: 5 }).mapOne((h: { item: number }) => h.item).tagOf()`, "extension"],
      [`"x".decode<{ a: 1 }>().tagOf()`, "extension"],
      // A field of the name is no method.
      [`({ tagOf: 3 }).withTag("t").tagOf()`, "extension"],
      [`({ id: 1, values: [1, 2] }).omit(["id"]).values()`, [[1, 2]]],
      [`[{ by: "ann", values: 1 }].groupBy((o) => o.by).values()`, [[{ by: "ann", values: 1 }]]],
      [`[new Map([["a", 1]])].groupBy((m) => "k").values().length`, 1],
    ])("the extension runs, without a warning: %s", (expr, value) => {
      const { logged, diagnostics } = run(`${MADE_HEAD}log(${expr});`);
      expect(logged).toEqual([value]);
      expect(diagnostics).toEqual([]);
    });

    it("an extension that returns `any` is no warning", () => {
      const { logged, diagnostics } = run(
        `${MADE_HEAD}log("[1]".parse().values().next().value);\nconst v = "[2]".parse();\nlog(v.values().next().value);`
      );
      expect(logged).toEqual([1, 2]);
      expect(diagnostics).toEqual([]);
    });
  });

  it.each([
    [`let v = "a".toTeam().name; v = { shout: () => "own" };`, "own"],
    [`let v = "a".toTeam().name; ({ v } = { v: { shout: () => "own" } });`, "own"],
    [`let v = "a".toTeam().name; for (v of [{ shout: () => "own" }]);`, "own"],
  ])("a variable that is given another kind of value: %s", (body, value) => {
    const { logged, diagnostics } = run(`${body}\nlog(v.shout());`);
    expect(logged).toEqual([value]);
    expect(diagnostics).toEqual([warning("'v'", "shout")]);
  });

  it.each([
    [`let v = [1].mapAll(inc); v = v.mapAll(inc); v = v.filter((n: number) => n > 0);`, [4]],
    [`let v = [1].mapAll(inc); if (v.length > 5) v = null; else v = [5];`, [6]],
  ])("a variable that is given the same kind of value has its type: %s", (body, value) => {
    const { logged, diagnostics } = run(`${body}\nlog(v.mapAll(inc));`);
    expect(diagnostics).toEqual([]);
    expect(logged).toEqual([value]);
  });

  it.each([
    [`let v = "a".toTeam(); v = { ...v, name: "z" };`, `v.nameOf()`, "z"],
    [`let v = "a".toTeam(), w = "b".toTeam(); [v, w] = [w, v];`, `v.nameOf()`, "b"],
    [`let v = "a".toTeam(); const make = () => "q".toTeam(); v = make();`, `v.nameOf()`, "q"],
    [`let v = "a".toTeam(); const o = { t: "b".toTeam() }; v = o.t;`, `v.nameOf()`, "b"],
    [`let v = "a".toTeam(); v = JSON.parse(JSON.stringify(v));`, `v.nameOf()`, "a"],
    [`let v = "a".toTeam(); for (const c of [v]) v = c;`, `v.nameOf()`, "a"],
    [`let v = "ab".shout(); v = v || "none";`, `v.shout()`, "AB!!"],
    [`let v = [1].mapAll(inc); v = v.length > 5 ? [] : v;`, `v.mapAll(inc)`, [3]],
    [`let v = 2.0.twice(); v = v + 1;`, `v.twice()`, 10],
  ])("a variable has the type of its first value: %s", (body, expr, value) => {
    const { logged, diagnostics } = run(`
/** @extension */
function nameOf(self: { name: string; people: unknown[] }): string { return self.name; }
${body}
log(${expr});`);
    expect(diagnostics).toEqual([]);
    expect(logged).toEqual([value]);
  });

  it("variables that are made of each other take no longer", () => {
    const all = Array.from({ length: 40 }, (_, i) => i);
    const { logged, diagnostics } = run(
      [
        ...all.map((i) => `let v${i} = [${i}].mapAll(inc);`),
        ...all.flatMap((i) => all.filter((j) => j > i).map((j) => `v${i} = v${j}.mapAll(inc);`)),
        `log(v0.mapAll(inc).length);`,
      ].join("\n")
    );
    expect(diagnostics).toEqual([]);
    expect(logged).toEqual([1]);
  }, 10_000);

  it("a variable that starts as a part of a result, and is given another value, is a warning", () => {
    const { diagnostics } = run(
      `export const f = () => { let n = "a".toTeam().people[0].age; n++; return n.twice(); };`
    );
    expect(diagnostics).toEqual([warning("'n'", "twice")]);
  });

  describe("overloads and rest parameters", () => {
    const OPEN = `
import { Tagged, tagOf, open, openLater, find, mix, orElse } from "./made";
const plain = { id: 1 };
`;
    it.each([
      `"x".find("tagged")!`,
      `(await "x".openLater("tagged"))`,
      `plain.mix({ z: 1 }, new Tagged())!`,
      `plain.mix(...[{ z: 1 }, new Tagged()])!`,
      `(undefined as { id: number } | undefined).orElse(plain, new Tagged())!`,
    ])("another overload or argument can make the value: %s", (expr) => {
      const { code, diagnostics } = run(`${OPEN}export const f = async () => ${expr}.tagOf();`);
      expect(code).toMatch(/\.tagOf\(\)/);
      expect(diagnostics).toEqual([warning(it_, "tagOf")]);
    });

    it("the result of the call itself has the type of the first that fits", () => {
      const { logged, diagnostics } = run(`${OPEN}log("x".open("plain").tagOf());`);
      expect(logged).toEqual(["extension"]);
      expect(diagnostics).toEqual([]);
    });
  });

  it.each([
    [`user?.tags.mapAll((t) => t).firstOf()`, "b"],
    [`user?.tags.mapAll((t) => t + "!").mapAll((t) => t + "?")`, ["b!?"]],
    [`users.find((u) => u.id === 1)?.same().firstOf()?.tags`, ["b"]],
    [`users.find((u) => u.id === 2)?.same().firstOf()`, undefined],
  ])("a chain with `?.`: %s", (expr, value) => {
    const { logged, diagnostics } = run(`
import { same } from "./ext";
const user = { id: 1, tags: ["b"] };
const users = [user];
log(${expr});`);
    expect(diagnostics).toEqual([]);
    expect(logged).toEqual([value]);
  });

  it("is no warning for a name that a built-in type has a method of", () => {
    const { logged, diagnostics } = run(`
import { map, values } from "./made";
const orders = [{ by: "ann", lines: [1, 2] }];
log(orders.firstOf()!.lines.map((n: number) => n + 1));
log(orders.mapAll((o) => o.lines.map((n: number) => n)));`);
    expect(logged).toEqual([[2, 3], [[1, 2]]]);
    expect(diagnostics).toEqual([]);
  });

  it.each([
    [`const v = ["a"].mapAll((s) => s.shout());`, "'s'"],
    [`const v = [{ name: "a" }].mapAll(function ({ name }) { return name.shout(); });`, "'name'"],
    [`const v = ["a"].mapAll(String).map((s) => s.shout());`, "'s'"],
    [`const v = ["a"].mapAll((s) => { const [first] = [s]; return first.shout(); });`, "'first'"],
  ])("the parameter of a function that an extension call takes: %s", (body, name) => {
    expect(run(`export const f = () => { ${body} };`).diagnostics).toEqual([
      warning(name, "shout"),
    ]);
  });

  it.each([
    [
      `class C { v = "a".toTeam().people.reduce((s: string) => s, ""); f() { return this.v.shout(); } }`,
    ],
    [`const o = { v: [1].firstOf()! }; const f = () => o.v.twice();`],
    [`function made() { return [1].firstOf()!; } const f = () => made().twice();`],
    [`const id = <T>(t: T) => t; const f = () => id([1].firstOf()!).twice();`],
    [`import { team } from "./teams"; const f = () => team.name.shout();`],
    [`import { makeTeam as m } from "./teams"; const f = () => m().name.shout();`],
    [`import { Repo } from "./teams"; const f = () => new Repo().find().name.shout();`],
    [`import * as all from "./teams"; const f = () => all.team.name.shout();`],
    [`let t; t = "a".toTeam(); const f = () => t.name.shout();`],
    [`const o = { ..."a".toTeam() }; const f = () => o.name.shout();`],
    [
      `const on = <T, R>(t: T, f: (t: T) => R) => f(t); const f = () => on("a".toTeam(), (t) => t.name.shout());`,
    ],
  ])("what sugar made, kept in a property, returned or made elsewhere: %s", (body) => {
    expect(run(body).diagnostics).toEqual([
      expect.stringMatching(/^warning: .*can't tell the type/),
    ]);
  });

  it("an element that can be undefined is one, and with a `!` it is not", () => {
    const options = { noUncheckedIndexedAccess: true };
    expect(
      run(`export const f = () => "a".toTeam().people[0].name.shout();`, options).diagnostics
    ).toEqual([warning(it_, "shout")]);
    const { logged, diagnostics } = run(`log("a".toTeam().people[0]!.name.shout());`, options);
    expect(diagnostics).toEqual([]);
    expect(logged).toEqual(["ANN!"]);
  });

  it.each([
    ["a method of its own", `log([1, 2].mapAll(inc)[0].toFixed(1));`, "2.0"],
    ["a declared any", `const v: any = { twice: () => 1 }; log(v.twice());`, 1],
  ])("is no warning for %s", (_, body, value) => {
    const { logged, diagnostics } = run(body);
    expect(diagnostics).toEqual([]);
    expect(logged).toEqual([value]);
  });

  it.each([
    `gone.list().mapAll(inc)`,
    `list().mapAll(inc)`,
    `new List().items.mapAll(inc)`,
    `(await list()).mapAll(inc)`,
    `kept.mapAll(inc)`,
    `kept.items[0].mapAll(inc)`,
    `list((x) => x.mapAll(inc))`,
    `(kept ?? []).mapAll(inc)`,
    `undeclared.mapAll(inc)`,
  ])("is no warning for what an unresolved module gave: %s", (expr) => {
    const source = `
// @ts-ignore
import * as gone from "./gone";
// @ts-ignore
import { list, List } from "./gone";
const kept = list();
export const f = async () => ${expr};`;
    expect(transform(HEAD + source).diagnostics).toEqual([]);
  });

  describe("two extensions of one name, by what its elements are", () => {
    const NUMS = `
import { total } from "./ext";
/** @extension */
const Nums = { total(self: number[]): number { return self.reduce((a, b) => a + b, 0); } };
`;
    it("calls one and warns where that can't be told", () => {
      const { logged, diagnostics } = run(
        `${NUMS}log([1, 2].mapAll(inc).filter((n: number) => n > 0).total());`
      );
      expect(logged).toEqual(["of 2"]);
      expect(diagnostics).toEqual([
        expect.stringMatching(
          /^warning: Ambiguous extension method 'total': typesugar calls 'total', but it can't tell all of the type of the value \('B\[\]'\), and 'Nums\.total' may be/
        ),
      ]);
    });

    it("warns too when the value has more than its type says", () => {
      const { logged, diagnostics } = run(`
import { withTag, info } from "./made";
/** @extension */
const Ids = { info(self: { id: number }): string { return "by id"; } };
log({ id: 1 }.withTag("t").info());
log({ q: 1 }.withTag("t").info());`);
      expect(logged).toEqual(["by tag", "by tag"]);
      expect(diagnostics).toEqual([
        expect.stringMatching(
          /^warning: Ambiguous extension method 'info': typesugar calls 'info'/
        ),
      ]);
    });

    it("is none where the elements are known from the receiver", () => {
      const { logged, diagnostics } = run(`
import { sortBy } from "./made";
${NUMS}log([{ age: 1 }].sortBy((u) => u.age).total());`);
      expect(diagnostics).toEqual([]);
      expect(logged).toEqual(["of 1"]);
    });

    it("is none where it can", () => {
      const { logged, diagnostics } = run(
        `${NUMS}const ns: number[] = [1, 2].mapAll(inc);\nlog(ns.total());\nlog("a".toTeam().people.total());`
      );
      expect(diagnostics).toEqual([]);
      expect(logged).toEqual([5, "of 1"]);
    });
  });

  it("a method that the result surely lacks is still an error", () => {
    const { diagnostics } = run(`export const f = () => "a".toTeam().name.twice();`);
    expect(diagnostics).toEqual([
      expect.stringMatching(/^error: 'twice' is not a method of 'string', the type typesugar/),
    ]);
  });
});
