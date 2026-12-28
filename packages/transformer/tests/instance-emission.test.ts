/**
 * What is written for a generic instance (PEP-073, "What is emitted"): a variable that the first
 * use fills, where it is declared, and that files which import each other can load from each end.
 * The programs run as ES modules in Node: a value that isn't ready throws there, as in CommonJS
 * it doesn't.
 */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as ts from "typescript";
import { projectFolder } from "./cli-project.js";
import { transformAll, typecheck, type Files } from "./external-types-harness.js";

const root = projectFolder("emission");

/** Transforms `files`, which have to be right, and still type-check after it. */
function expand(files: Files): Files {
  const t = transformAll(files);
  for (const file of Object.keys(files)) expect(t.diagnostics[file], file).toEqual([]);
  expect(typecheck(t.code)).toEqual([]);
  return t.code;
}

let runs = 0;
/** What Node prints for `code`, started at each of `entries`. */
function printed(code: Files, entries: string[], module = ts.ModuleKind.ES2022): string[] {
  const dir = path.join(root, String(runs++));
  fs.mkdirSync(dir);
  const type = module === ts.ModuleKind.CommonJS ? "commonjs" : "module";
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type }));
  for (const [file, text] of Object.entries(code)) {
    const { outputText } = ts.transpileModule(text, {
      compilerOptions: { module, target: ts.ScriptTarget.ES2022 },
    });
    fs.writeFileSync(path.join(dir, file.replace(/\.ts$/, ".js")), outputText);
  }
  return entries.map((entry) =>
    execFileSync(process.execPath, [entry], { cwd: dir, encoding: "utf8" }).trim()
  );
}

/** The lines of `code` that declare what an instance needs. */
const declared = (code: string): string[] =>
  code
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^(var|let|function) eq/.test(line));

