/**
 * `= implicit()` in a call that is written as a method: `p.same(q)` is `same(p, q)`, and
 * TypeScript decides which instance goes there, as it does for that. The call used to be
 * rewritten without an instance, with no message, and threw when it ran.
 */
import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import { SourceMap } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import * as ts from "typescript";
import { FunctionCalls, transformCode } from "@typesugar/transformer-core";
import * as std from "@typesugar/std";
import init from "../src/language-service.js";
import { TransformationPipeline } from "../src/pipeline.js";
import { rewriteProgramTexts } from "../src/program-texts.js";
import { CLI_TIMEOUT, cliProjects, found, hasBuild } from "./cli-project.js";
import { run, transformAll, transformErrors, typecheck } from "./external-types-harness.js";

const OPS = `import "typesugar/required";
import { type Eq, type Implicit, type Ord, type Show, implicit } from "typesugar";
export const same = <A,>(self: A, other: A, E: Eq<A> = implicit()): boolean => E.equals(self, other);
export function uniq<A>(self: readonly A[], E: Eq<A> = implicit()): A[] {
  return self.filter((x, i) => self.findIndex((y) => E.equals(x, y)) === i);
}
export function sortedBy<A, B>(self: readonly A[], by: (a: A) => B, O: Ord<B> = implicit()): A[] {
  return [...self].sort((x, y) => O.compare(by(x), by(y)));
}
export function shown<A>(self: A, pre = "<", S: Show<A> = implicit()): string { return pre + S.show(self); }
export function both<A, B>(self: A, b: B, S: Show<A> = implicit(), T: Show<B> = implicit()): string {
  return S.show(self) + "&" + T.show(b);
}
export function kept<A>(self: A, S: Show<A> = implicit()): A { S.show(self); return self; }
export function words<A extends string>(self: readonly A[], S: Show<A> = implicit()): string {
  return self.map(S.show).join();
}
export function by<A, B extends string>(self: A, f: (a: A) => B, S: Show<B> = implicit()): string {
  return S.show(f(self));
}
/** @extension */
export function each<A>(self: readonly A[], S: Show<A> = implicit()): string {
  return self.length > 0 ? S.show(self[0]) + self.slice(1).each() : "";
}
export function with2<A>(self: A, f: (a: A) => A, S: Show<A> = implicit()): string { return S.show(f(self)); }
export class Box<A> { constructor(readonly held: A) {} }
export function boxed<A>(self: A, b: Box<A>, S: Show<A> = implicit()): string { return S.show(b.held); }
export function put<A, B>(self: A, b: B, S: Show<B> = implicit()): Box<B> { S.show(b); return new Box(b); }
export function constant<A, const B>(self: A, b: B, S: Show<B> = implicit()): string { return S.show(b); }
export function first<A>(self: readonly A[]): A | undefined { return self[0]; }
export function wrapped<A>(self: A): { v: A } { return { v: self }; }
export function over<A>(self: A, by: number): A;
export function over<A>(self: A, by: string, S?: Show<A>): A[];
export function over(self: unknown, by: unknown): unknown { return typeof by === "number" ? self : [self]; }
export function plus(self: number, by: number): number;
export function plus<A>(self: A, by: A, S?: Implicit<Show<A>>): string;
export function plus(self: unknown, by: unknown, S?: Show<any>): unknown { return typeof self === "number" ? self + Number(by) : S!.show(self); }
export const three = 3;
export const ops = { eq<A>(self: A, other: A, E: Eq<A> = implicit()): boolean { return E.equals(self, other); } };
export function between<A>(self: A, low: A, high: A, O: Ord<A> = implicit()): boolean {
  return O.compare(low, self) <= 0 && O.compare(self, high) <= 0;
}
`;
const HEAD = `import { type Eq, type Show, comptime, implicit } from "typesugar";
import {
  Box, between, both, boxed, by, constant, each, first, kept, over, plus, put, same, shown, sortedBy, three, uniq, with2, words, wrapped,
} from "./ops.js";
/** @extension */
import { ops } from "./ops.js";
/** @derive(Eq, Show) */
export interface P { x: number; name: string }
const p: P = { x: 1, name: "a" };
const q: P = { x: 1, name: "a" };
const r: P = { x: 2, name: "b" };
/** @derive(Show) */
interface Tall extends P { height: number }
const tall: Tall = { x: 1, name: "t", height: 2 };
const never = { equals: () => false, notEquals: () => true };
/** @extension */
function local<A>(self: A, S: Show<A> = implicit()): string { return "local " + S.show(self); }
/** @extension */
function named(self: P, S: Show<P> = implicit()): string { return S.show(self); }
/** @impl Show<1> */
const showOne: Show<1> = { show: () => "one" };
/** @impl Show<"a"> */
const showA: Show<"a"> = { show: () => "letter" };
/** @impl Show<P[]> */
const showPs: Show<P[]> = { show: (ps) => ps.map((one) => one.name).join() };
const two = 2;
const exact: { readonly at: 1 } = { at: 1 };
const ignore = <T,>(t: T): T => t;
function xOf(a: P): number;
function xOf(a: P | string): string;
function xOf(a: P | string): unknown { return typeof a === "string" ? a : a.name; }
`;

/** Instances that only the rules of scope and of the best match tell apart. */
const PICKED_OPS = `import "typesugar/required";
import { type Eq, implicit } from "typesugar";
/** @typeclass */ export interface Handler<In, Out> { run(a: In): Out }
export interface Dog { bark: string }
export class Tag { constructor(readonly id: number) {} }
/** @impl */ export const bark: Handler<Dog, string> = { run: (a) => a.bark };
/** @impl */ export function eqSet<A>(E: Eq<A>): Eq<Set<A>> {
  return { equals: (a, b) => a.size === b.size && [...a].every((x) => [...b].some((y) => E.equals(x, y))), notEquals: () => false };
}
export function same<A>(self: A, other: A, E: Eq<A> = implicit()): boolean { return E.equals(self, other); }
export function get<A, B>(self: A, H: Handler<A, B> = implicit()): B { return H.run(self); }
export function getOr<A, B = null>(self: A, H: Handler<A, B> = implicit()): B { return H.run(self); }
export function call<A, B>(self: A, b: B, H: Handler<A, B> = implicit()): B { return H.run(self); }
export function list<A, B = null>(self: A, bs: B[], H: Handler<A, B> = implicit()): B { return H.run(self); }
export function done<A, B>(self: A, f: (b: B) => void, H: Handler<A, B> = implicit()): B { return H.run(self); }
`;
const PICKED_LOOSE = `import type { Eq } from "typesugar";
import { Tag } from "./ops.js";
export const tags: Eq<Tag> = { equals: (a, b) => a.id === b.id, notEquals: (a, b) => a.id !== b.id };
export const upper: Eq<string> = { equals: (a, b) => a.toUpperCase() === b.toUpperCase(), notEquals: () => false };
`;
const PICKED_HEAD = `import { type Eq, implicit } from "typesugar";
import { call, Dog, done, eqSet, get, getOr, list, same, Tag } from "./ops.js";
import { tags, upper } from "./loose.js";
void [eqSet, tags, upper];
const dog: Dog = { bark: "woof" };
/** @impl */ const setOfNumbers: Eq<Set<number>> = { equals: (a, b) => a.size > 9 || a === b, notEquals: () => false };
`;
const PICKED: readonly (readonly [method: string, call: string])[] = [
  // A generic instance, one for just this type, and one that is nearer.
  [`new Set(["a"]).same(new Set(["a"]))`, `same(new Set(["a"]), new Set(["a"]))`],
  ["new Set([true]).same(new Set([true]))", "same(new Set([true]), new Set([true]))"],
  [
    "new Set([new Set([true])]).same(new Set([new Set([true])]))",
    "same(new Set([new Set([true])]), new Set([new Set([true])]))",
  ],
  ["new Set([1]).same(new Set([1]))", "same(new Set([1]), new Set([1]))"],
  [
    "((E: Eq<Set<boolean>> = implicit()) => { void E; return new Set([true]).same(new Set([true])); })()",
    "((E: Eq<Set<boolean>> = implicit()) => { void E; return same(new Set([true]), new Set([true])); })()",
  ],
  // One without a tag, for a type that has none and for one that has.
  ["new Tag(1).same(new Tag(1))", "same(new Tag(1), new Tag(1))"],
  [`"a".same("A")`, `same("a", "A")`],
  // Where a `null` comes from.
  ["dog.get()", "get(dog)"],
  ["dog.getOr()", "getOr(dog)"],
  ["dog.call(null)", "call(dog, null)"],
  ["dog.call([])", "call(dog, [])"],
  ["dog.list([])", "list(dog, [])"],
  ["dog.done((b: null) => {})", "done(dog, (b: null) => {})"],
  ["((x: null) => x)(dog.get())", "((x: null) => x)(get(dog))"],
  [
    "(() => { const one: null = dog.get(); return one; })()",
    "(() => { const one: null = get(dog); return one; })()",
  ],
];

/** A call as a method, and the call of the function that it is. */
const CALLS: readonly (readonly [method: string, call: string])[] = [
  ["p.same(q)", "same(p, q)"],
  ["p.same(r)", "same(p, r)"],
  ["p.same(tall)", "same(p, tall)"],
  ["p.same<P>(tall)", "same<P>(p, tall)"],
  [`p.same({ x: 1, name: "a" })`, `same(p, { x: 1, name: "a" })`],
  ["p.same(q, never)", "same(p, q, never)"],
  ["p.same(...([q] as const))", "same(p, ...([q] as const))"],
  ["(2).between(...([1, 3] as const))", "between((2), ...([1, 3] as const))"],
  ["p.eq(q)", "ops.eq(p, q)"],
  ["(1).same(2)", "same((1), 2)"],
  ["two.same(2)", "same(two, 2)"],
  ["three.shown()", "shown(three)"],
  ["(1).kept()", "kept((1))"],
  ["ignore((1).kept())", "ignore(kept((1)))"],
  ["exact.at.shown()", "shown(exact.at)"],
  [`exact["at"].shown()`, `shown(exact["at"])`],
  ["[p, q, r].uniq()", "uniq([p, q, r])"],
  [`["a", "b"].words()`, `words(["a", "b"])`],
  [`["a", "b"].map((text) => text + "!").words()`, `words(["a", "b"].map((text) => text + "!"))`],
  ["[r, p].sortedBy((a) => a.x)", "sortedBy([r, p], (a) => a.x)"],
  ["[r, p].sortedBy(xOf)", "sortedBy([r, p], xOf)"],
  ["p.both(r.x)", "both(p, r.x)"],
  ["p.shown()", "shown(p)"],
  [`p.shown("[")`, `shown(p, "[")`],
  ["p.local()", "local(p)"],
  ["tall.named()", "named(tall)"],
  [`p.by(() => "a")`, `by(p, () => "a")`],
  ["p.with2((a) => a)", "with2(p, (a) => a)"],
  ["p.with2(ignore)", "with2(p, ignore)"],
  ["tall.boxed(new Box<P>(p))", "boxed(tall, new Box<P>(p))"],
  [
    `(() => { const box: Box<"a"> = p.put("a"); return box; })()`,
    `(() => { const box: Box<"a"> = put(p, "a"); return box; })()`,
  ],
  ["p.same?.(q)", "same(p, q)"],
  ["p.kept?.().same(q)", "same(kept(p), q)"],
  ["p.kept().same(q)", "same(kept(p), q)"],
  ["p.same(q.kept())", "same(p, kept(q))"],
  ["p.same(...[q.kept()] as const)", "same(p, ...[kept(q)] as const)"],
  ["[p, q].uniq().uniq()", "uniq(uniq([p, q]))"],
  ["([p, q].uniq()).uniq()", "uniq((uniq([p, q])))"],
  ["[p].uniq().map((x) => x.kept())", "uniq([p]).map((x) => kept(x))"],
  [
    "[p].uniq().map((x) => [x].uniq().map((y) => y.same(x)))",
    "uniq([p]).map((x) => uniq([x]).map((y) => same(y, x)))",
  ],
  ["[p].first()!.shown()", "shown(first([p])!)"],
  ["p.wrapped().v.shown()", "shown(wrapped(p).v)"],
  ["({ v: p.kept() }).v.shown()", "shown(({ v: kept(p) }).v)"],
  [
    "(() => { const all = [p.kept(), q]; return all.uniq(); })()",
    "(() => { const all = [kept(p), q]; return uniq(all); })()",
  ],
  [
    "(() => { let all = [p].uniq(); all = []; return all.uniq(); })()",
    "(() => { let all = uniq([p]); all = []; return uniq(all); })()",
  ],
  ["p.over(1).shown()", "shown(over(p, 1))"],
  [`p.over("a").shown()`, `shown(over(p, "a"))`],
  ["[p, r].each()", "each([p, r])"],
  ["`${p.shown()} and ${r.shown()}`", "`${shown(p)} and ${shown(r)}`"],
  [
    "(<A,>(a: A, b: A, E: Eq<A> = implicit()) => a.same(b))(p, q)",
    "(<A,>(a: A, b: A, E: Eq<A> = implicit()) => same(a, b))(p, q)",
  ],
  // An error for the one is an error for the other.
  ["(1).plus(2)", "plus((1), 2)"],
  [`p.same("a")`, `same(p, "a")`],
  ["tall.same(p)", "same(tall, p)"],
  ["p.by((a) => a.x)", "by(p, (a) => a.x)"],
  ["p.constant([p, r])", "constant(p, [p, r])"],
  ["({ at: 1 }).shown()", "shown(({ at: 1 }))"],
  ["p.same(JSON.parse(''))", "same(p, JSON.parse(''))"],
  // What a macro makes is a value too, other than that of one that takes the whole chain.
  [`comptime(() => "a").shown()`, `shown(comptime(() => "a"))`],
  [`(comptime(() => "a")).shown()`, `shown((comptime(() => "a")))`],
];

