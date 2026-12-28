/**
 * What the JavaScript erases is still in the text that is type-checked
 * (core's erased-expression.ts), so TypeScript infers, narrows and types it.
 * The CLI, the bundler plugins' strict check and the editor each check that
 * text, and must report the same errors, at the user's code: exactly the ones
 * marked in the cases below. A marker stands before the token: `[TS2339]nope`.
 *
 * The editor is a real tsserver with the built plugin, the CLI the built one
 * (`pnpm build`).
 */

import { linkPackagesWith7 } from "./cli-project.js";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFile } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as ts from "typescript";
import { createPipeline } from "../src/pipeline.js";
import { TsServer, hasPluginBuild, writePluginProbe } from "./tsserver-harness.js";

const pkgRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(pkgRoot, "..", "..");
const cliPath = path.join(pkgRoot, "dist", "cli.js");
const hasBuild = hasPluginBuild && fs.existsSync(cliPath);

const VALUES = path.join(__dirname, "fixtures", "opaque-values");
const fixture = (name: string) => fs.readFileSync(path.join(VALUES, name), "utf-8");

const HELPERS: Record<string, string> = {
  // Every way to write a tag and its `value`: no error in any of them.
  "types.ts": fixture("types.ts"),
  "geo.ts": fixture("geo.ts"),
  "geo2.ts": fixture("geo2.ts"),
  "uses.ts": fixture("uses.ts"),
  "box.ts": `import "typesugar";
/** @opaque A */
export interface Box<A> { value: A }
export function Box<A>(a: A): Box<A> { return a as unknown as Box<A>; }
/** @opaque number */
export interface Fixed { readonly value: number }
export function Fixed(n: number): Fixed { return n as unknown as Fixed; }
/** @opaque A | null */
export interface Opt<A> { readonly value: A | null }
/** @opaque (a: A) => B */
export interface Fnn<A, B> { readonly value: (a: A) => B }
export function Fnn<A, B>(f: (a: A) => B): Fnn<A, B> { return f as unknown as Fnn<A, B>; }
interface Inner { k: number; o?: { z: string } }
export function inner(): Inner { return { k: 4, o: { z: "z" } }; }
export function makeInner(): Box<Inner> { return Box({ k: 4, o: { z: "z" } }); }
export const holder: { b: Box<Inner>; o?: { b: Box<Inner> } } = { b: Box({ k: 9 }), o: { b: Box({ k: 8 }) } };
`,
  "shared.ts": `import "typesugar";
import { Box } from "./box.js";
export let shared = Box(1);
`,
  // A declaration file no package specifier reaches: its companions can't be imported.
  // `Hidden` isn't exported, so a file that uses `hidden` can't name its type.
  "hidden.ts": `import "typesugar";
interface Hidden { at: number }
export function hidden(): Hidden { return { at: 1 }; }
/** @extension */
export function half(n: number): number { return n / 2; }
`,
  "num.d.ts": `/** @opaque number */
export interface Num { readonly value: number; plus(o: Num): Num }
export declare function Num(n: number): Num;
export declare function plus(a: Num, b: Num): Num;
`,
  "num.js": `export const Num = (n) => n, plus = (a, b) => a + b;
`,
  "names.ts": `export * as ns from "./shared.js";
`,
  "data.json": `{ "version": "1.0", "tags": ["a"] }
`,
  "cents.ts": `import "typesugar";
/** @opaque number */
export interface Cents { readonly value: number; plus(o: Cents): Cents; lt(o: Cents): boolean; toFixed(n: number): string }
/** @opaque-identity */
export function Cents(n: number): Cents { return n as unknown as Cents; }
export function plus(a: Cents, b: Cents): Cents { return Cents((a as unknown as number) + (b as unknown as number)); }
export function lt(a: Cents, b: Cents): boolean { return (a as unknown as number) < (b as unknown as number); }
/** @opaque number */
export interface Grams { readonly value: number }
/** @opaque string */
export interface Slug { readonly value: string; readonly length: number }
export function Slug(s: string): Slug { return s as unknown as Slug; }
/** @opaque { x: number; y: number } */
export interface Point { readonly x: number; readonly y: number; norm(): number }
export function Point(x: number, y: number): Point { return { x, y } as unknown as Point; }
export function norm(p: Point): number { const q = p as unknown as { x: number; y: number }; return q.x + q.y; }
/** @opaque A */
export interface Held<A> { readonly value: A; size(): number }
export function size<A>(h: Held<A>): number { return 1; }
/** @opaque number */
export interface Kilos { readonly value: number; half(): Kilos }
export function Kilos(n: number): Kilos { return n as unknown as Kilos; }
export function half(k: Kilos): Kilos { return Kilos((k as unknown as number) / 2); }
/** @opaque number */
export interface Usd { readonly value: number; readonly __currency: "USD" }
export function Usd(n: number): Usd { return n as unknown as Usd; }
/** @opaque { ok: true; value: T } | { ok: false; error: string } */
export interface Got<T> { readonly ok: boolean; readonly value: T | undefined }
export function Got<T>(value: T): Got<T> { return { ok: true, value } as unknown as Got<T>; }
export function Held<A>(a: A): Held<A> { return a as unknown as Held<A>; }
/** @opaque A[] */
export interface List<A> { map<B>(f: (a: A) => B): List<B>; head(): A }
export function List<A>(a: A[]): List<A> { return a as unknown as List<A>; }
export function map<A, B>(l: List<A>, f: (a: A) => B): List<B> { return List((l as unknown as A[]).map(f)); }
export function head<A>(l: List<A>): A { return (l as unknown as A[])[0]; }
`,
  "people.ts": `export interface User { readonly name: string; readonly boss?: User }
export function find(name: string): User | undefined { return name ? { name } : undefined; }
export function label(self: User, mark = "!"): string { return self.name + mark; }
export function friend(self: User): User { return { name: "f", boss: self }; }
export function kind(self: User): "admin" | "guest" { return self.boss ? "guest" : "admin"; }
`,
  // What the structural uses below are given to.
  "takes.ts": `export interface HasValue<T> { readonly value: T }
export type Amount = { value: number };
export interface Comparable<T> { lt(o: T): boolean }
export interface Mappable<A> { map<B>(f: (a: A) => B): unknown }
export declare function read<T>(x: HasValue<T>): T;
export declare function amount<T extends Amount>(x: T): T;
export declare function total(xs: Amount[]): number;
export declare function min<T extends Comparable<T>>(a: T, b: T): T;
export declare function inc(m: Mappable<number>): void;
export declare function either(x: Amount): 1;
export declare function either(x: string): 2;
export declare function sized(x: { size(): number }): void;
export class Repo<Id extends HasValue<string>, T extends { id: Id }> { rows = new Map<Id, T>(); }
`,
};