describe("the variable of a generic instance", () => {
  it("is filled by its first use, and shared by the uses in a file", () => {
    const code = expand({
      "main.ts": `import { summon, type Eq } from "typesugar";
/** @derive(Eq) */
export interface Product {
  name: string;
  tags: Set<string>;
  old: Set<string>;
  stock: Map<string, number>;
}
export const tags = summon<Eq<Set<string>>>();
const a: Product = { name: "a", tags: new Set(["x", "y"]), old: new Set(), stock: new Map([["s", 1]]) };
const b: Product = { ...a, tags: new Set(["y", "x"]) };
console.log(Product.Eq.equals(a, b), Product.Eq.equals(a, { ...b, stock: new Map([["s", 2]]) }));
`,
    });
    expect(declared(code["main.ts"])).toEqual([
      "var eqSet_eqString: Eq<Set<string>> | undefined;",
      "var eqMap_eqString_eqNumber: Eq<Map<string, number>> | undefined;",
    ]);
    expect(code["main.ts"]).toContain(
      "(eqSet_eqString ??= eqSet(eqString)).equals(a.tags, b.tags)"
    );
    expect(code["main.ts"]).toContain("tags = (eqSet_eqString ??= eqSet(eqString))");
    expect(printed(code, ["main.js"])).toEqual(["true false"]);
  });

  it("isn't exported, and has another name if the file uses that one", () => {
    const code = expand({
      "main.ts": `import type { Eq } from "typesugar";
export const eqSet_eqString = 1;
/** @derive(Eq) */
export interface P { tags: Set<string> }
console.log(P.Eq.equals({ tags: new Set("a") }, { tags: new Set("a") }), eqSet_eqString);
`,
    });
    const [line, ...others] = declared(code["main.ts"]);
    expect(others).toEqual([]);
    expect(line).toMatch(/^var eqSet_eqString\w+: Eq<Set<string>> \| undefined;$/);
    expect(printed(code, ["main.js"])).toEqual(["true 1"]);
  });

  it("goes after a directive", () => {
    const code = expand({
      "main.ts": `"use client";
import type { Eq } from "typesugar";
/** @derive(Eq) */
export interface P { tags: Set<string> }
`,
    });
    expect(code["main.ts"].trimStart().startsWith('"use client"')).toBe(true);
  });

  it("is a let in the block that declares the type", () => {
    const code = expand({
      "main.ts": `import { summon, type Eq } from "typesugar";
function outer(n: number): boolean {
  if (n > 0) {
    /** @derive(Eq) */
    interface Local { n: number }
    const eq = summon<Eq<Set<Local>>>();
    return eq.equals(new Set([{ n }]), new Set([{ n: 1 }]));
  }
  return summon<Eq<Set<number>>>().equals(new Set([n]), new Set([0]));
}
console.log(outer(1), outer(2), outer(0));
`,
    });
    const [first, second, ...others] = declared(code["main.ts"]);
    expect(others).toEqual([]);
    expect([first, second].sort()).toEqual([
      expect.stringMatching(/^let eqSet_\w+: Eq<Set<Local>> \| undefined;$/),
      "var eqSet_eqNumber: Eq<Set<number>> | undefined;",
    ]);
    expect(printed(code, ["main.js"])).toEqual(["true false true"]);
  });

  // `ReturnType` and `typeof` bring a type out of the block that declares it.
  it("goes around the use, for a type of a block that it is used outside of", () => {
    const code = expand({
      "main.ts": `import { implicit, summon, type Eq } from "typesugar";
function make(tag: string) {
  type Tags = Set<string>;
  const tags: Tags = new Set([tag]);
  return { tags };
}
class Shop {
  parts() {
    interface Part { n: number }
    const parts: Map<string, Part[]> = new Map();
    return parts;
  }
}
function same<A>(a: A, b: A, eq: Eq<A> = implicit()): boolean { return eq.equals(a, b); }
/** @derive(Eq) */
export interface Row { tags: ReturnType<typeof make>["tags"] }
const [x, y] = [make("a"), make("b")];
console.log(summon<Eq<typeof x.tags>>().equals(x.tags, y.tags), same(x.tags, make("a").tags), Row.Eq.equals(x, y));
function inside(): boolean {
  const z = make("a");
  return summon<Eq<typeof z.tags>>().equals(x.tags, z.tags);
}
console.log(inside());
`,
    });
    expect(declared(code["main.ts"])).toEqual(["var eqSet_eqString: Eq<Set<string>> | undefined;"]);
    expect(printed(code, ["main.js"])).toEqual(["false true false\ntrue"]);
  });

  it("isn't there if only another block can write the type", () => {
    const code = expand({
      "main.ts": `import { summon, type Eq } from "typesugar";
function make(n: number) {
  /** @impl */ function eqPart(): Eq<Part> { return { equals: (a, b) => a.n === b.n, notEquals: (a, b) => a.n !== b.n }; }
  interface Part { n: number }
  void eqPart;
  return new Set<{ part: Part } | null>([{ part: { n } }]);
}
function part(n: number) {
  interface Part { n: number }
  const one: Part = { n };
  return one;
}
/** @impl */ const eqHeld: Eq<{ part: { n: number } }> = { equals: (a, b) => a.part.n === b.part.n, notEquals: (a, b) => a.part.n !== b.part.n };
/** @derive(Eq) */
export interface Row { set: ReturnType<typeof make> }
/** @derive(Eq) */
export interface Other { set: Set<{ part: ReturnType<typeof part> } | null> }
const other = (n: number): Other => ({ set: new Set([{ part: part(n) }, null]) });
console.log(Row.Eq.equals({ set: make(1) }, { set: make(1) }), Row.Eq.equals({ set: make(1) }, { set: make(2) }));
console.log(Other.Eq.equals(other(1), other(1)), Other.Eq.equals(other(1), other(2)));
`,
    });
    expect(printed(code, ["main.js"])).toEqual(["true false\ntrue false"]);
  });

  it("is one for a type and an alias of it", () => {
    const code = expand({
      "main.ts": `import type { Eq } from "typesugar";
type Name = string | null;
/** @derive(Eq) */
export interface P { a: Set<Name>; b: Set<string | null> }
`,
    });
    expect(declared(code["main.ts"])).toEqual([
      expect.stringMatching(/^function \w+\(\): Eq<Name> \{$/),
      expect.stringMatching(/^var \w+: Eq<Set<Name>> \| undefined;$/),
    ]);
  });

  // `mine` can't be used in its own value, so the imported one is, there only.
  it("is another for the same type made of another instance", () => {
    const code = expand({
      "coin.ts": `import type { Eq } from "typesugar";
export interface Coin { n: number; id: number }
/** @impl */ export const eqCoin: Eq<Coin> = { equals: (a, b) => a.n === b.n, notEquals: (a, b) => a.n !== b.n };
`,
      "main.ts": `import { summon, type Eq } from "typesugar";
import { eqCoin, type Coin } from "./coin.js";
interface Box<A> { value: A }
/** @impl */ function eqBox<A>(E: Eq<A>): Eq<Box<A>> { return { equals: (a, b) => E.equals(a.value, b.value), notEquals: (a, b) => !E.equals(a.value, b.value) }; }
const withId = (e: Eq<Box<Coin>>): Eq<Coin> => ({ equals: (a, b) => a.id === b.id && e.equals({ value: a }, { value: b }), notEquals: () => false });
/** @impl */ const mine: Eq<Coin> = withId(summon<Eq<Box<Coin>>>());
const [a, b]: Coin[] = [{ n: 1, id: 1 }, { n: 1, id: 2 }];
console.log(summon<Eq<Box<Coin>>>().equals({ value: a }, { value: b }), eqCoin === (mine as unknown));
`,
    });
    expect(printed(code, ["main.js"])).toEqual(["false false"]);
  });

  it("is a let in the function whose type parameter it is for", () => {
    const code = expand({
      "main.ts": `import { summon, type Eq } from "typesugar";
interface Tag<T> { of: T; id: number }
/** @impl */ function eqTag<T>(): Eq<Tag<T>> { return { equals: (a, b) => a.id === b.id, notEquals: (a, b) => a.id !== b.id }; }
function same<T>(a: Tag<T>, b: Tag<T>): boolean { if (a.id < 0) return false; return summon<Eq<Tag<T>>>().equals(a, b); }
const itself = <T>(a: Tag<T>): boolean => summon<Eq<Tag<T>>>().equals(a, a);
console.log(same({ of: 1, id: 1 }, { of: 2, id: 1 }), same({ of: "a", id: 1 }, { of: "a", id: 2 }), itself({ of: 1, id: 1 }));
`,
    });
    expect(code["main.ts"].match(/(var|let) eqTag\w+: .*? \| undefined/g)).toEqual([
      expect.stringMatching(/^let eqTag\w+: Eq<Tag<T>> \| undefined$/),
    ]);
    expect(printed(code, ["main.js"])).toEqual(["true false true"]);
  });

  // The checker writes `any` for the rest of such a type.
  it("isn't there for a type without an end that has no name there", () => {
    const code = expand({
      "main.ts": `import { summon, type Eq } from "typesugar";
interface Tag<T> { of: T; id: number }
/** @impl */ function eqTag<T>(): Eq<Tag<T>> { return { equals: (a, b) => a.id === b.id, notEquals: (a, b) => a.id !== b.id }; }
function make() {
  type Tree = [string, Tree | null];
  const tag: Tag<Tree> = { of: ["a", null], id: 1 };
  return tag;
}
console.log(summon<Eq<ReturnType<typeof make>>>().equals(make(), make()));
`,
    });
    expect(code["main.ts"]).not.toMatch(/\bany\b/);
    expect(printed(code, ["main.js"])).toEqual(["true"]);
  });

  // As a Zod schema that has itself in it.
  it("isn't there for a type that says itself, which the checker cuts short", () => {
    const code = expand({
      "main.ts": `import { implicit } from "typesugar";
class Shape<S> { constructor(readonly shape: S) {} }
class List<T> { constructor(readonly of: T) {} }
/** @typeclass */ interface Shown<S> { shown(value: S): string }
/** @impl */ function shownShape<S extends { name: string }>(): Shown<Shape<S>> { return { shown: ({ shape }) => shape.name }; }
const cat = new Shape({ name: "cat", get kittens() { return new List(cat); } });
function pass<S>(value: S, S: Shown<S> = implicit()): S { console.log(S.shown(value)); return value; }
const name: string = pass(cat).shape.kittens.of.shape.name;
// @ts-expect-error: a string
const wrong: number = pass(cat).shape.kittens.of.shape.name;
console.log(name === wrong as unknown);
`,
    });
    expect(code["main.ts"]).not.toContain("elided");
    expect(printed(code, ["main.js"])).toEqual(["cat\ncat\ntrue"]);
  });

  it("a derive writes such a type with `any` in it", () => {
    const { code, diagnostics } = transformAll({
      "main.ts": `import { derived, type Clone } from "typesugar";
class List<T> { constructor(readonly of: T) {} }
const cat = { name: "cat", get kittens() { return new List(cat); } };
interface Box<A> { n: number; tag?: A }
type CloneBox<A> = Clone<Box<A>>;
const cloneCat = derived<CloneBox<typeof cat>>();
console.log(cloneCat.clone({ n: 1 }).n);
`,
    });
    expect(diagnostics["main.ts"]).toEqual([expect.stringContaining("copied by reference")]);
    expect(typecheck(code)).toEqual([]);
    expect(printed(code, ["main.js"])).toEqual(["1"]);
  });

  it("has its type in a comment in JavaScript", () => {
    const { code, diagnostics } = transformAll(
      {
        "values.ts": `import { implicit, type Eq } from "typesugar";
export function same<A>(a: A, b: A, E: Eq<A> = implicit()): boolean { return E.equals(a, b); }
export const some = new Set([1, 2]);
export const globs = new Set<"src/**/*.ts" | "b">(["b"]);
`,
        "main.js": `import { globs, same, some } from "./values.js";
export const isSameGlobs = same(globs, globs);
export const isSame = same(some, new Set([2, 1]));
/** @type {string} */ export const wrong = same(some, some);
`,
      },
      undefined,
      { allowJs: true, checkJs: true }
    );
    expect(diagnostics["main.js"]).toEqual([]);
    expect(code["main.js"]).toMatch(
      /^\/\*\* @type \{.*Eq<Set<number>> \| undefined\} \*\/\nvar \w+;$/m
    );
    expect(typecheck(code, { allowJs: true, checkJs: true })).toEqual([
      "main.js: Type 'boolean' is not assignable to type 'string'.",
    ]);
  });

  // `Clone` writes the fields of `P` in their order, and those of `b` in place.
  it("isn't left behind by a derive that fails", () => {
    const { code, diagnostics } = transformAll({
      "main.ts": `import type { Clone } from "@typesugar/std";
class Box<A> { constructor(readonly value: A) {} }
/** @impl */ function cloneBox<A>(C: Clone<A>): Clone<Box<A>> { return { clone: (b) => new Box(C.clone(b.value)) }; }
/** @derive(Clone) */
export interface P { a: Box<number>; b: { run: Box<() => void> } }
/** @derive(Clone) */
export interface Q { a: Box<string> }
`,
    });
    expect(diagnostics["main.ts"].join("\n")).toMatch(/TS9106.*'P'/);
    expect(code["main.ts"].match(/^var .*/gm)).toEqual([
      "var cloneBox_cloneString: Clone<Box<string>> | undefined;",
    ]);
  });

  it("is declared again when the same program transforms the file again", () => {
    const main = `import type { Eq } from "typesugar";
/** @derive(Eq) */
export interface P { a: Set<number> }
`;
    const { code } = transformAll({ "main.ts": main }, ["main.ts", "main.ts"]);
    expect(declared(code["main.ts"])).toEqual(["var eqSet_eqNumber: Eq<Set<number>> | undefined;"]);
    expect(typecheck(code)).toEqual([]);
  });

  it("isn't there for a type of a switch clause without braces", () => {
    const code = expand({
      "main.ts": `import { summon, type Eq } from "typesugar";
function pick(n: number): boolean {
  switch (n) {
    case 0:
      return false;
    default:
      /** @derive(Eq) */
      interface Local { n: number }
      return summon<Eq<Set<Local>>>().equals(new Set([{ n }]), new Set([{ n: 1 }]));
  }
}
console.log(pick(0), pick(1), pick(2));
`,
    });
    expect(declared(code["main.ts"])).toEqual([]);
    expect(printed(code, ["main.js"])).toEqual(["false true false"]);
  });
});

describe("a type that a derive takes apart in a container", () => {
  it("gets a function, which the containers of that type share", () => {
    const code = expand({
      "main.ts": `import type { Eq } from "typesugar";
/** @derive(Eq) */
export interface P {
  a: Set<string | null>;
  b: Map<string, string | null>;
  c: Set<[string, number]>;
}
const p = (a: string | null, n: number): P => ({ a: new Set([a]), b: new Map([["k", a]]), c: new Set([["c", n]]) });
console.log(P.Eq.equals(p(null, 1), p(null, 1)), P.Eq.equals(p(null, 1), p("null", 1)), P.Eq.equals(p("x", 1), p("x", 2)));
`,
    });
    const functions = declared(code["main.ts"]).filter((line) => line.startsWith("function"));
    expect(functions).toEqual(["function eq_string_or_null(): Eq<string | null> {"]);
    expect(printed(code, ["main.js"])).toEqual(["true false false"]);
  });

  // Its type is written outside the block, and its code uses what the block declares.
  it("gets it in the block that declares an instance it uses", () => {
    const code = expand({
      "main.ts": `import { summon, type Eq } from "typesugar";
import type { Clone } from "@typesugar/std";
type Made = ReturnType<typeof make>;
type Maybe = Made | null;
interface Wrap { made: Made }
interface Bag { by: { [name: string]: Made } }
class Box<A> { constructor(readonly value: A) {} }
/** @impl */ function cloneBox<A>(C: Clone<A>): Clone<Box<A>> { return { clone: (b) => new Box(C.clone(b.value)) }; }
function make() {
  /** @derive(Eq, Clone) */
  interface Coin { when: Date }
  const coin: Coin = { when: new Date(0) };
  if (coin.when) {
    /** @derive(Eq) */
    interface P { a: Set<Maybe> }
    /** @derive(Clone) */
    interface Q { wrap: Box<Wrap | null>; bag: Box<Bag> }
    const p = (): P => ({ a: new Set([coin, null]) });
    const q: Q = { wrap: new Box<Wrap | null>({ made: coin }), bag: new Box<Bag>({ by: { a: coin } }) };
    const copy = summon<Clone<Q>>().clone(q);
    console.log(summon<Eq<P>>().equals(p(), p()), Object.is(copy.wrap.value!.made, coin), Object.is(copy.bag.value.by.a, coin));
  }
  return coin;
}
make();
`,
    });
    const main = code["main.ts"];
    const top = main.split("\n").filter((line) => /^(var|let|function) /.test(line));
    expect(top).toEqual([expect.stringContaining("function make()")]);
    expect(printed(code, ["main.js"])).toEqual(["true false false"]);
  });
});

describe("files that import each other", () => {
  const PAIR = {
    "a.ts": `import type { Eq } from "typesugar";
import { B } from "./b.js";
/** @derive(Eq) */
export interface A { n: number; bs: Set<B> }
`,
    "b.ts": `import type { Eq } from "typesugar";
import { A } from "./a.js";
/** @derive(Eq) */
export interface B { n: number; as: Set<A> }
`,
    ...Object.fromEntries(
      [
        ["a", "b"],
        ["b", "a"],
      ].map(([first, second]) => [
        `from-${first}.ts`,
        `import "./${first}.js";
import "./${second}.js";
import { A } from "./a.js";
import type { B } from "./b.js";
const a = (n: number, ...bs: B[]): A => ({ n, bs: new Set(bs) });
const b = (n: number, ...as: A[]): B => ({ n, as: new Set(as) });
const x = a(1, b(1), b(2, a(3)));
console.log(A.Eq.equals(x, a(1, b(2, a(3)), b(1))), A.Eq.equals(x, a(1, b(1), b(2, a(4)))));
`,
      ])
    ),
  };

  it("load from each end", () => {
    const code = expand(PAIR);
    const entries = ["from-a.js", "from-b.js"];
    expect(printed(code, entries)).toEqual(["true false", "true false"]);
    expect(printed(code, entries, ts.ModuleKind.CommonJS)).toEqual(["true false", "true false"]);
  });

  it("can get the instance through a file that also exports them", () => {
    const code = expand({
      "barrel.ts": `export * from "./model.js";
export { eqSet, eqString } from "@typesugar/std";
export type { Eq } from "@typesugar/std";
`,
      "model.ts": `import { eqSet, eqString, type Eq } from "./barrel.js";
/** @derive(Eq) */
export interface P { tags: Set<string> }
`,
      "main.ts": `import { P } from "./barrel.js";
const p = (...tags: string[]): P => ({ tags: new Set(tags) });
console.log(P.Eq.equals(p("a", "b"), p("b", "a")), P.Eq.equals(p("a"), p("b")));
`,
    });
    expect(printed(code, ["main.js", "model.js"])).toEqual(["true false", ""]);
  });

  it("can call a function before its file has run", () => {
    const code = expand({
      "tags.ts": `import { summon } from "typesugar";
import { eqSet, eqString, type Eq } from "@typesugar/std";
import { isSame } from "./check.js";
export function sameTags(a: Set<string>, b: Set<string>): boolean {
  return summon<Eq<Set<string>>>().equals(a, b);
}
console.log(isSame, sameTags(new Set(["a"]), new Set(["b"])), !!eqSet(eqString));
`,
      "check.ts": `import { sameTags } from "./tags.js";
export const isSame = sameTags(new Set(["a", "b"]), new Set(["b", "a"]));
`,
    });
    expect(printed(code, ["tags.js"])).toEqual(["true false true"]);
  });

  // What this adds comes from a package, which is loaded before the project's files.
  it("can call it when the import of std's instances is added", () => {
    const code = expand({
      "tags.ts": `// About this file.

import { isSame } from "./check.js";
import { summon, type Eq } from "typesugar";
export function sameTags(a: Set<string>, b: Set<string>): boolean {
  return summon<Eq<Set<string>>>().equals(a, b);
}
console.log(isSame, sameTags(new Set(["a"]), new Set(["b"])));
`,
      "check.ts": `import { sameTags } from "./tags.js";
export const isSame = sameTags(new Set(), new Set());
`,
    });
    expect(code["tags.ts"].startsWith("// About this file.")).toBe(true);
    expect(printed(code, ["tags.js"])).toEqual(["true false"]);
    expect(printed(code, ["tags.js"], ts.ModuleKind.CommonJS)).toEqual(["true false"]);
  });

  // PEP-073, "What is emitted": the one limit. If this changes, so does the text there.
  it("keep a part that isn't ready, but only in CommonJS", () => {
    const code = expand({
      "tags.ts": `import { summon } from "typesugar";
import { eqSet, type Eq } from "@typesugar/std";
import { eqCi } from "./parts.js";
export function sameTags(a: string, b: string): string {
  try {
    return String(summon<Eq<Set<string>>>().equals(new Set([a]), new Set([b])));
  } catch {
    return "throws";
  }
}
console.log(sameTags("a", "A"));
export { eqCi, eqSet };
`,
      "parts.ts": `import type { Eq } from "@typesugar/std";
import { sameTags } from "./tags.js";
/** @impl */ export const eqCi: Eq<string> = {
  equals: (a, b) => a.toLowerCase() === b.toLowerCase(),
  notEquals: (a, b) => a.toLowerCase() !== b.toLowerCase(),
};
console.log(sameTags("a", "A"));
`,
    });
    expect(printed(code, ["parts.js"])).toEqual(["throws\ntrue"]);
    expect(printed(code, ["parts.js"], ts.ModuleKind.CommonJS)).toEqual(["throws\nthrows"]);
  });
});