describe("the instance of a call that is written as a method", () => {
  const rows = PICKED.flatMap(([m, c], i) => [
    `export const m${i} = () => ${m};`,
    `export const c${i} = () => ${c};`,
  ]);
  const firstRow = PICKED_HEAD.split("\n").length;
  const { code, located } = transformAll({
    "ops.ts": PICKED_OPS,
    "loose.ts": PICKED_LOOSE,
    "main.ts": PICKED_HEAD + rows.join("\n"),
  });
  const printed = code["main.ts"].split(/^export const (?=[mc]\d+ = )/m);
  const bodyOf = (name: string): string =>
    printed.find((text) => text.startsWith(`${name} = `))!.slice(name.length + 3);
  // TS9009 is said once per type in a file, so only the first of the two has it.
  const saidOf = (row: number): string[] =>
    located["main.ts"]
      .filter((d) => d.line === firstRow + row && !d.message.includes("TS9009"))
      .map((d) => d.message);

  const wrongIn = (row: number): string[] =>
    located["main.ts"]
      .filter((d) => d.line === firstRow + row && d.severity !== "info")
      .map((d) => d.message.match(/TS\d+/)![0]);

  it.each(PICKED.map(([method, call], i) => [method, call, i] as const))("%s", (_m, _c, i) => {
    expect(bodyOf(`m${i}`)).toBe(bodyOf(`c${i}`));
    expect(saidOf(2 * i)).toEqual(saidOf(2 * i + 1));
  });

  it("is the best match, then the nearest, else an error", () => {
    const table = PICKED.map(([method], i) => [
      method,
      wrongIn(2 * i).join() || bodyOf(`m${i}`).replace(/;?\s*$/, ""),
    ]);
    expect(Object.fromEntries(table)).toMatchInlineSnapshot(`
      {
        ""a".same("A")": "TS9054",
        "(() => { const one: null = dog.get(); return one; })()": "() => (() => { const one: null = get(dog, bark); return one; })()",
        "((E: Eq<Set<boolean>> = implicit()) => { void E; return new Set([true]).same(new Set([true])); })()": "() => ((E: Eq<Set<boolean>> = implicit()) => { void E; return same(new Set([true]), new Set([true]), E); })((eqSet_eqBoolean ??= eqSet(eqBoolean)))",
        "((x: null) => x)(dog.get())": "() => ((x: null) => x)(get(dog, bark))",
        "dog.call([])": "() => call(dog, [], bark)",
        "dog.call(null)": "() => call(dog, null, bark)",
        "dog.done((b: null) => {})": "TS9014",
        "dog.get()": "() => get(dog, bark)",
        "dog.getOr()": "() => getOr(dog, bark)",
        "dog.list([])": "() => list(dog, [], bark)",
        "new Set(["a"]).same(new Set(["a"]))": "() => same(new Set(["a"]), new Set(["a"]), (eqSet_eqString ??= eqSet(eqString)))",
        "new Set([1]).same(new Set([1]))": "() => same(new Set([1]), new Set([1]), setOfNumbers)",
        "new Set([new Set([true])]).same(new Set([new Set([true])]))": "() => same(new Set([new Set([true])]), new Set([new Set([true])]), (eqSet_eqSet_eqBoolean ??= eqSet(eqSet(eqBoolean))))",
        "new Set([true]).same(new Set([true]))": "() => same(new Set([true]), new Set([true]), (eqSet_eqBoolean ??= eqSet(eqBoolean)))",
        "new Tag(1).same(new Tag(1))": "TS9009",
      }
    `);
  });

  it.each([
    "(() => { const one: null = dog.get(); return one; })()",
    "((x: null) => x)(dog.get())",
  ])("says its types to TypeScript, which reports %s", (method) => {
    const { code } = transformAll({
      "ops.ts": PICKED_OPS,
      "loose.ts": PICKED_LOOSE,
      "main.ts": `${PICKED_HEAD}export const m = () => ${method};`,
    });
    expect(typecheck(code).filter((e) => e.includes("type 'null'"))).toHaveLength(1);
  });

  // What follows is called on what the method returns, so the walk before the expansion and the
  // `extend` macro have to mean the same instance.
  it.each([
    ["with a tag, the instance's method", "/** @impl */ ", "loud(labelPoint.label(point))"],
    ["without one, the function of that name", "", "pad(label(point))"],
  ])("after `extend()` too: %s", (_, tag, expected) => {
    const [last] = expected.split("(");
    const { code, diagnostics } = transformAll({
      "ops.ts": `/** @typeclass */ export interface Label<A> { label(a: A): string }
export interface Point { x: number }
export const point: Point = { x: 1 };
${tag}export const labelPoint: Label<Point> = { label: (p) => "p" + p.x };
export function label(self: Point): number { return self.x; }
export function pad(self: number): string { return "0" + self; }
export function loud(self: string): string { return self + "?"; }
`,
      "main.ts": `import { extend } from "typesugar";
import { label, labelPoint, loud, pad, point } from "./ops.js";
const above = () => extend(point).label().${last}();
export const r = extend(point).label().${last}();
void [above, label, labelPoint, loud, pad];
`,
    });
    const said = diagnostics["main.ts"].filter((d) => d.startsWith("error"));
    expect(said).toEqual([]);
    expect(code["main.ts"]).toContain(`above = () => ${expected}`);
    expect(code["main.ts"]).toContain(`r = ${expected}`);
    expect(diagnostics["main.ts"].some((d) => d.includes("TS9054"))).toBe(tag === "");
  });
});

describe("= implicit() in a call that is written as a method", () => {
  const asRow = (written: string, name: string) => `export const ${name} = () => ${written};\n`;
  const lineOfRow = HEAD.split("\n").length;
  const main = HEAD + CALLS.map(([m, c], i) => asRow(m, `m${i}`) + asRow(c, `c${i}`)).join("");
  const out = transformAll({ "ops.ts": OPS, "main.ts": main });
  const code = out.code["main.ts"].split(/^export const (?=[mc]\d+ = )/m);
  const printed = (name: string): string =>
    code.find((text) => text.startsWith(`${name} = `))!.slice(name.length + 3);
  const said = (line: number): string[] =>
    out.located["main.ts"].filter((d) => d.line === line).map((d) => d.message);
  const errorsAt = (line: number): string[] =>
    out.located["main.ts"]
      .filter((d) => d.line === line && d.severity === "error")
      .map((d) => d.message);
  const results = run(out.code, "main.ts", { "@typesugar/std": std });
  const resultOf = (name: string): unknown => {
    try {
      return results[name]();
    } catch (error) {
      return String(error);
    }
  };

  it.each(CALLS.map(([method, call], i) => [method, call, i] as const))("%s", (_m, _c, i) => {
    expect(printed(`m${i}`)).toBe(printed(`c${i}`));
    expect(said(lineOfRow + 2 * i)).toEqual(said(lineOfRow + 2 * i + 1));
    expect(resultOf(`m${i}`)).toEqual(resultOf(`c${i}`));
  });

  it("each has an instance, or an error", () => {
    const rows = CALLS.map(([method], i) => ({ method, errors: errorsAt(lineOfRow + 2 * i), i }));
    const wrong = rows.filter(({ errors }) => errors.length > 0);
    expect(wrong.map(({ method, errors }) => [method, errors[0].split(" ")[0]])).toEqual([
      ["p.constant([p, r])", "[TS9001]"],
      ["({ at: 1 }).shown()", "[TS9001]"],
      ["p.same(JSON.parse(''))", "[TS9001]"],
    ]);
    const failing = rows.filter(({ i }) => /Error/.test(String(resultOf(`m${i}`))));
    expect(failing).toEqual(wrong);
    expect(resultOf("m0")).toBe(true);
    expect(resultOf("m1")).toBe(false);
  });

  it("TypeScript's own errors are those of the function call", () => {
    const errors = typecheck(out.code);
    expect(errors).toHaveLength(4);
    expect([errors[0], errors[2]]).toEqual([errors[1], errors[3]]);
  });

  it.each([
    ["p.same(q, undefined)", "same(p, q, undefined)", "`undefined` is passed for `E`"],
    ["p.same(q, maybe)", "same(p, q, maybe)", "What may be `undefined` is passed for `E`"],
  ])("%s says what the function call says, alone in its file", (method, call, message) => {
    const ops = `import { type Eq, implicit } from "typesugar";
export const same = <A,>(self: A, other: A, E: Eq<A> = implicit()): boolean => E.equals(self, other);
`;
    const saidOf = (written: string): string[] => {
      const main = `import type { Eq } from "typesugar";
import { type P, p, q } from "./point.js";
import { same } from "./ops.js";
const maybe = undefined as Eq<P> | undefined;
export const result = ${written};
`;
      return transformAll({ "ops.ts": ops, "point.ts": POINT, "main.ts": main }).diagnostics[
        "main.ts"
      ];
    };
    expect(saidOf(method)).toEqual(saidOf(call));
    expect(saidOf(method).join()).toContain(message);
  });

  it("a method that the import itself has is that, and what the import is there for", () => {
    const main = `import { p, q } from "./point.js";
/** @extension */
import { ops } from "./ops.js";
export const result = [p.eq(q), ops.eq(p, q)];
`;
    const out = transformAll({ "ops.ts": OPS, "point.ts": POINT, "main.ts": main });
    expect(out.diagnostics["main.ts"]).toEqual([]);
    expect(out.code["main.ts"]).toMatch(/\[ops\.eq\(p, q, (\S+)\), ops\.eq\(p, q, \1\)\]/);
  });

  it("nothing else is written another way", () => {
    const files = {
      "ops.ts": OPS,
      "main.ts": `import { same, over, first } from "./ops.js";
declare const any: any;
export const kept = [any.same(1), { same: (n: number) => n }.same(1), [1].first(), (1).over(2)];
`,
    };
    const { code, diagnostics } = transformAll(files);
    expect(diagnostics["main.ts"]).toEqual([]);
    expect(code["main.ts"]).toContain(
      "[any.same(1), { same: (n: number) => n }.same(1), first([1]), over((1), 2)]"
    );
  });
});