const FP = `import "@typesugar/std/syntax/match";
import { Some, None, type Option } from "@typesugar/fp";
import { Fnn } from "./box.js";
type Actor = { kind: "bot"; id: number } | { kind: "user"; name: string };
`;
const BOX = `import { Box, Fixed, holder, inner, makeInner, type Opt } from "./box.js";
`;

const USES = `import { read, amount, total, min, inc, either, sized, Repo, type Amount, type HasValue, type Comparable } from "./takes.js";
import { Cents, Slug, Point, Held, Kilos, List, Usd, Got, type Grams } from "./cents.js";
import { Some, type Option } from "@typesugar/fp";
`;

const PEOPLE = `import { find, type User } from "./people.js";
/** @extension */
import { label, friend, kind } from "./people.js";
import { Some, None, type Option } from "@typesugar/fp";
`;

/** Each case is a file; no marker, no error. */
const CASES: Record<string, string> = {
  "constructors in a match arm": `${FP}export function lit(path: string): Option<string> {
  match: switch (path) { case /^\\/api\\//: return Some(path); default: return None; }
}
export function destructured(xs: Actor[]): Option<string> {
  match: switch (xs[0]) {
    case { kind: "user" }: { const [head] = xs; return head.kind === "user" ? Some(head.name) : None; }
    default: return None;
  }
}
export function fn(a: Actor): Fnn<string, string> {
  match: switch (a) {
    case { kind: "user", name }: return Fnn((hello) => hello + name);
    default: return Fnn((hello) => hello);
  }
}
export const lazy: Option<Fnn<number, string>> = Some(Fnn((x) => x.toFixed(1)));`,
  "a wrong member in a constructor's argument": `${FP}export function a(path: string): Option<string> {
  match: switch (path) { case /^\\/api\\//: return Some(path.[TS2339]nope); default: return None; }
}
export function b(x: Actor): Fnn<string, string> {
  match: switch (x) {
    case { kind: "user", name }: return Fnn((hello) => hello.[TS2339]nope + name);
    default: return Fnn((hello) => hello);
  }
}`,
  "a value of the wrong type": `${FP}export function a(x: Actor, admin: boolean): Option<Actor> {
  const { kind } = x;
  match: switch (kind) { case "user" && admin: [TS2322]return Some(42); default: return None; }
}
export function b(path: string): Option<number> {
  match: switch (path) { case /^\\/api\\//: [TS2322]return Some(path); default: return None; }
}
export function c(path: string): number {
  match: switch (path) { case /^\\/api\\//: { const [TS2322]n: number = None; return n; } default: return 0; }
}
export function d(x: Actor): Fnn<string, string> {
  match: switch (x) {
    case { kind: "user", name }: [TS2322]return Fnn((hello) => hello.length + name.length);
    default: return Fnn((hello) => hello);
  }
}`,
  "methods of an erased value": `${FP}export const a = Some(1).map((x) => x.[TS2339]nope);
export const [TS2322]b: Option<string> = Some(1).map((x) => x + 1);
export const ok: Option<string> = Some(1).map((x) => x.toFixed(1)).filter((s) => s.length > 0);
export function f(o: Option<number>) {
  const [TS2322]c: string = o.getOrElse(() => 1);
  return [o.filter((x) => x.[TS2339]length > 0), c];
}`,
  "narrowing through an accessor": `${BOX}interface Node2 { b: Box<{ k: number; o?: { z: string } }>; s: string }
export function narrow(n: Node2 | undefined, o: Opt<number>) {
  if (n?.b.value.o) { const { o: q } = n.b.value; return n.b.value.o.z + n.s + q.z; }
  if (o.value !== null) return o.value.toFixed(1);
  return n?.b.value.o?.z ?? "";
}
export function not(b: Box<{ o?: { z: string } }>) {
  if (b.value.o) return b.value.o.z;
  return [TS18048]b.value.o.z;
}
export const z = [TS2532]Box(inner()).value.o.z;
export const nope = makeInner().value.[TS2339]nope;`,
  "optional chains": `${BOX}export function ok(h: typeof holder | undefined, b?: Box<{ k: number; f(): number }> | null) {
  const a: number | undefined = h?.o?.b.value.k;
  const c: number | undefined = b?.value.f();
  const d: { k: number } | undefined = b?.value;
  return [a, c, d, b?.value!.k, b?.value["k"]];
}
export function bad(h: typeof holder, b?: Box<{ k: number }>) {
  const [TS2322]x: number = h.o?.b.value.k;
  const y = [TS18048]h.o.b.value.k;
  const [TS2322]w: string = b?.value.k;
  return [x, y, w];
}`,
  "writes the checker allows": `${BOX}export function writes(a: Box<number>[], p: Box<number>) {
  let q = Box(1), i = 0;
  q.value = 2; q.value += 3; q.value++; --q.value; p.value = 7;
  a[0].value = 1; a[i++].value = 4; a[i]!.value++;
  [q.value, p.value] = [p.value, q.value];
  ({ x: q.value } = { x: 9 });
  for (q.value of [1, 2, 3]) i += q.value;
  (q as Box<number>).value = 5;
  return [q.value, p.value, i];
}
export let nested = Box(Box(1));
nested.value.value = 3;`,
  "writes after a guard": `${BOX}interface St { n: { b: Box<number | null> } }
export function guarded(st: St, o: { b: Box<number | null> }, xs: Box<number | null>[]) {
  if (o.b.value !== null) o.b.value += 1;
  if (o.b.value) o.b.value++;
  if (st.n.b.value !== null) st.n.b.value = st.n.b.value + 1;
  if (xs[0].value !== null) xs[0].value -= 1;
  o.b.value = null;
  return [TS18047]o.b.value + 1;
}
interface Link { next: Link | null }
export function walk(st: { cur: Box<Link | null> }) {
  let n = 0;
  while (st.cur.value) { n++; st.cur.value = st.cur.value.next; }
  return n;
}`,
  "writes it doesn't": `import { shared } from "./shared.js";
${BOX}interface R { readonly b: Box<number>; m: Box<number> }
const c = Box(1);
[TS2588]c.value = 2;
[TS2632]shared.value = 2;
export function f(r: R, x: Fixed) {
  r.[TS2540]b.value = 1;
  r.m.value = 1;
  x.[TS2540]value = 2;
  (r.[TS2540]b as Box<any>).value = 4;
  [r.[TS2540]b.value] = [1];
  for (r.[TS2540]b.value of [1, 2]);
}
export class C {
  readonly r = Box(1);
  #p = Box(2);
  constructor() { this.r.value = 5; }
  go() {
    this.[TS2540]r.value = 1;
    [TS2322]this.#p.value = "x";
    return this.#p.value++;
  }
}
let b = Box(1);
[TS2322]b.value = "s";`,
  "writes through a module's namespace object": `import * as shared from "./shared.js";
import { ns } from "./names.js";
shared.[TS2540]shared.value = 1;
ns.shared.[TS9228]value = 1;
const held = shared;
held.shared.[TS9228]value = 1;
export async function f() {
  const m = await import("./shared.js");
  m.shared.[TS9228]value = 1;
  return [ns.shared.value, m.shared.value];
}`,
  "a type of a declaration file of the project": `import { Num } from "./num.js";
export const total = (a: Num, b: Num) => a.plus(b).value;`,
  "undefined for a parameter with a default": `import { tailrec } from "typesugar";
/** @tailrec */
export function f(n: number, from: number = 7): number {
  return n === 0 ? from : f(n - 1, undefined);
}
/** @tailrec */
export function g(n: number, from: number = 7): number {
  return n === 0 ? from : g(n - 1, [TS2322]"x");
}
// The next argument is made from the parameter it replaces.
/** @tailrec */
export function h(n: number, acc: bigint = 1n, last?: bigint): bigint {
  return n === 0 ? acc + (last ?? 0n) : h(n - 1, acc * 2n, acc);
}
/** @tailrec */
export function i<T>(n: number, x: T, seen: T[] = [], f = (t: T) => [t]): T[] {
  return n === 0 ? seen : i(n - 1, x, [...seen, ...f(x)], (t) => [t, ...seen]);
}`,
  "a value that isn't the representation's": `interface HasValue<T> { readonly value: T }
/** @opaque number */
export interface Inherited extends HasValue<number> { half(): number }
/** @opaque string */
export interface Wrong { [TS9999]readonly value: number }
export type Without<T> = { [K in keyof T as K extends "x" ? never : K]: T[K] };
/** @opaque Nowhere */
export interface Unread { [TS9999]readonly value: { y: 2 } }
/** @opaque Without<{ x: 1; y: 2 }> */
export interface Rest { readonly value: { y: 2 } }
/** @opaque { value: string } | string */
export interface Half { [TS9999]readonly value: string }
/** @opaque { ok: true; value: number } | { ok: false } */
export interface Tried { [TS9999]readonly value: number }
/** @opaque { value: A } | null */
export interface Perhaps<A> { [TS9999]readonly value: A }
interface Link { value: Link | null; n: number }
/** @opaque Link | null */
export interface Linked { [TS9999]readonly value: Link | null }
/** @opaque { value: string } | string */
export interface Whole { readonly value: { value: string } | string }
/** @opaque { ok: true; value: number } | { ok: false } */
export interface Maybe { readonly value: number | undefined }
/** @opaque { value: number; a: 1 } | { value: string; b: 1 } */
export interface Both { readonly value: number | string }
/** @opaque { value: number } | Record<string, number> */
export interface Open { readonly value: number }
/** @opaque = 3 */
export interface [TS9999]Untyped { readonly value: number }
/** @opaque Without<{ x: 1; y: 2 }> */
export interface Same { readonly value: Without<{ x: 1; y: 2 }> }
// In the types' own module, so \`i.value\` and \`s.value\` aren't erased either.
export function f(i: Inherited, w: Wrong, u: Unread, s: Same) {
  return [i.[TS9228]value, i.[TS9228]half(), w.[TS9228]value, u.[TS9228]value, s.[TS9228]value];
}`,
  "constructors marked as returning their argument": `/** @opaque number */
export interface Num { readonly value: number }
/** @opaque-identity */
export function Num(n: number): Num { return n as unknown as Num; }
/** @opaque-identity */
[TS9999]export function Checked(n: number): Num { if (n < 0) throw new Error(); return n as unknown as Num; }
/** @opaque-identity */
export const [TS9999]Arrow = (n: number): Num => n as unknown as Num;
/** @opaque-identity */
[TS9999]export function lower(n: number): Num { return n as unknown as Num; }
/** @opaque-identity */
[TS9999]export function Plain(n: number): number { return n; }
/** @opaque-identity */
[TS9999]export function Half(n: number): Num;
export function Half(n: string): Num;
export function Half(n: number | string): Num { return n as unknown as Num; }
export namespace Units {
  /** @opaque-identity */
  [TS9999]export function Inner(n: number): Num { return n as unknown as Num; }
}`,
  "a constructor called wrongly": `${BOX}export const s = Box<string>([TS2345]1).value;
export const [TS2322]t: string = Box(1).value;`,
  "reads that are not erased": `${BOX}export function f(b: Box<number>) {
  const { [TS9228]value } = b;
  const e = b[[TS9228]"value"];
  return [value, e, b.value + b.value];
}`,
  "an erased value used as a structural type": `${USES}export function calls(c: Cents, o: Option<number>) {
  read([TS9230]c); amount([TS9230]c); total([[TS9230]c]); min([TS9230]c, c); inc([TS9230]o); either([TS9230]c);
  read([TS9230]Cents(3)); amount([TS9230]c.plus(c)); inc([TS9230]Some(1)); amount([TS9230]Math.random() > 0.5 ? c : { value: 1 });
  [c].map([TS9230]amount); [c].forEach([TS9230](x: Amount) => x.value);
  return new Map<string, Amount>([["a", [TS9230]c]]);
}
export const v: Amount = [TS9230]Cents(5);
export const field: { price: Amount } = { price: [TS9230]Cents(5) };
export const deep: { rows: { price: Amount }[] } = { rows: [{ price: [TS9230]Cents(5) }] };
export const checked = [TS9230]Cents(5) satisfies Amount;
export let late: Amount;
late = [TS9230]Cents(1);
export function given(c: Cents): Amount { return [TS9230]c; }
export const arrow = (c: Cents): Amount => [TS9230]c;
export async function later(c: Cents): Promise<Amount> { return [TS9230]c; }
export function* each(c: Cents): Generator<Amount> { yield [TS9230]c; }
export const byDefault = (x: Amount = [TS9230]Cents(1)) => x;
export class Price { amount: Amount = [TS9230]Cents(1); }
export const repo = new Repo<[TS9230]Slug, { id: Slug }>();
export class Slugs extends Repo<[TS9230]Slug, { id: Slug }> {}
export const explicit = amount<[TS9230]Cents>(Cents(1));
export const required: Required<Cents> = [TS9230]Cents(1);
export const other = (h: Held<number>, l: { size(): number }) => { sized([TS9230]h); sized(l); };
export const generic = <A>(o: Option<A>, c: Cents): Comparable<Cents> => (void o.map((x) => x), [TS9230]c);`,
  "an erased value copied by a spread or a rest": `${USES}export function copies(c: Cents, o: Option<number>, p: Point) {
  const { ...[TS9230]rest } = c;
  const { [TS9228]value: v, ...others } = { a: c }.a;
  amount({ ...[TS9230]c });
  const point = { ...p, x: 1 };
  return [{ ...[TS9230]c }, { a: 1, ...[TS9230]o }, rest, v, others, point.y, point.[TS9228]norm()];
}`,
  "an erased value given on by a function": `${USES}import { compose, pipe } from "typesugar";
declare function give<A, B>(a: A, f: (a: A) => B): B;
const show = (m: Amount) => m.value, own = (c: Cents) => c.value, same = <T,>(x: T): T => x;
export const wrong = (c: Cents) => [
  pipe([TS9230]Cents(2), show), pipe([TS9230]c, (x: Amount) => x.value), pipe(1, [TS9230]Cents, show),
  give([TS9230]c, show), pipe(c, [TS9230]amount), compose(show, [TS9230]Cents)(1),
  on("x", [TS9230]c, show), pipe([TS9230]c, maybe), give([TS9230]c, (...all: Amount[]) => all.length),
];
declare function on<A>(e: "x", a: A, f: (a: A) => unknown): 1;
declare function on<A>(e: "y", a: A, f: (a: A) => unknown): 2;
const maybe = (x?: number | Amount) => x;
function text(x: Cents): string;
function text(x: Amount): string;
function text(x: Cents | Amount): string { return String(x); }
declare const print: (x: Cents | Amount) => void;
export const overloaded = (c: Cents) => [pipe(c, text), give(c, text), on("x", c, text), give(c, print)];
function shown(x: Amount): string; function shown(x: string): string;
function shown(x: unknown): string { return String(x); }
function further(x: Amount): string; function further(x: Amount, y?: string): string;
function further(x: unknown): string { return String(x); }
const each = (f: (c: Cents) => string) => f; class Till { constructor(readonly at: Amount) {} }
declare function listing<T extends readonly Amount[]>(xs: T): void; declare function row(x: { price: Amount } | { price: Amount; note?: string }): void;
export const several = (c: Cents, cs: Cents[]) => {
  each([TS9230]shown); each([TS9230]further); each(text); cs.forEach([TS9230]shown); listing([TS9230]cs);
  const line = { price: c }, make: new (x: Cents) => Till = [TS9230]Till;
  row([TS9230]line); each((x: { value?: number } | string) => ""); each(<T,>(x: T) => ""); return make;
};
export const right = (c: Cents) => [
  pipe(c, own), pipe(c, same), pipe(c, same, own), pipe(c.value, (n) => ({ value: n }), show), give(c, own), give(c, same),
  pipe(c, (x) => x.value), pipe(c, (x: Partial<Amount>) => 1), pipe(c, (x: object) => x, () => 3),
];`,
  "an erased value where the type is a union, a generic or an overload": `${USES}type Name = { value: { length: number } };
interface Column<A> { read(row: string): A; show(a: A): string }
declare const column: Column<Cents | null>; declare const plusOrValue: (x: { value: number } | { plus: Amount }) => void;
declare function count(x: { value: number }): 1; declare function count(x: { plus: Amount }): 2;
export const wrong = (c: Cents) => {
  const amounts: Column<Amount | null> = [TS9230]column, named: Amount | Name = [TS9230]c;
  return [amounts, named, plusOrValue([TS9230]c), count([TS9230]c)];
};
export const right: Column<Cents | null> = column;`,
  "what a macro computed has the type its call has": `${USES}import { cfg, comptime, fieldNames, includeJson, typeInfo } from "typesugar";
interface Person { name: string; age?: number }
const table = comptime(() => { const t: Record<string, number> = { a: 1 }; return t; });
const { version } = includeJson<{ version: string; tags: string[] }>("./data.json");
const file: { version: string } = includeJson("./data.json"), isDebug = comptime((): boolean => false);
let count = comptime(() => 1), mode = comptime((): "a" | "b" => "a");
count = 2; mode = "b";
const person = comptime((): Person => ({ name: "x" })), names = fieldNames<Person>(), log = cfg("debug", () => (s: string) => s);
names.push("z");
const size = cfg("debug", 1, "s"), some: Option<number> = cfg("nope", Some(1).map((x) => x + 1), Some(2).map((x) => x * 3));
export const right = [(c: string) => table[c], version, file, isDebug === true, person.age?.toFixed(), log?.("x"), size === "s", some];
export const info = [typeInfo<Person>().fields?.length, count, mode];
export const [TS2322]wrong: string = comptime(() => 1);
export const inside = comptime(() => (1).[TS2339]nope), read1 = table.a.[TS2339]nope;`,
  "the code that cfg leaves out": `${USES}import { cfg, comptime, implicit } from "typesugar"; import type { Eq, Show } from "@typesugar/std";
import "@typesugar/std/syntax/eq/ops";
import { config } from "@typesugar/core";
import { half, hidden } from "./hidden.js";
interface Hidden { own: true }
/** @impl Show<Hidden> */
const showHidden: Show<Hidden> = { show: () => "" };
let count = cfg("nope", 5), size = config.when("nope", { a: 1 }, null); count = 6; size = { a: 2 };
const made = cfg("nope", hidden(), null), own: Hidden = { own: true }, now = cfg("nope", () => hidden().at, () => null);
const halves = cfg("nope", (4).half(), 1), sum = cfg("nope", Some(1).map((n) => n + 1).getOrElse(() => 0), 1);
const run = cfg("nope", comptime(() => { throw new Error("it isn't run"); }), cfg("nope", (2).half(), 3));
const shown = <A,>(a: A, s: Show<A> = implicit()) => s.show(a);
const test = cfg("nope", () => {
  /** @derive(Eq) */
  interface Row { own: true }
  const row: Row = { own: true };
  return row === row;
}, null);
export const same = (h: Hidden) => h === own && test;
export const text = (showHidden: 1, showNumber: 1) => cfg("nope", () => shown(2) + shown(own), () => null) ?? showHidden + showNumber;
export const right = [made?.at.toFixed(), own, now, halves.toFixed(), sum.toFixed(), run];
export const [TS2322]wrong: string = halves;
export const found = [cfg("nope", [TS2304]missing, 1), cfg("nope", (1).[TS2339]nope(), 1), cfg("nope", () => amount([TS2345]"x"), null)];`,
  "instances made of others, also in the code that cfg leaves out": `import { cfg, implicit, summon } from "typesugar"; import type { Clone, Eq } from "@typesugar/std";
/** @derive(Eq, Clone) */ export interface Money { cents: number }
/** @derive(Eq, Clone) */ export interface Cart { items: Map<string, Set<Money>>; note?: string | null }
const same = <A,>(a: A, b: A, E: Eq<A> = implicit()) => E.equals(a, b);
const eqFor = <A,>(a: A, E: Eq<A> = implicit()) => E;
export const both = (a: Set<Cart>, b: Set<Cart>) => same(a, b) && summon<Eq<Map<number, Cart>>>().equals(new Map(), new Map());
/** @impl */ const eqBig: Eq<bigint> = { equals: (a, b) => a === b, notEquals: (a, b) => a !== b };
export const left = cfg("nope", () => summon<Eq<Set<Money | null>>>().equals(new Set([null]), new Set()) && same([1], [2]), () => true);
export function inside<A>(a: A, E: Eq<A> = implicit()) {
  return cfg("nope", () => same(a, a), () => E.equals(a, a));
}
export const copy: Set<Cart> = summon<Clone<Set<Cart>>>().clone(new Set());
export const [TS2322]wrong: string = same([1], [2]);
export const found = [cfg("nope", same([TS2345][1], 2), 1), summon<Eq<Set<Money>>>().[TS2339]nope, cfg("nope", eqFor(new Set([1n])).[TS2339]nope, 1)];`,
  "an erased value used structurally in a macro": `${USES}import { match } from "@typesugar/std";
import "@typesugar/std/syntax/do";
type Item = { kind: "one"; n: number } | { kind: "many"; ns: number[] };
export const arms = (i: Item): number =>
  match(i).case({ kind: "one", n }).then(total([[TS9230]Cents(n)])).case({ kind: "many", ns }).then(total(ns.map((n) => ({ value: n }))));
export const steps = () => seq: { a << Some(1); b << Some(a + 1); } yield: (total([[TS9230]Cents(b)]));`,
  "what an erased value can be used as": `${USES}export function same(c: Cents, s: Slug, p: Point, o: Option<number>, g: Grams) {
  const wide: [{ value?: number }, object, {}, unknown, any, Partial<Cents>, Readonly<Cents>] = [c, c, c, c, c, c, c];
  const alike: [Cents, Grams, Option<number | string>, Cents | string] = [c, c, o, c];
  const there: [{ length: number }, { x: number; y: number }, { toFixed(n: number): string }] = [s, p, c];
  const read: { value: number } = { value: c.value };
  amount({ value: c.value }); total([{ value: c.value }]); amount(c as Amount); amount({ ...p, value: 1 }); amount({ ...c, value: 1 });
  const id = <T,>(x: T): T => x, own = <T extends Cents>(x: T): number => x.value;
  const all = [id(c), own(c), [c, c].map((x) => x.value), new Set<Cents>([c]), Object.freeze(c), Promise.resolve(c), JSON.stringify(c)];
  const { value } = read, { x, ...rest } = p, joined: Record<string, Cents> = { a: c };
  return [wide, alike, there, value, x, rest.y, all, joined, g.value];
}
export const held = (a: Held<{ size(): number }>, b: Held<unknown>, l: List<number>) => { sized(a); inc(l); return b; };
export const nested = (a: Option<Option<Cents>>): Option<Cents | null> => a.map((x) => x.getOrElse(() => Cents(1)));
export type Slugs = Repo<Slug, { id: Slug }>;
export interface Priced extends Cents { currency: string }
type ValueOf<T extends HasValue<unknown>> = T["value"];
export const three: ValueOf<Cents> = 3;
export declare const declared: Repo<Slug, { id: Slug }>;
// @ts-expect-error
export const expected: Amount = Cents(1);
// @ts-ignore
export const ignored: Amount = Cents(1);
export const round = (p: Readonly<Point>) => p.x;`,
  "types that go another way when members are optional": `${USES}interface Quantity { value: number; unit: string; note?: string }
declare function twice(x: Kilos): Kilos; declare function twice(x: Quantity): Quantity;
type Wire<T> = { [K in keyof T]: T[K] extends { readonly value: infer V } ? { value: V } : T[K] };
declare function toWire<T>(x: T): Wire<T>;
type Swap<T> = T extends Kilos ? Kilos : T;
declare function swap<T>(x: T): Swap<T>;
declare function show(x: { flour: Amount; price: Cents }): void;
declare function pair<T>(x: T, y: T extends Amount ? Cents : Amount): void;
export function f(c: Cents, k: Kilos, priced: { value: number; label: string }) {
  const flour = { value: 2, unit: "kg" }, line = { flour: twice(flour), price: c };
  total([twice(flour)]); total([toWire({ name: "tea", price: c }).price]); amount(swap(priced)); show(line); pair(c, c);
  show({ flour: [TS9230]c, price: c }); total([[TS9230]twice(k)]); amount([TS9230]swap(k));
  const wrong = { flour: c, price: c };
  show([TS9230]wrong);
  every([TS9230]c); listed([[TS9230]c]); tagged\`\${[TS9230]c}\`; every(flour); pairs(c, c);
}
declare function every<T extends Amount>(...xs: T[]): void; declare function listed<T extends Amount[]>(xs: T): void;
declare function tagged<T extends Amount>(s: TemplateStringsArray, ...xs: T[]): void;
declare function pairs<T>(x: T, ...xs: (T extends Amount ? Cents : Amount)[]): void;`,
  "a call after a question mark": `${PEOPLE}export const label1: string | undefined = find("a")?.label();
export const first = (u?: User, o?: Option<User>) => [u?.label(u.name), u?.friend().label().length, o?.map((x) => x.name).getOrElse(() => "-")];
export const list = [find("a"), undefined].map((u) => u?.friend().boss?.label() ?? "none");
export function narrowed(u: User | undefined, o: Option<number> | undefined): string | number {
  if (u?.kind() === "admin") return u.name;
  if (o?.exists((n) => n > 1)) return o.getOrElse(() => 1);
  if (u?.kind() !== undefined) return u.name;
  return [TS18048]u.name;
}
export async function later(u: Promise<User | undefined>) { return (await u)?.label(await "?"); }`,
  "an error in a call after a question mark": `${PEOPLE}export const [TS2322]a: string = find("a")?.label();
export const b = find("a")?.label([TS2345]1);
export const c = find("a")?.label().[TS2339]nope;
export const d = find("a")?.friend().[TS2339]nope;
export const e = (o?: Option<number>) => o?.map((x) => x.[TS2339]nope);
export const f = (o?: Option<number>) => o?.map((x) => x + 1).[TS2339]nope;
export const g = [TS2532]find("a")?.label() < "b";
export const h = (u?: User) => u?.label() + [TS18048]u.name;
export const i = (u?: User) => [TS2367]u?.kind() === "nope";
export const j: (u?: User) => string = (u) => [TS2322]u?.label();
export const k = (o: Option<number> | null) => [TS9233]o?.map((x) => x);
export const l = (u?: User) => u?.label([TS2304]nowhere);`,
  "a brand that nothing reads": `${USES}type Currency = { readonly __currency: string };
declare function largest<C extends Currency>(xs: C[]): C; declare function sort<B extends { __currency: string }>(xs: B[]): B[];
class Book<C extends Currency> { all: C[] = []; }
export const a = [largest([Usd(1), Usd(5)]).value, sort([Usd(2)]), new Book<Usd>()];
export const both: { value: number; __currency: "USD" } = [TS9230]Usd(1);
export const copy = { ...[TS9230]Usd(1) };
export const got = Got(1).value ?? 0;
export const direct = Usd(1).[TS9228]__currency;`,
  "nothing expanded, used structurally": `import { holder } from "./box.js";
export const v: { value: { k: number } } = [TS9230]holder.b;
// @ts-expect-error
export const expected: { value: { k: number } } = holder.b;`,
  "nothing expanded": `import { holder } from "./box.js";
export const { [TS9228]value } = holder.b;`,
  "nothing expanded nor imported from typesugar": `import { holder } from "./box.js";
export const { [TS9228]value } = holder.b;`,
};