const POINT = `import type { Eq, Show } from "typesugar";
/** @derive(Eq, Show) */
export interface P { x: number; name: string }
export const p: P = { x: 1, name: "a" };
export const q: P = { x: 1, name: "a" };
`;
const EQ_P = `/** @impl Eq<P> */
export const eqP: Eq<P> = { equals: (a, b) => a.x === b.x, notEquals: (a, b) => a.x !== b.x };
`;
const IMPORTS = `import { type P, p, q } from "./point.js";
import { kept, same, uniq } from "./ops.js";
/** @extension */ import { ops } from "./ops.js";
`;

/** One line of the output for `main`, without what goes before it. */
function builtLine(main: string): string {
  const out = transformAll({ "ops.ts": OPS, "point.ts": POINT, "main.ts": `${IMPORTS}${main}\n` });
  expect(transformErrors(out)).toEqual({});
  expect(typecheck(out.code)).toEqual([]);
  return out.code["main.ts"].slice(out.code["main.ts"].indexOf("export const result = ") + 22);
}

/** What the calls after a `?.` are of, and those as they come out. */
const CHAIN_VALUES = `interface Holder { b: P; m(n: number): P | undefined; opt?: (n: number) => P }
const box = { b: p, m: () => q } as Holder | undefined;
const far = { near: box } as { near?: Holder } | undefined;
const later = Promise.resolve(q);
`;
const CHAINS: readonly (readonly [chain: string, code: string])[] = [
  ["m?.same(q)", "(m == null ? undefined : same(m, q, P.Eq))"],
  ["box?.b.same(q)", "(box == null ? undefined : same(box.b, q, P.Eq))"],
  ["box?.b.eq(q)", "(box == null ? undefined : ops.eq(box.b, q, P.Eq))"],
  [
    "async () => m?.same(await later)",
    "async () => (m == null ? undefined : same(m, await later, P.Eq))",
  ],
  [
    "async () => box?.b.same(await later)",
    "async () => (box == null ? undefined : same(box.b, await later, P.Eq))",
  ],
  [
    "box?.opt?.(1).same(q)",
    "((_it = box?.opt) == null ? undefined : same(_it.call(box, 1), q, P.Eq))",
  ],
  [
    "box?.m(1)?.kept().same(q)",
    "((_it = box?.m(1)) == null ? undefined : same(kept(_it, P.Show), q, P.Eq))",
  ],
  [
    "box?.b.same(q).toString().length",
    "(box == null ? undefined : same(box.b, q, P.Eq).toString().length)",
  ],
  ["far?.near?.b.same(q)", "((_it = far?.near) == null ? undefined : same(_it.b, q, P.Eq))"],
  [
    "[(far?.near)?.b.same(q), far?.near!.b.same(q)]",
    "[((_it = far?.near) == null ? undefined : same(_it.b, q, P.Eq)), " +
      "(far == null ? undefined : same(far.near!.b, q, P.Eq))]",
  ],
  ["m!.same(q)", "same(m!, q, P.Eq)"],
  ["box?.m(1)!?.same(q)", "((_it = box?.m(1)!) == null ? undefined : same(_it, q, P.Eq))"],
  [`m?.["name"].same("a")`, `(m == null ? undefined : same(m["name"], "a", eqString))`],
  [
    "[m?.kept(), box?.b.kept()]",
    "[(m == null ? undefined : kept(m, P.Show)), (box == null ? undefined : kept(box.b, P.Show))]",
  ],
];

describe("such a call after a ?.", () => {
  it.each(CHAINS)("%s", (call, expected) => {
    const line = builtLine(
      `const m = p as P | undefined;\n${CHAIN_VALUES}export const result = ${call};`
    );
    expect(line.replaceAll(/\b__P_ts0__\b/g, "P").trim()).toBe(`${expected};`);
  });

  it("is only evaluated where the value is there, and once", () => {
    const out = transformAll({
      "ops.ts": OPS,
      "point.ts": POINT,
      "main.ts": `${IMPORTS}
const log: string[] = [];
const find = (name: string): P | undefined => { log.push(name); return name === "a" ? p : undefined; };
const arg = (): P => { log.push("arg"); return q; };
export const result = [find("a")?.same(arg()), find("b")?.same(arg()), find("a")?.kept().same(q), log];
`,
    });
    expect(transformErrors(out)).toEqual({});
    const { result } = run(out.code, "main.ts", { "@typesugar/std": std });
    expect(result).toEqual([true, undefined, true, ["a", "arg", "b", "a"]]);
  });

  it("passes on the instance of the function that it is in", () => {
    const out = transformAll({
      "ops.ts": OPS,
      "point.ts": POINT,
      "main.ts": `import { type Eq, implicit } from "typesugar";
${IMPORTS}
function alike<A>(a: A | undefined, b: { v?: A }, E: Eq<A> = implicit()): unknown {
  return [a?.same(a), [b].map((one) => one.v?.same(a!))];
}
const short = <A,>(a: { v?: { w?: A } } | undefined, b: A, E: Eq<A> = implicit()) => a?.v?.w?.same(b);
export const result = [alike(p, { v: p }), short({ v: { w: p } }, q), short(undefined, q), short({ v: { w: 1 } }, 2)];
`,
    });
    expect(transformErrors(out)).toEqual({});
    expect(typecheck(out.code)).toEqual([]);
    expect(out.code["main.ts"].match(/same\([^()]*, E\)/g)).toHaveLength(3);
    const { result } = run(out.code, "main.ts", { "@typesugar/std": std });
    expect(result).toEqual([[true, [true]], true, undefined, false]);
  });

  it("is copied with the function that it is in", () => {
    const out = transformAll({
      "main.ts": `import { implicit } from "typesugar";
/** @typeclass */
interface Eq<A> { equals(a: A, b: A): boolean }
/** @impl Eq<number> */
const eqNumber: Eq<number> = { equals: (a, b) => a === b };
/** @extension */
function same<A>(self: A, other: A, E: Eq<A> = implicit()): boolean { return E.equals(self, other); }
function pick<A>(a: A, c: { v?: { w: number } }, E: Eq<A>): unknown { return [E.equals(a, a), c.v?.w.same(1)]; }
export const result = [pick("a", { v: { w: 1 } }, { equals: () => false }), pick(1, { v: { w: 2 } }, eqNumber), pick(1, {}, eqNumber)];
`,
    });
    expect(transformErrors(out)).toEqual({});
    expect(typecheck(out.code)).toEqual([]);
    expect(run(out.code, "main.ts").result).toEqual([
      [false, true],
      [true, false],
      [true, undefined],
    ]);
  });

  it("keeps the comments and the lines", () => {
    const line = builtLine(`export const result = [
  p /* one */ . /* two */ same /* three */ ( /* four */ q /* five */ ), // six
  p
    // seven
    .kept()
    .same(
      q
    ),
];`);
    for (const comment of ["one", "two", "three", "five", "six", "seven"]) {
      expect(line).toContain(comment);
    }
    expect(line.replaceAll(/\/\/.*|\/\*.*?\*\/|\s/g, "")).toBe(
      "[same(p,q,__P_ts0__.Eq),same(kept(p,__P_ts0__.Show),q,__P_ts0__.Eq),];"
    );
  });
});

const BAG = `import { type Eq, type Show, implicit } from "typesugar";
/** @opaque readonly A[] */
export interface Bag<A> { has(x: A): boolean; add(x: A): Bag<A>; text(pre?: string): string }
export const bagOf = <A,>(...xs: A[]): Bag<A> => xs as unknown as Bag<A>;
const listOf = <A,>(self: Bag<A>): A[] => self as unknown as A[];
export function has<A>(self: Bag<A>, x: A, E: Eq<A> = implicit()): boolean {
  return listOf(self).some((y) => E.equals(x, y));
}
export function add<A>(self: Bag<A>, x: A): Bag<A> { return bagOf(...listOf(self), x); }
export function text<A>(self: Bag<A>, pre = "<", S: Show<A> = implicit()): string {
  return pre + listOf(self).map((x) => S.show(x)).join();
}
`;
const BAGS = `import type { Eq, Show } from "typesugar";
import { bagOf, type Bag } from "./bag.js";
/** @derive(Eq, Show) */
export interface P { x: number }
const bag = bagOf<P>({ x: 1 });
const none = undefined as Bag<P> | undefined;
const text = (one: Bag<P>) => one.text();
export const result = [bag.has({ x: 1 }), bag.add({ x: 2 }).has({ x: 3 }), text(bag), bag.text("["), none?.has({ x: 1 })];
`;
const BAG_RESULT = [true, false, "<P(x = 1)", "[P(x = 1)", undefined];

describe("= implicit() in a method of an @opaque type", () => {
  it("is the instance that a call of the function gets", () => {
    const out = transformAll({ "bag.ts": BAG, "main.ts": BAGS });
    expect(transformErrors(out)).toEqual({});
    expect(typecheck(out.code)).toEqual([]);
    expect(run(out.code, "main.ts").result).toEqual(BAG_RESULT);
  });
});

describe("the function of an @opaque type's method is imported", () => {
  const JAR = `import { type Eq, implicit } from "typesugar";
/** @opaque readonly A[] */
export interface Jar<A> { has(x: A): string; isNaN(): string }
export const jarOf = <A,>(...xs: A[]): Jar<A> => xs as unknown as Jar<A>;
export function has<A>(self: Jar<A>, x: A, E: Eq<A> = implicit()): string { return "jar " + E.equals(x, x); }
export function isNaN<A>(self: Jar<A>, E: Eq<A> = implicit()): string { return "jar NaN"; }
`;
  const resultOf = (main: string): { result: unknown; code: string } => {
    const out = transformAll({ "bag.ts": BAG, "jar.ts": JAR, "main.ts": main });
    expect(transformErrors(out)).toEqual({});
    expect(typecheck(out.code)).toEqual([]);
    const { result } = run(out.code, "main.ts", { "@typesugar/std": std });
    return { result, code: out.code["main.ts"] };
  };

  it("in time for the first call, as CommonJS runs the imports in order", () => {
    const { result } = resultOf(`import { bagOf } from "./bag.js";
export const result = [bagOf(1).has(1)];
import "./jar.js";
`);
    expect(result).toEqual([true]);
  });

  it("under a name that the file doesn't use for a global", () => {
    const { result } = resultOf(`import { jarOf } from "./jar.js";
export const result = [jarOf(1).isNaN(), isNaN(1), isNaN(JSON.parse("1"))];
`);
    expect(result).toEqual(["jar NaN", false, false]);
  });

  it("before the comment that the first statement's errors are expected by", () => {
    const main = `// @ts-expect-error
/** One. */ const one: string = 1;
export const hasOne = (bag: import("./bag.js").Bag<string>) => bag.has(one);
`;
    expect(errorsIn({ "bag.ts": BAG, "main.ts": main })).toEqual([]);
  });

  it.each([
    `/// <reference lib="dom" />`,
    "/** @jsx h */",
    "/** About this file. */\n// @ts-nocheck",
    "// @ts-check",
  ])("after what is about the file: %s", (about) => {
    const main = `${about}
/** One. */ export const one = "1";
export const hasOne = (bag: import("./bag.js").Bag<string>) => bag.has(one);
`;
    const { rewrites } = writtenProgram({ "bag.ts": BAG, "main.ts": main });
    const { source } = rewrites.get(path.join(ROOT, "main.ts"))!;
    const start = `${about}\nimport { has } from "./bag";\n/** One. */`;
    expect(source.slice(0, start.length)).toBe(start);
  });

  it("under names of their own, for two types with a method of one name", () => {
    const { result } = resultOf(`import { bagOf } from "./bag.js";
import { jarOf } from "./jar.js";
const has = "own", __has_ts0__ = "taken";
export const result = [bagOf(1).has(1), jarOf(1).has(1), bagOf(1).has(2), has, __has_ts0__];
`);
    expect(result).toEqual([true, "jar true", false, "own", "taken"]);
  });

  it("not again, where the file has it", () => {
    const { result, code } = resultOf(`import { bagOf, has } from "./bag.js";
export const result = [bagOf(1).has(1), has(bagOf(1), 2)];
`);
    expect(result).toEqual([true, false]);
    expect(code.match(/\bhas\b.* from/g)).toHaveLength(1);
  });

  it("after an import with no semicolon", () => {
    const main = `import { bagOf } from "./bag.js" // a bag
export const result = bagOf(1).has(1)
`;
    expect(resultOf(main).result).toBe(true);
    const { rewrites } = writtenProgram({ "bag.ts": BAG, "main.ts": main });
    const { source } = rewrites.get(path.join(ROOT, "main.ts"))!;
    expect(source.split("\n")[0]).toBe(
      `import { bagOf } from "./bag.js"; import { has } from "./bag.js"; // a bag`
    );
  });

  it("in a file with no imports, before the first statement's tags", () => {
    const { result, code } = resultOf(`"use client";
/** @extension */
function twice(self: number): number { return 2 * self; }
export const has2 = (bag: import("./bag.js").Bag<number>) => bag.has((1).twice());
export const result = has2([2] as never);
`);
    expect(result).toBe(true);
    expect(code.trimStart()).toMatch(/^"use client";/);
  });
});

/** Each as a method and as the call of the function, in a file of its own. */
const NARROWED: Record<string, readonly [method: string, call: string]> = {
  "a type guard": [
    "if (pet.isCat()) return pet.same(cat); else return pet.same(dog);",
    "if (isCat(pet)) return same(pet, cat); else return same(pet, dog);",
  ],
  "a type guard in a variable": [
    "const is = pet.isCat(); return is && pet.same(cat);",
    "const is = isCat(pet); return is && same(pet, cat);",
  ],
  "an assertion": [
    "pet.mustBeCat(); return pet.same(cat);",
    "mustBeCat(pet); return same(pet, cat);",
  ],
  "a call that never returns": [
    `if (pet.kind === "dog") pet.fail(); return pet.same(cat);`,
    `if (pet.kind === "dog") fail(pet); return same(pet, cat);`,
  ],
  "one that is only there for the narrower type": [
    "return pet.isCat() && pet.purr();",
    "return isCat(pet) && purr(pet);",
  ],
  "another function for each type": [
    "return pet.isCat() ? pet.say() : pet.say();",
    "return isCat(pet) ? cats.say(pet) : dogs.say(pet);",
  ],
  "the file's own function for one type, in place of an import for both": [
    "return pet.isCat() ? pet.named() : pet.named();",
    "return isCat(pet) ? own.named(pet) : pets.named(pet);",
  ],
  "a type guard to any": [
    "return pet.isAny() ? pet.same(cat) : 0;",
    "return isAny(pet) ? same(pet, cat) : 0;",
  ],
  "a chain that is only there for the narrower type after it": [
    "const one = pet as Cat | undefined; return one?.kept().kept().kept().kept().same(cat) ? one.lives : 0;",
    "const one = pet as Cat | undefined; return (one && same(kept(kept(kept(kept(one)))), cat)) ? one.lives : 0;",
  ],
  "a type guard in another file": [
    "return pet.picked().same(cat);",
    "return same(picked(pet), cat);",
  ],
  "a call on what isn't there by the types": [
    "if (pet.isCat() || pet.isDog()) return 0; return pet.odd();",
    "if (isCat(pet) || isDog(pet)) return 0; return odd(pet);",
  ],
  "a method of its own": [
    "if (pet.isTom()) return pet.purr();",
    "if (isTom(pet)) return pet.purr();",
  ],
  "an assignment": [
    `let one = pet; if (one.kind === "cat") { one = one.toDog(); return one.same(dog); }`,
    `let one = pet; if (one.kind === "cat") { one = toDog(one); return same(one, dog); }`,
  ],
  "a variable that has its type from the call": [
    "let one; one = cat; while (one.lives < 11) one = one.older(); return one.same(cat);",
    "let one; one = cat; while (one.lives < 11) one = older(one); return same(one, cat);",
  ],
  "a value of a plain extension": [
    "const one: Cat | Dog = cat.itself(); return one.same(cat) + pet.itself().parts()[0].same(cat);",
    "const one: Cat | Dog = itself(cat); return same(one, cat) + same(parts(itself(pet))[0], cat);",
  ],
  "an assignment, and one that is only there for the narrower type": [
    `let one = pet; if (one.kind === "dog") { one = one.toCat(); return one.purr(); }`,
    `let one = pet; if (one.kind === "dog") { one = toCat(one); return purr(one); }`,
  ],
};

describe("a call whose value has a narrower type once others are written", () => {
  const PETS = `import { type Eq, implicit } from "typesugar";
export type Cat = { kind: "cat"; lives: number };
export type Dog = { kind: "dog"; age: number };
export interface Tom { kind: "cat"; lives: number; purr(): string }
const eqAs = <A,>(name: string): Eq<A> =>
  ({ equals: () => name, notEquals: () => name }) as unknown as Eq<A>;
/** @impl Eq<Cat> */
export const eqCat: Eq<Cat> = eqAs("cats");
/** @impl Eq<Dog> */
export const eqDog: Eq<Dog> = eqAs("dogs");
/** @impl Eq<Cat | Dog> */
export const eqPet: Eq<Cat | Dog> = eqAs("pets");
export const cat: Cat = { kind: "cat", lives: 9 };
export const dog: Dog = { kind: "dog", age: 3 };
export const tom: Tom = { kind: "cat", lives: 9, purr: () => "Tom" };
export function same<A>(self: A, other: A, E: Eq<A> = implicit()): boolean { return E.equals(self, other); }
export function purr(self: Cat, E: Eq<Cat> = implicit()): string { return "purr " + E.equals(self, self); }
export function isCat(self: Cat | Dog): self is Cat { return self.kind === "cat"; }
export function isDog(self: Cat | Dog): self is Dog { return self.kind === "dog"; }
export function isAny(self: Cat | Dog): self is any { return true; }
export function kept<A>(self: A, E: Eq<A> = implicit()): A { return self; }
export function isTom(self: Cat | Dog): self is Tom { return "purr" in self; }
export function mustBeCat(self: Cat | Dog): asserts self is Cat {
  if (self.kind !== "cat") throw new Error("no cat");
}
export function fail(self: Cat | Dog): never { throw new Error("no " + self.kind); }
export function odd(self: never): string { return "odd " + (self as Cat).kind; }
export function older(self: Cat): Cat { return { ...self, lives: self.lives + 1 }; }
export function itself<A>(self: A): A { return self; }
export function parts<A>(self: A): A[] { return [self]; }
export function toCat(self: Dog): Cat { return { kind: "cat", lives: self.age }; }
export function toDog(self: Cat): Dog { return { kind: "dog", age: self.lives }; }
/** @extension */
export const cats = { say(self: Cat, E: Eq<Cat> = implicit()): string { return "miaow " + E.equals(self, self); } };
/** @extension */
export const dogs = { say(self: Dog): string { return "woof"; } };
/** @extension */
export const pets = { named(self: Cat | Dog, E: Eq<Cat | Dog> = implicit()): string { return "a " + self.kind; } };
`;
  const HEAD = `import {
  type Cat, type Dog, cat, dog, tom, same, purr, isCat, isDog, isTom, isAny, mustBeCat, fail, kept, odd, toCat, toDog,
  older, itself, parts,
} from "./pets.js";
import { picked } from "./picked.js";
/** @extension */
import { cats, dogs, pets } from "./pets.js";
/** @extension */
const own = { named(self: Cat): string { return "Tom"; } };
`;
  // It has no call that an instance goes to.
  const PICKED = `import { type Cat, type Dog, cat, isCat } from "./pets.js";
export const picked = (pet: Cat | Dog) => (pet.isCat() ? pet : cat);
`;
  const files: Record<string, string> = { "pets.ts": PETS, "picked.ts": PICKED };
  Object.values(NARROWED).forEach((written, i) => {
    written.forEach((body, isCall) => {
      files[`${isCall ? "call" : "method"}${i}.ts`] =
        `${HEAD}const f = (pet: Cat | Dog) => { ${body} };
export const result = [cat, dog, tom, { kind: "fish" } as never].map((pet) => {
` +
        `  try { return f(pet); } catch (error) { return String(error); }
});
`;
    });
  });
  const out = transformAll(files);

  it.each(Object.keys(NARROWED).map((name, i) => [name, i] as const))("%s", (_name, i) => {
    const [method, call] = [`method${i}.ts`, `call${i}.ts`];
    expect(out.diagnostics[method].filter((d) => d.startsWith("error"))).toEqual([]);
    if (!NARROWED[_name][0].includes("?.")) expect(out.code[method]).toBe(out.code[call]);
    expect(run(out.code, method).result).toEqual(run(out.code, call).result);
  });

  it("is of a chain that can't be cut short any more", () => {
    const main = `import { type Cat, cat, same } from "./pets.js";
interface Home { cat?: Cat }
/** @extension */
function hasCat(self: Home): self is { cat: Cat } { return self.cat !== undefined; }
declare const home: Home;
export const found: boolean = home.hasCat() && home.cat?.same(cat);
export const maybe: boolean = home.cat?.same(cat);
`;
    expect(errorsIn({ "pets.ts": PETS, "main.ts": main })).toEqual(["2322 maybe"]);
  });

  it("is given up where it goes on changing, with an error", () => {
    const main = `import { type Eq, implicit } from "typesugar";
interface A { a: 1 }
interface B { b: 1 }
/** @extension */
const ofA = { flip(self: A, E: Eq<A> = implicit()): B { return { b: 1 }; } };
/** @extension */
const ofBoth = { flip(self: A | B, E: Eq<A | B> = implicit()): A { return { a: 1 }; } };
let one: A | B = { a: 1 };
for (let i = 0; i < 2; i++) one = one.flip();
`;
    const { diagnostics } = transformAll({ "main.ts": main });
    expect(diagnostics["main.ts"]).toEqual([
      expect.stringMatching(
        /^error: '\.flip\(\)' leaves 'E: Eq<A \| B> = implicit\(\)' of 'ofBoth\.flip'/
      ),
    ]);
  });
});

/** Calls of extensions that nothing is filled in for, on what others return: as methods, and as functions. */
const PLAIN: Record<string, readonly [method: string, call: string]> = {
  "a loop variable": [
    `let all = ""; for (const u of users.sortBy((u) => u.id)) all += u.name.shout(); return all;`,
    `let all = ""; for (const u of sortBy(users, (u) => u.id)) all += shout(u.name); return all;`,
  ],
  "a destructured one": [
    "const [s] = users.mapAll((u) => u.name); return s.shout();",
    "const [s] = mapAll(users, (u) => u.name); return shout(s);",
  ],
  "a callback's parameter": [
    "return users.mapAll((u) => u.name.shout());",
    "return mapAll(users, (u) => shout(u.name));",
  ],
  "a value after a `!`": [
    `return users.first()!.pick(["id"]);`,
    `return pick(first(users)!, ["id"]);`,
  ],
  "one element": [
    "return users.mapAll((u) => u.name)[0].shout();",
    "return shout(mapAll(users, (u) => u.name)[0]);",
  ],
  "a result by its whole type": [
    "return [3, 1, 2].sortBy((n) => n).sum();",
    "return sum(sortBy([3, 1, 2], (n) => n));",
  ],
  "a variable that is set again": [
    `let name = "a".toTeam().name; name = name + "b"; return name.shout();`,
    `let name = toTeam("a").name; name = name + "b"; return shout(name);`,
  ],
  "a value that another file exports": ["return team.name.shout();", "return shout(team.name);"],
  "a method of its own, by the type": [
    `return money.pick(["amount", "clone"]).clone().amount;`,
    `return pick(money, ["amount", "clone"]).clone().amount;`,
  ],
  "a method that the type doesn't show": [
    `return "a".toTeam().owner.label();`,
    `return label(toTeam("a").owner);`,
  ],
};