/** The cases without `import "typesugar"`. */
const PLAIN = new Set(["nothing expanded nor imported from typesugar"]);

const fileOf = (name: string) => `${name.replace(/\W+/g, "-")}.ts`;
const expected = new Set<string>();
const sources: Record<string, string> = { ...HELPERS };
for (const [name, marked] of Object.entries(CASES)) {
  const lines = `${PLAIN.has(name) ? "" : 'import "typesugar";'}\n${marked}\n`
    .split("\n")
    .map((line, i) => {
      for (;;) {
        const marker = /\[(TS\d+)\]/.exec(line);
        if (!marker) return line;
        expected.add(`${fileOf(name)}(${i + 1},${marker.index + 1}) ${marker[1]}`);
        line = line.replace(marker[0], "");
      }
    });
  sources[fileOf(name)] = lines.join("\n");
}
const sorted = (errors: Iterable<string>) => [...new Set(errors)].sort();

describe.skipIf(!hasBuild)("the errors of erased code", () => {
  let root: string;
  const src = (name: string) => path.join(root, "src", name);

  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-agree-")));
    fs.mkdirSync(path.join(root, ".git"));
    fs.mkdirSync(path.join(root, "src"));
    fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(root, "node_modules"), "dir");
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ type: "module", typesugar: { requiredGuard: "off" } })
    );
    fs.writeFileSync(
      path.join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          strict: true,
          skipLibCheck: true,
          noEmit: true,
          types: [],
        },
        include: ["src"],
      })
    );
    for (const [name, text] of Object.entries(sources)) fs.writeFileSync(src(name), text);
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  /** The same project, with TypeScript 7.1. */
  const with7 = () => {
    const project = path.join(root, "seven");
    if (fs.existsSync(project)) return project;
    linkPackagesWith7(project);
    for (const name of ["src", "package.json", "tsconfig.json"]) {
      fs.cpSync(path.join(root, name), path.join(project, name), { recursive: true });
    }
    return project;
  };

  /** Not spawnSync: a worker that waits for long can't answer vitest, which then fails the run. */
  const check = async (cwd: string, ...args: string[]) => {
    const output = await new Promise<string>((resolve) =>
      execFile(process.execPath, [cliPath, "check", ...args], { cwd }, (_, stdout, stderr) =>
        resolve(stdout + stderr)
      )
    );
    const errors = output.matchAll(/([\w-]+\.ts)(\(\d+,\d+\)): error (TS\d+)/g);
    expect(sorted([...errors].map((m) => `${m[1]}${m[2]} ${m[3]}`)), output).toEqual(
      sorted(expected)
    );
  };

  it("typesugar check --check=expanded", { timeout: 120_000 }, () =>
    check(root, "--check=expanded")
  );

  it("typesugar check in a project with TypeScript 7.1", { timeout: 120_000 }, () =>
    check(with7())
  );

  it.each([
    ["this repo's TypeScript", () => root],
    ["TypeScript 7.1", () => with7()],
  ])("a bundler plugin's strict check, with %s", { timeout: 120_000 }, (_, project) => {
    const src = (name: string) => path.join(project(), "src", name);
    const pipeline = createPipeline(path.join(project(), "tsconfig.json"), { strict: true });
    const at = (name: string, text: ts.SourceFileLike, start: number, code: number) => {
      const { line, character } = ts.getLineAndCharacterOfPosition(text, start);
      return `${name}(${line + 1},${character + 1}) TS${code}`;
    };
    const errors = pipeline
      .strictTypecheck()
      .map((d) => at(path.basename(d.file!.fileName), d.file!, d.start!, d.code));
    // A macro's own errors: the plugin reports those as it transforms each file.
    for (const [name, text] of Object.entries(sources)) {
      const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest);
      for (const d of pipeline.transform(src(name)).diagnostics) {
        if (d.severity === "error") errors.push(at(name, file, d.start, d.code ?? 9999));
      }
    }
    expect(sorted(errors)).toEqual(sorted(expected));
    // The bundler itself gets the erased code.
    const { code, checked } = pipeline.transform(src("optional-chains.ts"));
    expect(code).toContain("h?.o?.b.k;");
    expect(checked?.code).toContain("h?.o?.b.value.k;");
  });

  it("the editor", { timeout: 180_000 }, async () => {
    const server = new TsServer(root, writePluginProbe(root));
    const errors: string[] = [];
    try {
      // One at a time, as a user opens them: later files join the open project.
      for (const name of Object.keys(sources)) {
        server.open(src(name));
        for (const d of await server.semanticDiagnostics(src(name))) {
          if (d.category !== "error") continue;
          errors.push(`${name}(${d.start.line},${d.start.offset}) TS${d.code}`);
        }
      }
    } finally {
      await server.exit();
    }
    expect(sorted(errors)).toEqual(sorted(expected));
  });
});