describe("a plain extension, on what another one returns", () => {
  const VALUES = `export function mapAll<A, B>(self: readonly A[], f: (a: A) => B): B[] { return self.map(f); }
export function sortBy<T extends readonly unknown[]>(self: T, by: (x: T[number]) => number): { -readonly [K in keyof T]: T[number] } {
  return [...self].sort((a, b) => by(a) - by(b)) as never;
}
export function first<T extends readonly unknown[]>(self: T): T extends readonly [infer F, ...unknown[]] ? F : T[number] | undefined {
  return self[0] as never;
}
export function pick<T extends object, K extends keyof T>(self: T, keys: readonly K[]): Pick<T, K> {
  return Object.fromEntries(keys.map((k) => [k, self[k]])) as Pick<T, K>;
}
export function sum(self: number[]): number { return self.reduce((a, b) => a + b, 0); }
export function shout(self: string): string { return self.toUpperCase() + "!"; }
export function clone(self: object): { amount: string } { return { amount: "the extension's" }; }
interface Owner { id: number }
export function label(self: Owner): string { return "owner " + self.id; }
export function toTeam(self: string): { name: string; owner: Owner } {
  return { name: self, owner: { id: self.length, label: () => "its own" } as Owner };
}
`;
  const VALUES_USED = `import { toTeam } from "./values.js";
export const users = [{ id: 2, name: "bo" }, { id: 1, name: "ann" }];
export class Money { constructor(readonly amount: number) {} clone(): Money { return new Money(this.amount + 1); } }
export const money = new Money(5);
export const team = "remote".toTeam();
`;
  const names = "mapAll, sortBy, first, pick, sum, shout, clone, label, toTeam";
  const files: Record<string, string> = { "values.ts": VALUES, "used.ts": VALUES_USED };
  Object.values(PLAIN).forEach((written, i) => {
    written.forEach((body, isCall) => {
      files[`${isCall ? "call" : "method"}${i}.ts`] = `import { ${names} } from "./values.js";
import { users, money, team } from "./used.js";
export const result = (() => { ${body} })();
`;
    });
  });
  const out = transformAll(files);

  it.each(Object.keys(PLAIN).map((name, i) => [name, i] as const))("%s", (_name, i) => {
    const [method, call] = [`method${i}.ts`, `call${i}.ts`];
    expect(out.diagnostics[method]).toEqual([]);
    expect(out.code[method]).toBe(out.code[call]);
    expect(run(out.code, method).result).toEqual(run(out.code, call).result);
  });

  it("decides the instance of a call in another file", () => {
    const { code } = transformAll({
      "ops.ts": `${OPS}export function itself<A>(self: A): A { return self; }\n`,
      "point.ts": POINT,
      "z.ts": `import { itself } from "./ops.js";
import { type P, p } from "./point.js";
const y: P | string = p.itself();
export const z = y;
`,
      "main.ts": `import { same } from "./ops.js";
import { p } from "./point.js";
import { z } from "./z.js";
export const result = z.same(p);
`,
    });
    expect(code["main.ts"]).toMatch(/same\(z, p, \w+\.Eq\)/);
    expect(run(code, "main.ts").result).toBe(true);
  });

  it("is the same one with a file in the program that nobody imports", () => {
    const user = {
      "lib.ts": `export class E { readonly tag = "e"; desc(): string { return "its own"; } }
export class C { readonly tag = "c"; }
export function toE(self: E | C): E { return new E(); }
export function desc(self: E | C): string { return "the extension's"; }
`,
      "main.ts": `import { E, C, toE, desc } from "./lib.js";
let u: E | C = [new C(), new E()][0];
u = u.toE();
export const result = [new Set([1]).has(1), u.desc()];
`,
    };
    const other = `import { type Eq, implicit } from "typesugar";
/** @opaque T[] */
export interface Bag<T> { has(x: T, E?: Eq<T>): boolean }
export function has<T>(self: Bag<T>, x: T, E: Eq<T> = implicit()): boolean { return E.equals(x, x); }
`;
    for (const texts of [user, { ...user, "other.ts": other }]) {
      expect(run(transformAll(texts).code, "main.ts").result).toEqual([true, "its own"]);
    }
  });
});

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "__virtual_method_calls__");
const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  skipLibCheck: true,
  types: [],
};

/** The files of a pipeline or an editor, by name, to be edited. */
function onDisk(texts: Record<string, string>) {
  const files = new Map(Object.entries(texts).map(([name, text]) => [path.join(ROOT, name), text]));
  return {
    names: [...files.keys()],
    write: (name: string, text: string) => void files.set(path.join(ROOT, name), text),
    readFile: (name: string) => files.get(name) ?? ts.sys.readFile(name),
    fileExists: (name: string) => files.has(name) || ts.sys.fileExists(name),
  };
}

/** The program that TypeScript has in the end for the files of `texts`. */
function writtenProgram(texts: Record<string, string>) {
  const disk = onDisk(texts);
  const host: ts.CompilerHost = { ...ts.createCompilerHost(OPTIONS), directoryExists: undefined };
  const written = new Map<string, string>();
  host.fileExists = disk.fileExists;
  host.getSourceFile = (name, options) =>
    ts.createSourceFile(name, written.get(name) ?? disk.readFile(name) ?? "", options, true);
  const make = () => ts.createProgram(disk.names, OPTIONS, host);
  return rewriteProgramTexts(
    make(),
    (name) => name,
    (found) => {
      for (const [name, { source }] of found) written.set(name, source);
      return make();
    }
  );
}

/** TypeScript's errors in `main.ts` of that program: the code, and the word that each is at. */
function errorsIn(texts: Record<string, string>): string[] {
  const { program } = writtenProgram(texts);
  const main = program.getSourceFile(path.join(ROOT, "main.ts"))!;
  return [...program.getSyntacticDiagnostics(main), ...program.getSemanticDiagnostics(main)].map(
    ({ code, start }) => `${code} ${/^\w*/.exec(main.text.slice(start))![0]}`
  );
}

describe("the files with such calls", () => {
  const FILES = { "ops.ts": OPS, "point.ts": POINT };
  const written = (main: string): boolean =>
    writtenProgram({ ...FILES, "main.ts": main }).rewrites.has(path.join(ROOT, "main.ts"));

  it("are those that call an extension as a method", () => {
    const of = (name: string, call: string) =>
      written(`import { ${name} } from "./ops.js";
import { p, q } from "./point.js";
export const result = ${call};
`);
    expect(of("same", "p.same(q)")).toBe(true);
    expect(of("first", "[p, q].first()")).toBe(true);
    expect(of("first", "first([p, q])")).toBe(false);
    expect(of("first", "[p, q].map(first)")).toBe(false);
  });

  it("are the project's", () => {
    const { program } = writtenProgram({ ...FILES, "main.ts": `${IMPORTS}p.same(q);\n` });
    expect(
      new FunctionCalls(
        () => false,
        () => {}
      ).next(program).size
    ).toBe(0);
  });

  it("are to have the text that was written for them", () => {
    const disk = onDisk({ ...FILES, "main.ts": `${IMPORTS}p.same(q);\n` });
    const host = { ...ts.createCompilerHost(OPTIONS), directoryExists: undefined, ...disk };
    host.getSourceFile = (name, target) =>
      ts.createSourceFile(name, disk.readFile(name) ?? "", target, true);
    const calls = new FunctionCalls(
      (file) => !file.isDeclarationFile,
      () => {}
    );
    const make = () => ts.createProgram(disk.names, OPTIONS, host);
    expect(calls.next(make()).size).toBeGreaterThan(0);
    expect(() => calls.next(make())).toThrow(/can't give TypeScript the text that it wrote for/);
  });
});

describe("where the function call can't be written, an error says to write it", () => {
  const FILES = { "ops.ts": OPS, "point.ts": POINT };
  const errorOf = (main: string, name = "main.ts"): string => {
    const { located } = transformAll({ ...FILES, [name]: main }, undefined, { allowJs: true });
    const errors = located[name].filter((d) => d.severity === "error");
    expect(errors).toHaveLength(1);
    return `[${errors[0].text.trim()}] ${errors[0].message}`;
  };

  it("for a program that is made without it, as ts-patch's tsc does", () => {
    const { readFile, fileExists, names } = onDisk({
      ...FILES,
      "main.ts": `${IMPORTS}export const result = p.same(q);\n`,
    });
    const host = ts.createCompilerHost(OPTIONS);
    host.getSourceFile = (name, target) => {
      const text = readFile(name);
      return text === undefined ? undefined : ts.createSourceFile(name, text, target, true);
    };
    Object.assign(host, { readFile, fileExists, directoryExists: undefined });
    const program = ts.createProgram(names, OPTIONS, host);
    const main = names.at(-1)!;
    const { diagnostics } = transformCode(readFile(main)!, { fileName: main, program });
    const errors = diagnostics.filter((d) => d.severity === "error").map((d) => d.message);
    expect(errors).toEqual([
      "'.same()' leaves 'E: Eq<A> = implicit()' of 'same' to be filled, and for a call " +
        "written as a method it isn't known here with what. Write 'same(p, q)'.",
    ]);
  });

  it("for a value that TypeScript has no type of, as typesugar makes it", () => {
    const main = `import type { Clone } from "typesugar";
import "@typesugar/std/syntax/clone";
import { same } from "./ops.js";
/** @derive(Clone, Eq) */
export interface Q { x: number }
const one: Q = { x: 1 };
export const result = one.clone().same(one);
`;
    const said = errorOf(main);
    expect(said).toContain("[one.clone().same(one)]");
    expect(said).toMatch(
      / Give the value before the '\.' a variable of its own, with a type annotation\.$/
    );
  });

  it("for extend() with undefined for the instance", () => {
    const main = `import { extend } from "typesugar";
${IMPORTS}export const result = extend(p).same(q, undefined);
`;
    expect(errorOf(main)).toMatch(
      /^\[extend\(p\)\.same\(q, undefined\)\].*`undefined` is passed for `E`/
    );
  });

  it("for extend()", () => {
    const main = `import { extend } from "typesugar";
${IMPORTS}export const result = extend(p).same(q);
`;
    expect(errorOf(main)).toMatch(/^\[extend\(p\)\.same\(q\)\].* Write 'same\(p, q\)'\.$/);
  });

  it("for extend() of a namespace", () => {
    const main = `import * as typesugar from "typesugar";
${IMPORTS}export const result = typesugar.extend(p).same(q);
`;
    expect(errorOf(main)).toMatch(
      /^\[typesugar\.extend\(p\)\.same\(q\)\].* Write 'same\(p, q\)'\.$/
    );
  });

  // Written as a call of the first, there would be no error.
  it.each([
    ["own", (name: string) => `const ${name} = { same: ops.${name} };`],
    ["imported", (name: string) => `import { ${name} } from "./more.js";`],
  ])("for a method that two %s objects have, which says so", (_whose, declared) => {
    const same = "(self: P, other: P, E: Eq<P> = implicit()) => E.equals(self, other)";
    const more = `import { type Eq, implicit } from "typesugar";
import type { P } from "./point.js";
export const one = { same: ${same} }, two = { same: ${same} };
export const ops = { one: ${same}, two: ${same} };
`;
    const main = `import { p, q } from "./point.js";
import { ops } from "./more.js";
/** @extension */ ${declared("one")}
/** @extension */ ${declared("two")}
export const result = p.same(q);
`;
    const { diagnostics } = transformAll({ ...FILES, "more.ts": more, "main.ts": main });
    expect(diagnostics["main.ts"].join()).toContain(
      "Ambiguous extension method 'same' for type 'P'"
    );
  });

  it("in JavaScript, after a ?.", () => {
    const main = `import { p, q } from "./point.js";
import { same } from "./ops.js";
export const result = p?.same(q);
export const fine = p.same(q);
`;
    expect(errorOf(main, "main.js")).toMatch(/^\[p\?\.same\(q\)\].* Write 'same\(p, q\)'\.$/);
  });
});

it("an error of comptime shows the source", () => {
  const main = `import { comptime } from "typesugar";
${IMPORTS}export const result = comptime(() => p.same(q));
`;
  const { located } = transformAll({ "ops.ts": OPS, "point.ts": POINT, "main.ts": main });
  expect(located["main.ts"][0].message).toContain("Source: comptime(() => p.same(q))");
});

const pipelineOf = (disk: ReturnType<typeof onDisk>, options: object = {}) =>
  new TransformationPipeline(OPTIONS, disk.names, {
    readFile: disk.readFile,
    fileExists: disk.fileExists,
    ...options,
  });
const main = path.join(ROOT, "main.ts");

/** What tsserver has with the plugin for the files of `disk`. */
function editorOf(disk: ReturnType<typeof onDisk>) {
  const versions = new Map<string, number>();
  const host: ts.LanguageServiceHost = {
    getCompilationSettings: () => OPTIONS,
    getScriptFileNames: () => disk.names,
    getScriptVersion: (name) => String(versions.get(name) ?? 1),
    getScriptSnapshot: (name) => {
      const text = disk.readFile(name);
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => ROOT,
    getDefaultLibFileName: ts.getDefaultLibFilePath,
    fileExists: disk.fileExists,
    readFile: disk.readFile,
  };
  const service = init({ typescript: ts }).create({
    languageService: ts.createLanguageService(host),
    languageServiceHost: host,
    project: {
      getProjectName: () => "/method-calls/tsconfig.json",
      getCompilerOptions: () => OPTIONS,
      getFileNames: () => disk.names,
      getCurrentDirectory: () => ROOT,
      projectService: { logger: { info() {}, msg() {} } },
      markAsDirty() {},
    },
    serverHost: {},
    config: {},
  } as unknown as ts.server.PluginCreateInfo);
  const edit = (name: string, text: string): void => {
    const at = path.join(ROOT, name);
    disk.write(name, text);
    versions.set(at, (versions.get(at) ?? 1) + 1);
  };
  return { service, edit };
}

describe("the pipeline", () => {
  const MAIN = `import { p, q } from "./point.js";
import { ops } from "./ops.js";
import { same } from "./ops.js";
export const result = p.same(q);
`;
  it("says where things are in the source", () => {
    const text = `${MAIN}export const wrong = p.same("no"), other = [p].map((one) => one.same(q));\n`;
    const disk = onDisk({ "ops.ts": OPS, "point.ts": POINT, "main.ts": text });
    const pipeline = pipelineOf(disk, { strict: true });
    const { code, mapper, original, diagnostics } = pipeline.transform(main);
    expect(original).toBe(text);
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    for (const at of [`"no"`, "one) =>", "other =", "result"]) {
      const to = mapper.toTransformed(text.indexOf(at))!;
      expect(code.slice(to, to + at.length)).toBe(at);
      expect(mapper.toOriginal(to)).toBe(text.indexOf(at));
    }
    const errors = pipeline.strictTypecheck();
    expect(errors.map((d) => [text.slice(d.start, d.start + d.length), d.code])).toEqual([
      [`"no"`, 2345],
    ]);
  });

  it("has each word of what it writes at its place, in a file with labels too", () => {
    const calls = CALLS.map(([method]) => `  () => ${method},\n`).join("");
    const chains = CHAINS.map(([chain]) => `  ${chain},\n`).join("");
    const text = `import "typesugar/required";
import { seq } from "@typesugar/std/syntax/do";
${HEAD}
import { plus } from "./ops.js";
const m = p as P | undefined;
${CHAIN_VALUES}
export const block = seq: { a << [p, q].uniq() } yield: { a.name };
export const all = [
${calls}${chains}];
`;
    const { rewrites } = writtenProgram({ "ops.ts": OPS, "main.ts": text });
    const { source, mapper } = rewrites.get(main)!;
    const wordsOf = (code: string) => {
      const start = code.indexOf("export const all");
      const found = [...code.slice(start).matchAll(/"\w*"|[\w$]+/g)];
      return found.map(({ 0: word, index }) => ({ word, at: start + index }));
    };
    const placed = wordsOf(source).map(({ word, at }) => `${word} ${mapper.toOriginal(at)}`);
    const lost = wordsOf(text).filter(({ word, at }) => !placed.includes(`${word} ${at}`));
    expect(lost).toEqual([]);
  });

  it("finds the calls anew when another file changes", () => {
    const disk = onDisk({ "ops.ts": OPS, "point.ts": POINT, "main.ts": MAIN });
    const pipeline = pipelineOf(disk);
    const edit = (name: string, text: string): void => {
      disk.write(name, text);
      pipeline.invalidate(path.join(ROOT, name));
    };
    const line = (): string =>
      pipeline
        .transform(main)
        .code.split("\n")
        .find((l) => l.includes("result ="))!;
    expect(line()).toBe("export const result = same(p, q, P.Eq);");
    // The value has the method itself.
    edit("point.ts", POINT.replace("name: string }", "name: string; same(o: P): 1 }"));
    expect(line()).toBe("export const result = p.same(q);");
    edit("point.ts", POINT.replace("Eq, Show)", "Show)") + EQ_P);
    expect(line()).toBe("export const result = same(p, q, eqP);");
    edit("point.ts", POINT);
    expect(line()).toBe("export const result = same(p, q, P.Eq);");
    // The function has no such parameter any more.
    edit(
      "ops.ts",
      OPS.replace(", E: Eq<A> = implicit()): boolean => E.eq", "): boolean => ops.eq")
    );
    expect(line()).toBe("export const result = same(p, q);");
  });

  it("with the other rewrites of the text", () => {
    const text = `import { seq as each } from "@typesugar/std/syntax/do";
import { p, q } from "./point.js";
import { same, uniq } from "./ops.js";
export interface Box<F> { map<A, B>(fa: F<A>, f: (a: A) => B): F<B> }
export const all = each: { a << [p, q].uniq() } yield: { a.name };
export const wrong: string = p.same(q);
`;
    const disk = onDisk({ "ops.ts": OPS, "point.ts": POINT, "main.ts": text });
    const pipeline = pipelineOf(disk, { strict: true });
    const { code, diagnostics } = pipeline.transform(main);
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(code).toMatch(/uniq\(\[p, q\], \w+\.Eq\)/);
    const errors = pipeline.strictTypecheck();
    expect(errors.map((d) => text.slice(d.start, d.start + d.length))).toEqual(["wrong"]);
  });
});

describe("the editor", () => {
  it("has the call's type, its errors and its places", () => {
    const text = `${IMPORTS}const m = p as P | undefined;
export const result = p.same(q);
export const maybe = m?.kept().same(q);
export const wrong = [p].uniq().map((one) => one.same("no"));
`;
    const disk = onDisk({ "ops.ts": OPS, "point.ts": POINT, "main.ts": text });
    const { service, edit } = editorOf(disk);
    const main = path.join(ROOT, "main.ts");
    const errors = (): string[] =>
      [...service.getSyntacticDiagnostics(main), ...service.getSemanticDiagnostics(main)]
        .filter((d) => d.category === ts.DiagnosticCategory.Error)
        .map((d) => `${d.code} ${text.slice(d.start!, d.start! + d.length!)}`);
    const hover = (at: string): string =>
      ts.displayPartsToString(service.getQuickInfoAtPosition(main, text.indexOf(at))?.displayParts);
    expect(errors()).toEqual([`2345 "no"`]);
    expect(hover("result =")).toBe("const result: boolean");
    expect(hover("maybe =")).toBe("const maybe: boolean | undefined");
    expect(hover("one)")).toContain("one: P");
    expect(hover("same(q);\nexport const maybe")).toContain("same<P>(self: P, other: P");
    const [definition] = service.getDefinitionAtPosition(main, text.indexOf("same(q)")) ?? [];
    expect(path.basename(definition.fileName)).toBe("ops.ts");
    // Another file decides.
    edit("point.ts", POINT.replace("name: string }", "name: string; same(o: P): 1 }"));
    expect(errors()).toContain(`2345 "no"`);
    expect(hover("result =")).toBe("const result: 1");
  });
});

const project = cliProjects();

describe("an instance that decides what a call gives, while its file is edited", () => {
  const GRAPH = `import "typesugar/required";
import { implicit } from "typesugar";
/** @typeclass */ export interface GraphLike<G, N> { nodes(g: G): readonly N[] }
export class Links { constructor(readonly to: readonly number[]) {} }
/** @impl */ export const linksGraph: GraphLike<Links, number> = { nodes: (g) => g.to };
export function nodeList<G, N>(g: G, GL: GraphLike<G, N> = implicit()): readonly N[] { return GL.nodes(g); }
`;
  const NAMED = GRAPH.replace("GraphLike<Links, number>", "GraphLike<Links, string>").replace(
    "=> g.to",
    "=> g.to.map(String)"
  );
  const USE = `import { Links, nodeList } from "./graph.js";
export const all = nodeList(new Links([1, 2]));
export const next: number = all[0];
`;
  const TEXTS = { "graph.ts": GRAPH, "main.ts": USE };

  it("in the pipeline that the bundler plugins use", () => {
    const disk = onDisk(TEXTS);
    const pipeline = pipelineOf(disk, { strict: true });
    const wrong = () =>
      pipeline.strictTypecheck().map((d) => USE.slice(d.start, d.start + d.length));
    expect(pipeline.transform(main).code).toContain("nodeList(new Links([1, 2]), linksGraph)");
    expect(wrong()).toEqual([]);
    disk.write("graph.ts", NAMED);
    pipeline.invalidate(path.join(ROOT, "graph.ts"));
    expect(pipeline.transform(main).code).toContain("nodeList(new Links([1, 2]), linksGraph)");
    expect(wrong()).toEqual(["next"]);
  });

  it("but not in a file that opted out", () => {
    const text = `"use no typesugar";\n${USE}`;
    const pipeline = pipelineOf(onDisk({ ...TEXTS, "main.ts": text }));
    expect(pipeline.transform(main).code).toBe(text);
  });

  it("in the editor", () => {
    const { service, edit } = editorOf(onDisk(TEXTS));
    const hover = () =>
      ts.displayPartsToString(
        service.getQuickInfoAtPosition(main, USE.indexOf("all"))?.displayParts
      );
    const wrong = () =>
      service.getSemanticDiagnostics(main).map((d) => USE.slice(d.start!, d.start! + d.length!));
    expect([hover(), wrong()]).toEqual(["const all: readonly number[]", []]);
    edit("graph.ts", NAMED);
    expect([hover(), wrong()]).toEqual(["const all: readonly string[]", ["next"]]);
  });

  it.runIf(hasBuild)(
    "under watch",
    async () => {
      const { watch, write } = project("deciding", TEXTS);
      const { finds, stop } = watch();
      try {
        await finds([]);
        write("graph.ts", NAMED);
        await finds(["main.ts(3,14) TS2322"]);
        write("graph.ts", GRAPH);
        await finds([]);
      } finally {
        stop();
      }
    },
    CLI_TIMEOUT
  );
});

describe.runIf(hasBuild).concurrent("a project with such calls", { timeout: CLI_TIMEOUT }, () => {
  const PLACE = `import "typesugar/required";
import type { Eq } from "typesugar";
export class Place { constructor(readonly x: number) {} }
/** @impl Eq<Place> */
export const eqPlace: Eq<Place> = { equals: (a, b) => a.x === b.x, notEquals: (a, b) => a.x !== b.x };
`;
  // `eqPlace` is only used by the calls that are written as methods.
  const MAIN = `import "typesugar/required";
import { same } from "./ops.js";
import { Place, eqPlace } from "./place.js";
import { result } from "./bags.js";
const none = undefined as Place | undefined;
const all: readonly boolean[] = [new Place(1).same(new Place(1)), new Place(1).same(new Place(2))];
console.log(JSON.stringify([...all, none?.same(new Place(1)), ...result]));
`;
  const required = `import "typesugar/required";\n`;
  const FILES = {
    "ops.ts": OPS,
    "bag.ts": required + BAG,
    "bags.ts": required + BAGS,
    "place.ts": PLACE,
    "main.ts": MAIN,
  };
  const OUTPUT = JSON.stringify([true, false, undefined, ...BAG_RESULT]);
  /** The words of `out/main.js` that its source map places where `text` has another one. */
  const misplaced = (dir: string, text: string): string[] => {
    const js = fs.readFileSync(path.join(dir, "out/main.js"), "utf-8");
    const inline = /^\/\/# sourceMappingURL=data:application\/json;base64,(\S+)/m.exec(js)?.[1];
    const map = inline
      ? Buffer.from(inline, "base64").toString()
      : fs.readFileSync(path.join(dir, "out/main.js.map"), "utf-8");
    const parsed = JSON.parse(map) as { sourcesContent?: string[] };
    if (parsed.sourcesContent) expect(parsed.sourcesContent).toEqual([text]);
    const entries = new SourceMap(JSON.parse(map));
    const written = text.split("\n");
    const words = js.split("\n").flatMap((line, i) => {
      if (line.startsWith("//# ")) return [];
      return [...line.matchAll(/[\w$]+/g)].flatMap(({ 0: word, index }) => {
        const at = entries.findEntry(i, index);
        if (!("originalLine" in at) || at.generatedColumn !== index) return [];
        const there = written[at.originalLine].slice(at.originalColumn);
        return [{ word, isThere: there.startsWith(word) }];
      });
    });
    expect(words.length).toBeGreaterThan(20);
    return words.filter(({ isThere }) => !isThere).map(({ word }) => word);
  };

  it("checks, builds and runs", async () => {
    const typed = `import "typesugar/required";
import { same } from "./ops.js";
import { Place as P, eqPlace } from "./place.js";
const [p, q] = [new P(1), new P(1)];
export const r = ({ b: { c: p } } as { b?: { c: P } } | undefined)?.b!.c.same(q);
`;
    const files = { ...FILES, "typed.ts": typed };
    const { cli, dir } = project("built", files, {
      options: { noUnusedLocals: true, declaration: true, sourceMap: true },
    });
    for (const args of [["check"], ["check", "--strict"], ["build", "--strict"]]) {
      expect((await cli(...args)).output).not.toMatch(/error|warning/);
    }
    const lines: string[] = [];
    const log = console.log;
    console.log = (line: string) => void lines.push(line);
    try {
      await import(path.join(dir, "out/main.js"));
    } finally {
      console.log = log;
    }
    expect(lines).toEqual([OUTPUT]);
    expect(fs.readFileSync(path.join(dir, "out/place.d.ts"), "utf-8")).toContain("eqPlace: Eq<");
  });

  it.each([
    [{ sourceMap: true }],
    [{ sourceMap: true, noEmitOnError: true }],
    [{ inlineSourceMap: true, inlineSources: true }],
  ])("build writes source maps that lead to the source: %j", async (options) => {
    const { cli, dir } = project(`maps ${Object.keys(options)}`, FILES, { options });
    expect((await cli("build")).output).not.toMatch(/error|warning/);
    expect(misplaced(dir, MAIN)).toEqual([]);
  });

  it.each([["check"], ["check --strict"], ["build"]])(
    "%s reports the error of an argument where it is written",
    async (command) => {
      const { cli } = project(`wrong ${command}`, {
        ...FILES,
        "main.ts": `${MAIN}export const wrong = new Place(1)\n  .same("no");\n`,
      });
      const { output } = await cli(...command.split(" "));
      expect(
        [...output.matchAll(/main\.ts\((.*?)\): error (TS\d+)/g)].map((m) => m.slice(1))
      ).toEqual([["9,9", "TS2345"]]);
    }
  );

  it("check says where a method is none of an extension", async () => {
    const main = `import "typesugar/required";
import { same } from "./ops.js";
import { Place, eqPlace } from "./place.js";
const one = new Place(1);
class Home extends Place { near() { return super.same(one); } }
const hidden = (same: number) => [one.same(one), same];
const plain = () => { "use no typesugar extensions"; return one.same(one); };
console.log(one.same(one), new Home(1).near(), hidden(1), plain());
`;
    const { cli } = project("none", { ...FILES, "main.ts": main });
    expect(found((await cli("check")).output)).toEqual([
      "main.ts(5,50) TS2339",
      "main.ts(6,39) TS2339",
      "main.ts(7,65) TS2339",
    ]);
  });

  it("check leaves to typesugar what a method after `extend()` is", async () => {
    const lib = `import "typesugar/required";
import { implicit, type Eq, type Show } from "typesugar";
/** @derive(Show, Eq) */
export interface Point { x: number }
export const point: Point = { x: 1 };
/** @typeclass */
export interface Label<A> { label(a: A): string }
/** @impl Label<Point> */
export const labelPoint: Label<Point> = { label: (p) => "p" + p.x };
export function label(self: Point): number { return self.x; }
export function show(self: Point): number { return self.x; }
export function pad(self: number): string { return "0" + self; }
export function told(self: number, S: Show<number> = implicit()): string { return S.show(self); }
export function orElse<A>(self: A | undefined, other: A): A { return self ?? other; }
export function shout(self: string): string { return self + "!"; }
export function loud(self: string): string { return self + "?"; }
`;
    const main = `import "typesugar/required";
import { extend } from "typesugar";
import { label, labelPoint, loud, orElse, point, shout, show } from "./lib.js";
const maybe = [point].at(1);
const title = extend(maybe).orElse(point);
console.log(extend(point).show(), extend(point).equals(title), extend(extend("a").shout()).shout().shout());
// They are the methods of the instances, not the functions of those names.
const shown = extend(point).show();
console.log(shown.toUpperCase(), extend(point).label().loud(), label(point), show(point));
`;
    const wrong = `import "typesugar/required";
import { extend } from "typesugar";
import { label, pad, point, show, told } from "./lib.js";
export const functions = [pad(label(point)), told(show(point))];
export const labels = [extend(point).label().pad(), extend(point).label().told()];
export const shown = [extend(point).show().pad(), extend(point).show().told()];
`;
    const options = { noUnusedLocals: true };
    const { cli } = project("extend", { "lib.ts": lib, "main.ts": main }, { options });
    for (const command of ["check", "build"]) expect((await cli(command)).output).toBe("");
    const said = "Point(x = 1) true a!!!\nPOINT(X = 1) p1? 1 1\n";
    expect((await cli("run", "main.ts")).stdout).toBe(said);
    const other = project("extend-wrong", { "lib.ts": lib, "main.ts": wrong }, { options });
    const { output } = await other.cli("check");
    expect(found(output)).toEqual([
      "main.ts(5,24) TS9999",
      "main.ts(5,53) TS9999",
      "main.ts(6,23) TS9999",
      "main.ts(6,51) TS9999",
    ]);
  });

  it("so is a method after `extend()` above the `@derive` of the value's type", async () => {
    const lib = `export function show(self: { n: number }): number { return self.n; }
export function pad(self: number): string { return "0" + self; }
`;
    const using = (method: string) => `import "typesugar/required";
import { extend, type Show } from "typesugar";
import { pad, show } from "./lib.js";
const calls = (a: Above) => extend(a).show().${method}();
const reads = () => shown.${method}();
/** @derive(Show) */
interface Above { n: number }
const above: Above = { n: 1 };
const shown = extend(above).show();
const inFunction = () => {
  const reads = () => shown.${method}();
  /** @derive(Show) */
  interface Inside { n: number; isIn: boolean }
  const inside: Inside = { n: 2, isIn: true };
  const shown = extend(inside).show();
  return reads();
};
console.log(calls(above), reads(), inFunction(), above.show().pad());
`;
    // The instance's method gives a string. The function `show` gives a number.
    const right = project("extend-above", { "lib.ts": lib, "main.ts": using("toUpperCase") });
    for (const command of ["check", "build"]) expect((await right.cli(command)).output).toBe("");
    const said = "ABOVE(N = 1) ABOVE(N = 1) INSIDE(N = 2, ISIN = TRUE) 01\n";
    expect((await right.cli("run", "main.ts")).stdout).toBe(said);
    const wrong = project("extend-above-wrong", { "lib.ts": lib, "main.ts": using("pad") });
    expect(found((await wrong.cli("check")).output)).toEqual([
      "main.ts(11,23) TS9999",
      "main.ts(4,29) TS9999",
      "main.ts(5,21) TS9999",
    ]);
  });

  it("a call on what a label gives is an error that says what to write", async () => {
    const own = `import { type Either } from "@typesugar/fp";
export function plus(self: number, n: number): number { return self + n; }
export function told(self: Either<string, number>): string { return JSON.stringify(self); }
`;
    const main = `import "typesugar/required";
import "@typesugar/std/syntax/do";
import { type Either, type Option, Right, Some } from "@typesugar/fp";
import { plus, told } from "./own.js";
const parse = (n: number): Either<string, number> => Right(n), option = (n: number): Option<number> => Some(n);
const list = seq: { a << [1, 2] } yield: { a }, some = seq: { a << option(1) } yield: { a };
const either = seq: { a << parse(1) } yield: (a + 1), options = seq: { a << [option(1)] } yield: { a };
export const fine = [plus(list.length, 1), list.map((a) => a + 1), (some as Option<number>).toArray(), told(either)];
export const wrong = [list.length.plus(1), some.toArray()];
// The value's type isn't the extension's: \`number | undefined\`, \`Either<unknown, number>\`, \`unknown\`.
export const other = [list.at(0).plus(1), either.told(), either.left.plus(1), options.at(0).toArray(), (list.length.plus)(1)];
export const sum: Either<string, number> = seq: { a << parse(1) } yield: (a + 1);
`;
    const { cli } = project("labels", { "own.ts": own, "main.ts": main });
    const { output } = await cli("check");
    expect(found(output)).toEqual([
      "main.ts(11,117) TS2339",
      "main.ts(11,34) TS2339",
      "main.ts(11,50) TS2339",
      "main.ts(11,58) TS18046",
      "main.ts(11,79) TS2532",
      "main.ts(9,35) TS2339",
      "main.ts(9,49) TS9228",
    ]);
    const advised = [...output.matchAll(/typesugar didn't call the extension '(\w+)' here/g)];
    const names = advised.map(([, name]) => name);
    expect(names.sort()).toEqual(["plus", "plus", "plus", "plus", "toArray", "told"]);
  });

  it("so is one that TypeScript accepts, as the extension is declared on the type too", async () => {
    // `isEven` is for a string, and `isOver` doesn't take the argument that the method takes.
    // `clamp` is declared nowhere, so `by` calls a method that isn't there.
    const own = `export const isEven = (self: string): boolean => self.length % 2 === 0;
export const isOver = (self: number): boolean => self > 0;
export const print = (text: string): void => console.log(text);
export const by = (n: number): number => { "use no typesugar extensions"; return n.clamp(0, 9); };
`;
    const polyfill = `declare global { interface Number { isEven(): boolean; isOver(n: number): boolean } }
Object.assign(Number.prototype, {
  isEven(this: number) { return this % 2 === 0; },
  isOver(this: number, n: number) { return this > n; },
});
export {};
`;
    const main = `import "typesugar/required";
import "@typesugar/std/syntax/do";
import { clamp } from "@typesugar/std";
import { isEven, isOver, print } from "./own.js";
import "./polyfill.js";
const list = seq: { a << [1, 2] } yield: { a };
export const fine = [clamp(list.length, 0, 1), (list.length as number).clamp(0, 1), list.length.isEven(), list.length.isOver(1)];
export const wrong = [
  list.length.clamp(0, 1),
  list.map((a) => a.clamp(0, 1)),
  (list.length.clamp)(0, 1),
  list.at(0)?.clamp(0, 1),
  list.length.isOver(),
];
export const said = list.at(0).clamp(0, 1);
print(list.length.clamp(0, 1));
void [isEven, isOver];
`;
    const { cli } = project("std", { "own.ts": own, "polyfill.ts": polyfill, "main.ts": main });
    const { output } = await cli("check");
    const left = [
      "main.ts(10,21) TS2339",
      "main.ts(11,16) TS2339",
      "main.ts(12,15) TS2339",
      "main.ts(13,15) TS2339",
      "main.ts(15,32) TS2339",
      "main.ts(16,19) TS2339",
      "main.ts(9,15) TS2339",
      "own.ts(4,84) TS2339",
    ];
    expect(found(output)).toEqual(left);
    expect(output).toContain("typesugar didn't call the extension 'clamp' here");
    // And what is wrong with the calls besides.
    const strict = found((await cli("check", "--strict")).output);
    const besides = ["main.ts(13,15) TS2554", "main.ts(15,21) TS2532"];
    expect(strict).toEqual([...left, ...besides].sort());
  });

  it("a method of the value's own on what a label gives isn't taken for an extension", async () => {
    // What is imported has members of these names. It is no extension by that.
    const own = `export const TITLE = "Users", LIMITS = [1, 2];
export const log = (...all: unknown[]): void => console.log(JSON.stringify(all));
export function at(self: number, n: number): number { return self * n; }
`;
    const main = `import "typesugar/required";
import "@typesugar/std/syntax/do";
import { type Either, Left } from "@typesugar/fp";
import { at, LIMITS, log, TITLE } from "./own.js";
const up = (s: string): string => s.toUpperCase();
const words = (): Either<string[], number> => Left(["b", "a"]), word = (): Either<string, number> => Left("no");
const several = seq: { a << words() } yield: (a + 1), one = seq: { a << word() } yield: (a + 1);
log(several.left.join(TITLE), several.left.includes("a"), several.left.map(up), several.left.filter(Boolean));
log(one.left.toUpperCase(), one.left.toString(), one.left.slice(1));
const rows = seq: { n << LIMITS } yield: ([n, at(n, 2)]);
log(rows.at(0).at(1), rows.pop().toString(), rows.length);
`;
    const { cli, dir } = project("own-methods", { "own.ts": own, "main.ts": main });
    expect(found((await cli("build")).output)).toEqual([]);
    const { stdout } = await promisify(execFile)(process.execPath, [path.join(dir, "out/main.js")]);
    expect(stdout).toBe(`["bUsersa",true,["B","A"],["b","a"]]
["NO","no","o"]
[2,"2,4",1]
`);
  });

  it("a contract and an assertion show the source", async () => {
    const main = `import "typesugar/required";
import "@typesugar/contracts/syntax";
import { old } from "@typesugar/contracts";
import { assert } from "@typesugar/testing";
import { Place, eqPlace } from "./place.js";
import { same } from "./same.js";
const one = new Place(1), two = new Place(2);
function near(n?: Place): Place | undefined { requires: { n?.same(one) !== false } return n; }
function kept(n?: Place): Place | undefined { ensures: { n?.same(old(two)) !== false } return n; }
const said = (f: () => unknown): void => {
  try { f(); console.log("fine"); } catch (e) { console.log((e as Error).message); }
};
said(() => near(two));
said(() => near(one));
said(() => kept(one));
const n = one as Place | undefined;
said(() => assert(n?.same(two) === true));
said(() => assert(one.same(two)));
`;
    const pure = `import "typesugar/required";
import { type Eq, implicit } from "typesugar";
/** @pure */
export function same<A>(self: A, other: A, E: Eq<A> = implicit()): boolean { return E.equals(self, other); }
`;
    const files = { "place.ts": PLACE, "same.ts": pure, "main.ts": main };
    const { cli, dir } = project("shown", files);
    expect((await cli("build")).output).not.toMatch(/error|warning/);
    const { stdout } = await promisify(execFile)(process.execPath, [path.join(dir, "out/main.js")]);
    expect(stdout).toContain("Precondition failed: n?.same(one) !== false\nfine\n");
    expect(stdout).toContain("Postcondition failed: n?.same(old(two)) !== false\n");
    expect(stdout).toContain(`
  assert(n?.same(two) === true)
         |  |    |    |
         |  false|    false
         Place {"x":1}
                 Place {"x":2}
`);
    expect(stdout).toContain(`
  assert(one.same(two))
         |   |    |
         |   false|
         Place {"x":1}
                  Place {"x":2}
`);
  });

  it("expand shows the call of the function", async () => {
    const { cli } = project("expanded", FILES);
    expect((await cli("expand", "main.ts", "--full")).output).toContain(
      "same(new Place(1), new Place(2), eqPlace)"
    );
    expect((await cli("expand", "main.ts", "--ast")).output).toContain("eqPlace");
  });

  it("watch finds the calls anew when another file changes", async () => {
    const { watch, write, dir } = project("watched", FILES, { options: { sourceMap: true } });
    const { cycle, stop } = watch();
    const built = (): string => fs.readFileSync(path.join(dir, "out/main.js"), "utf-8");
    try {
      expect(await cycle()).toContain("Found 0 errors");
      expect(built()).toContain("same(new Place(1), new Place(2), eqPlace)");
      expect(misplaced(dir, MAIN)).toEqual([]);
      let next = cycle();
      // The value has the method itself now, in a file that `main.ts` imports.
      write("place.ts", PLACE.replace("{}", "{} same(o: Place): boolean { return o === this; }"));
      expect(await next).toContain("Found 0 errors");
      expect(built()).toContain("new Place(1).same(new Place(2))");
      next = cycle();
      write("place.ts", PLACE);
      expect(await next).toContain("Found 0 errors");
      expect(built()).toContain("same(new Place(1), new Place(2), eqPlace)");
      next = cycle();
      write("main.ts", MAIN.replace("new Place(2)", `"no"`));
      expect(await next).toMatch(/main\.ts\(6,\d+\): error TS2345[^]*Found 1 error/);
    } finally {
      stop();
    }
  });
});

describe("a function that a JavaScript comment types", () => {
  const transformed = (files: Record<string, string>, name: string) => {
    const all = transformAll({ "ops.ts": OPS, ...files }, undefined, { allowJs: true });
    return { code: all.code[name], errors: transformErrors(all) };
  };
  const callback = (params: string) =>
    `/** @callback Cb\n * @this {void}\n${params} * @returns {string} */\n`;

  it.each([
    ["without parameter names", "/** @param {function(string): string} cb */"],
    ["with a `@this`", `${callback(" * @param {string} a\n")}/** @param {Cb} cb */`],
    [
      "with an instance",
      `/** @param {function(string, import("typesugar").Implicit<{}>): string} cb */`,
    ],
  ])("has its calls left as written: %s", (_, comment) => {
    // Without the import, no call in the file could have an implicit parameter to look for.
    const old = `import "./ops.js";
${comment}
export function old(cb) { return cb("", {}); }\n`;
    expect(transformed({ "old.js": old }, "old.js")).toEqual({ code: old, errors: {} });
  });

  it("has its calls left as written after `extend()`", () => {
    const files = {
      "near.js": `/** @type {function(number, number): boolean} */
export const near = (a, b) => Math.abs(a - b) < 1;\n`,
      "main.ts": `import { extend } from "typesugar";
import { near } from "./near.js";
const n: number = 3;
export const y = extend(n).near(4);\n`,
    };
    const { code, errors } = transformed(files, "main.ts");
    expect(errors).toEqual({});
    expect(code).toContain("near(n, 4)");
  });

  const errorsOf = (comment: string) => {
    const show = `import { implicit } from "typesugar";
${comment}
export const show = (a, S = implicit()) => S.show(a);\n`;
    return transformed({ "show.js": show }, "show.js").errors;
  };
  const SHOW = `import("typesugar").Show<number>`;
  const IMPLICIT = `import("typesugar").Implicit<${SHOW}>`;
  const ofCallback = (params: string) =>
    `${callback(` * @param {number} a\n${params}`)}/** @type {Cb} */`;

  it.each([
    ["without parameter names", "/** @type {function(number): string} */"],
    ["with a `@this`", ofCallback("")],
    ["that may be left out", `/** @type {function(number, ${IMPLICIT}=): string} */`],
    ["that may be left out of a callback", ofCallback(` * @param {${IMPLICIT}} [S]\n`)],
    ["that is the rest", `/** @type {function(number, ...${SHOW}): string} */`],
    ["that is the rest of a callback", ofCallback(` * @param {...${SHOW}} S\n`)],
  ])("can't have an instance filled in, as the comment doesn't show it: %s", (_, comment) => {
    const { "show.js": errors, ...others } = errorsOf(comment);
    expect(others).toEqual({});
    expect(errors).toEqual([expect.stringContaining("Calls see the type of its place")]);
    expect(errors[0]).toContain(
      "Write that type as in TypeScript, and add it: (…, S?: Implicit<…>) => …"
    );
  });

  it.each([
    ["without parameter names", `/** @type {function(number, ${SHOW}): string} */`],
    ["in a callback", ofCallback(` * @param {${SHOW}} S\n`)],
    ["as in TypeScript", `/** @type {(a: number, S?: ${IMPLICIT}) => string} */`],
  ])("is right where the comment has the instance: %s", (_, comment) =>
    expect(errorsOf(comment)).toEqual({})
  );

  const oneOf = (name: string, a: string, instance: string) =>
    `/** @callback ${name}\n * @param {${a}} a\n * @param {${SHOW}} ${instance}\n * @returns {string} */\n`;
  const ofUnion = (instance: string) =>
    `${oneOf("A", "number", instance)}${oneOf("B", '1|"x"', instance)}/** @type {A|B} */`;

  it("has to show the instance in a union of callbacks too", () => {
    expect(errorsOf(ofUnion("S"))).toEqual({});
    expect(errorsOf(ofUnion("[S]"))).toEqual({ "show.js": [expect.stringContaining("[TS9016]")] });
  });

  it("has to show it in each member of a union, as a value is called as one once it is narrowed", () => {
    const other = `/** @param {number} a\n * @param {${SHOW}} [S]\n * @returns {string} */
function other(a, S) { return ""; }\n`;
    const optional = `${other}${oneOf("B", '1|"x"', "S")}/** @type {typeof other|B} */`;
    const untyped = `function other(a, S) { return ""; }
/** @callback A\n * @param {number} a\n * @returns {string} */
/** @type {typeof other | A} */`;
    for (const comment of [optional, untyped]) {
      expect(errorsOf(comment)).toEqual({ "show.js": [expect.stringContaining("[TS9016]")] });
    }
  });

  it("doesn't have it in a union whose other member has a rest", () => {
    const one = "/** @callback A\n * @param {number} a\n * @returns {string} */\n";
    const rest = `${one}/** @type {A | ((a: 1|"x", ...rest: any[]) => string)} */`;
    expect(errorsOf(rest)).toEqual({ "show.js": [expect.stringContaining("[TS9016]")] });
  });

  it.each([
    ["a rest", "function(number, ...*): string", undefined],
    ["nothing but a rest", "function(...*): string", undefined],
    ["the instance", `function(number, ${SHOW}): string`, undefined],
    ["an instance that may be left out", `function(number, ${SHOW}=): string`, "(a) => show(a)"],
    ["no instance", "function(number): string", "(a) => show(a)"],
    ["a callback with the instance", "WithShow", undefined],
    ["a callback whose instance may be left out", "MayHaveShow", "(a) => show(a)"],
  ])("a function with an instance is passed where a comment has %s", (_, type, help) => {
    const text = `import { implicit } from "typesugar";
/** @param {number} a
 * @param {${SHOW}} S */
function show(a, S = implicit()) { return S.show(a); }
${oneOf("WithShow", "number", "S")}${oneOf("MayHaveShow", "number", "[S]")}
/** @param {${type}} cb */
export function register(cb) { return cb; }
export const passed = register(show);\n`;
    const { errors } = transformed({ "show.js": text }, "show.js");
    expect(errors).toEqual(help ? { "show.js": [expect.stringContaining(help)] } : {});
  });
});
