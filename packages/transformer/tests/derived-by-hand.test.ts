/**
 * `check` and `build` say of a file that uses a derived value what TypeScript says of one where
 * someone wrote the value by hand (src/strict-check.ts, `checkSource`): also of the code in it that
 * has nothing to do with the value, and of what the macros take out. The errors here are marked by
 * hand; derived-as-written-by-hand.test.ts compares with TypeScript itself.
 *
 * `/*!TS2345*\/` stands right before the place of an error that both must give, and they may give no
 * other. Spawns the BUILT CLI (`pnpm --filter @typesugar/transformer build`).
 */

import { describe, it, expect } from "vitest";
import * as path from "node:path";
import * as ts from "typescript";
import { CLI_TIMEOUT, cliProjects, errorsIn, hasBuild } from "./cli-project.js";
import { marksIn, type ErrorPlace } from "./error-marks.js";

const POINT = `import type { Eq } from "typesugar";
/** @derive(Eq) */
export interface Point { x: number }
`;

const OPERATORS = ["eq", "ord", "semigroup"]
  .map((name) => `import "@typesugar/std/syntax/${name}/ops";\n`)
  .join("");

/** Makes the file one that uses a derived value, and uses it rightly. */
const USE = `import { Point } from "./point.js";
Point.Eq.equals({ x: 1 }, { x: 1 });
`;

const NEWTYPE = `import { newtypeCtor, packExists, type Newtype, unwrap, useExists, wrap } from "@typesugar/type-system";
type Id = Newtype<number, "Id">;
`;

const using = (text: string) => `${USE}${text}`;
const usingNewtype = (text: string) => `${USE}${NEWTYPE}${text}`;
const deriving = (text: string) => `import type { Eq } from "typesugar";\n${text}`;

/** What the source has to say of its declarations. */
const DECLARATIONS = {
  "private.ts": using(`export const /*!TS4094*/K = class { private x = 1; m() { return this.x; } };
`),
  "local.ts": using(`export function /*!TS4060*/f() {
  interface Local { x: number }
  const a: Local = { x: 1 };
  return a;
}
`),
  // The expansion has these on other lines.
  "moved.ts": deriving(`export function /*!TS4060*/g() {
  /** @derive(Eq) */
  interface It { x: number }
  const a: It = { x: 1 };
  return It.Eq.equals(a, a) ? a : a;
}
export const /*!TS4094*/K = class { private x = 1; m() { return this.x; } };
`),
};

/** What a macro doesn't check in the code that it writes. */
const TAKEN_OUT = {
  "wrap.ts": usingNewtype(`wrap<Id>(/*!TS2345*/"s");
export const a = wrap<Id>(/*!TS2345*/"s");
export const e = packExists<{ n: number }>({ /*!TS2322*/n: "s" });
const packed = packExists<{ n: number }>({ n: 1 });
export const /*!TS2322*/r: string = useExists(packed, (v) => v.n);
`),
  "unreachable.ts": using(`import { unreachable } from "typesugar";
export function f(v: "a" | "b"): number {
  switch (v) {
    case "a": return 1;
    default: return unreachable(/*!TS2345*/v);
  }
}
export const extra = (): never => unreachable(undefined as never, /*!TS2554*/2);
`),
};

/** The place of the derived code. */
const PLACES = {
  // An error of an operator's result, which typesugar gives in place of TypeScript's.
  "result.ts": `import type { Eq, Semigroup } from "@typesugar/std";
${OPERATORS}/** @derive(Eq, Semigroup) */
export interface Sum { n: number }
const a: Sum = { n: 1 }, b: Sum = { n: 2 };
Sum.Eq.equals(a, b);
export const n: number = /*!TS2322*/a + b;
`,
  "result-in-namespace.ts": `import type { Eq, Semigroup } from "@typesugar/std";
${OPERATORS}export namespace Shop {
  /** @derive(Eq, Semigroup) */
  export interface Sum { n: number }
}
const a: Shop.Sum = { n: 1 }, b: Shop.Sum = { n: 2 };
Shop.Sum.Eq.equals(a, b);
export const n: number = /*!TS2322*/a + b;
`,
  "one-line.ts":
    deriving(`/** @derive(Eq) */ export interface P { x: number } export const /*!TS2322*/s: string = 1;
P.Eq.equals(/*!TS2345*/1, { x: 1 });
`),
  "no-semicolon.ts": deriving(`/** @derive(Eq) */
export type P = { x: number }
P.Eq.equals({ x: 1 }, { x: 1 })
export const /*!TS2322*/s: string = 1
`),
  "function.ts": deriving(`export function right(): boolean {
  /** @derive(Eq) */
  interface L { x: number }
  return L.Eq.equals({ x: 1 }, { x: 1 });
}
export function wrong(): void {
  /** @derive(Eq) */
  interface L { x: number }
  L.Eq.equals(/*!TS2345*/1, { x: 1 });
}
export function early(): boolean {
  const r = /*!TS2448*//*!TS2454*/L.Eq.equals({ x: 1 }, { x: 1 });
  /** @derive(Eq) */
  interface L { x: number }
  return r;
}
`),
  "namespace.ts": deriving(`export namespace S {
  /** @derive(Eq) */
  export interface Item { x: number }
  /** @derive(Eq) */
  interface Hidden { x: number }
  export const ok = Hidden.Eq.equals({ x: 1 }, { x: 1 });
}
S./*!TS2339*/Hidden;
S.Item.Eq.equals(/*!TS2345*/1, { x: 1 });
`),
  "merged.ts": deriving(`/** @derive(Eq) */
export interface P { x: number }
export interface P { y: string }
export namespace P { export const z = 1; }
P.Eq.equals(/*!TS2345*/{ x: P.z }, { x: 1, y: "a" });
`),
  "default-interface.ts": deriving(`/** @derive(Eq) */
export default interface P { x: number }
`),
  "default-class.ts": deriving(`/** @derive(Eq) */
export default class P { constructor(public x = 1) {} }
`),
  "above-match.ts": deriving(`import { match } from "@typesugar/std";
/** @derive(Eq) */
export interface P { x: number }
P.Eq.equals({ x: 1 }, { x: 1 });
type U = { kind: "aged"; age: number } | { kind: "none" };
const ageOf = (u: U) => match(u).case({ kind: "aged", age }).then(age).case({ kind: "none" }).then(0);
export const right: number = ageOf({ kind: "none" });
// Longer than what the derive makes, so that only the right place is near a pattern's name.
export const numbers: readonly number[] = [${"1, ".repeat(200)}];
export const /*!TS2322*/wrong: string = ageOf({ kind: "none" });
`),
  "default-first.ts": deriving(`/** @derive(Eq) */
export default interface P { x: number }
/** @derive(Eq) */
export interface Q { y: number }
P.Eq.equals(/*!TS2345*/1, { x: 1 });
Q.Eq.equals(/*!TS2345*/1, { y: 1 });
`),
  "class-in-function.ts": deriving(`export function f(): boolean {
  /** @derive(Eq) */
  class L { constructor(public x: number) {} }
  L.Eq.equals(/*!TS2345*/1, new L(1));
  const /*!TS2322*/s: string = new L(1);
  return L.Eq.equals(new L(1), new L(2));
}
`),
  "defaults.ts": `import P from "./default-interface.js";
import Q from "./default-class.js";
P.Eq.equals(/*!TS2345*/1, { x: 1 });
Q.Eq.equals(/*!TS2345*/1, new Q());
`,
  "augmented.ts": POINT,
  "augments.ts": `declare module "./augmented.js" {
  interface Point { y: string }
  namespace Point { const extra: number }
}
export const b = 1;
`,
  "uses-augmented.ts": `import { Point } from "./augmented.js";
import "./augments.js";
Point.Eq.equals({ x: 1, y: "a" }, { x: 1, y: "b" });
Point.Eq.equals(/*!TS2345*/{ x: 1 }, { x: 1, y: "b" });
export const /*!TS2322*/e: string = Point.extra;
`,
};

const DIRECTIVES = {
  "directives.ts": deriving(`/** @derive(Eq) */
/*!TS2578*/// @ts-expect-error
export interface P { x: number }
P.Eq.equals(/*!TS2345*/1, { x: 1 });
// @ts-expect-error
P.Eq.equals(1, { x: 1 });
/*!TS2578*/// @ts-expect-error
P.Eq.equals({ x: 1 }, { x: 1 });
`),
};

/** An error as written that a directive accepts, so that nothing else says that the file has one. */
const DIRECTIVE = {
  "directive.ts": `import { Point } from "./point.js";
/*!TS2578*/// @ts-expect-error
Point.Eq.equals({ x: 1 }, { x: 1 });
`,
};

/** What a derive made reads `Get` from an import that is made too, or from the file's own. */
const IMPORTS = {
  "read.ts": using(`import type { Read } from "@typesugar/sql";
/** @derive(Read) */
export interface User { id: number }
export const /*!TS2322*/a: string = User.Read;
`),
  "own-import.ts": using(`import { type Codec, Get } from "@typesugar/sql";
/** @derive(Codec) */
export interface User { id: number }
export const right: Codec<User> = User.Codec;
export const /*!TS2322*/a: string = User.Codec;
export const /*!TS2322*/b: string = Get.number;
`),
};

const VALUES = `export const P = 1;
export default P;
`;

/** `P`, which derives `Eq`, beside `code`. An error about the derived one is at the type's name. */
const besideType = (code: string, type = "export interface P") =>
  deriving(`/** @derive(Eq) */
${type} { x: number }
${code}
`);

/** Types with a value of their own, which the derived one can't be added to. */
const CLASHES = {
  "own-value.ts": besideType("export const /*!TS2300*/P = 1;", "export interface /*!TS2300*/P"),
  "own-function.ts": besideType("export function P() {}", "export interface /*!TS2434*/P"),
  "own-class.ts": besideType("export class P {}", "export interface /*!TS2434*/P"),
  "own-default.ts": deriving(`export default function /*!TS2652*/P() {}
/** @derive(Eq) */
export interface P { x: number }
`),
  "own-member.ts": besideType(
    "export namespace P { export const /*!TS2451*/Eq = 1; }",
    "export interface /*!TS2451*/P"
  ),
  "own-exported.ts": besideType(
    "export namespace /*!TS2395*/P { export const z = 1; }",
    "interface P"
  ),
  "own-local.ts": besideType(
    "namespace /*!TS2395*/P { export const z = 1; }",
    "export interface P"
  ),
  // Only what the `P` beside it derives, or that of another block of its namespace, is in the way.
  "own-nested.ts": deriving(`import type { Ord } from "typesugar";
export namespace Shop {
  /** @derive(Eq) */
  export interface /*!TS2300*/P { x: number }
  export const /*!TS2300*/P = 1;
}
export namespace Other {
  /** @derive(Ord) */
  export interface P { x: number }
}
`),
  "own-blocks.ts": deriving(`export namespace InBlocks {
  /** @derive(Eq) */
  export interface /*!TS2300*/P { x: number }
}
export namespace InBlocks {
  export const /*!TS2300*/P = 1;
}
`),
  "own-static.ts": deriving(`/** @derive(Eq) */
export class /*!TS2300*/C { x = 1; static /*!TS2300*/Eq = 1; }
`),
  "values.ts": VALUES,
  "imported.ts": `import { /*!TS2440*/P } from "./values.js";
${besideType("console.log(P);", "interface P")}`,
  "imported-default.ts": `import /*!TS2440*/P from "./values.js";
${besideType("console.log(P);", "interface P")}`,
  "imported-module.ts": `import * as /*!TS2440*/P from "./values.js";
${besideType("console.log(P);", "interface P")}`,
};

/** What the source says of two declarations of one name without the derive. */
const NOT_MERGED = {
  "enum.ts": besideType("export enum /*!TS2567*/P { a }", "export interface /*!TS2567*/P"),
  "default-class.ts": deriving(`export default class /*!TS2652*/P { n = 1; }
/** @derive(Eq) */
interface /*!TS2652*/P { x: number }
`),
};

/** Values from further out that a derived one hides. As written, there is no error. */
const HIDDEN = {
  "one.ts": `export const one = 1;
`,
  "hides.ts": deriving(`import { one as Price } from "./one.js";
function Sale(n: number) { return n + 1; }
export namespace Shop {
  /** @derive(Eq) */
  export interface Price { n: number }
  /** @derive(Eq) */
  export interface Sale { n: number }
  export const /*!TS2322*/same: number = Price;
}
export namespace Shop {
  export const /*!TS2322*/other: number = Price;
  export const sold = /*!TS2349*/Sale(3);
}
`),
  "hides-map.ts": deriving(`/** @derive(Eq) */
export interface Map { n: number }
export const made = new /*!TS2351*/Map();
`),
  "extends-map.ts": deriving(`/** @derive(Eq) */
export interface Map { n: number }
export class Sub extends /*!TS2507*/Map {}
`),
  "typeof-map.ts": deriving(`/** @derive(Eq) */
export interface Map { n: number }
export const /*!TS2741*/map: typeof Map = globalThis.Map;
`),
  // Also if nothing else in the file uses a derived value
  "imports-map.ts": `import type { Map } from "./hides-map.js";
export type Own = Map;
export const made = new /*!TS1361*//*!TS2351*/Map();
`,
  "nested-map.ts": deriving(`export namespace A.B {
  /** @derive(Eq) */
  export interface Map { n: number }
  export const made = new /*!TS2351*/Map();
}
`),
};

/** Beside what TypeScript can't read. */
const SYNTAX = {
  "syntax.ts": using(`export const /*!TS2322*/a: string = 1;
export const b = /*!TS1109*/;
`),
};

/** A value that has no type of its name, so that a file which exports it again has no error of its own. */
const VARIANT = {
  "shape.ts": `import type { Destructure } from "@typesugar/std";
/** @derive(Destructure) */
export type Shape = { kind: "Circle"; r: number } | { kind: "Dot" };
`,
  "shape-again.ts": `export { Circle } from "./shape.js";
`,
  "shape-star.ts": `export * from "./shape-again.js";
`,
  "uses-circle.ts": `import { Circle } from "./shape-again.js";
export const /*!TS2322*/a: string = Circle(1);
`,
  "uses-circle-star.ts": `import { Circle } from "./shape-star.js";
export const /*!TS2322*/a: string = Circle(1);
`,
};

/** What is made from a derived value, in a file that uses none. */
const MADE = {
  "makes.ts": `import type { Destructure } from "@typesugar/std";
/** @derive(Destructure) */
export interface V { r: number }
export const made = (r: number) => V(r);
export class Track { points = [V(1)]; }
export type Made = ReturnType<typeof made>;
export default made;
`,
  "again.ts": `export { made as again } from "./makes.js";
`,
  "star.ts": `export * from "./makes.js";
`,
  "uses-made.ts": `import { made } from "./makes.js";
export const /*!TS2322*/a: string = made(1);
`,
  "uses-class.ts": `import { Track } from "./makes.js";
export const /*!TS2322*/a: string = new Track().points[0];
`,
  "uses-type.ts": `import type { Made } from "./makes.js";
export const a: Made = { /*!TS2322*/r: "1" };
`,
  "uses-default.ts": `import first from "./makes.js";
export const /*!TS2322*/a: string = first(1);
`,
  "uses-again.ts": `import { again } from "./again.js";
export const /*!TS2322*/a: string = again(1);
`,
  "uses-star.ts": `import * as all from "./star.js";
export const /*!TS2322*/a: string = all.made(1);
`,
  "uses-import.ts": `export const c = import("./star.js").then((m) => m.made(1)./*!TS2339*/nope);
`,
  // Types with ever more type arguments, for the search for what is made from a derived value.
  "endless.ts": using(`export type List<T> = { value: T; next?: List<T[]> };
export interface Nest<T> { value: T; next?: Nest<T[]> }
export class Tree<T> { constructor(readonly value: T, readonly next?: Tree<T[]>) {} }
export const list = (): List<number> => ({ value: 1 });
export const nest = (): Nest<number> => ({ value: 1 });
export const tree = (): Tree<number> => new Tree(1);
`),
  "uses-endless.ts": `import { list, nest, tree } from "./endless.js";
export const /*!TS2322*/a: string = list().value + nest().value + tree().value;
`,
};

/** Uses of what has a derived value in it, which are no error as written. */
const SILENT = {
  "gives.ts": `import type { Eq } from "typesugar";
/** @derive(Eq) */
export interface P { x: number }
export const one = 1;
export namespace Shop {
  /** @derive(Eq) */
  export interface Item { n: number }
  export const two = 2;
}
/** @derive(Eq) */
export class Base { n = 1; }
`,
  "module.ts": `import * as gives from "./gives.js";
export const all = Object.values(gives).map((v) => v./*!TS2339*/toFixed());
`,
  "namespace.ts": `import { Shop } from "./gives.js";
export const /*!TS2322*/numbers: Record<string, number> = Shop;
export type Name = keyof typeof Shop;
`,
  "import-call.ts": `export const all = import("./gives.js").then((m) => {
  const /*!TS2322*/numbers: Record<string, number> = m.Shop;
  return numbers;
});
`,
  "subclass.ts": `import { Base } from "./gives.js";
export class /*!TS2417*/Sub extends Base { static Eq = 1; }
`,
  "spread.ts": `import { Shop } from "./gives.js";
export const all = { ...Shop };
`,
  "uses-spread.ts": `import type { Name } from "./namespace.js";
import { all } from "./spread.js";
export const right: Name = "Item";
export const same = all.Item.Eq.equals({ n: 1 }, { n: 1 });
export const wrong = all.Item.Eq.equals(/*!TS2345*/1, { n: 1 });
`,
};

/** Exports whose types have a derived value where only the use of the export shows it. */
const TYPES = {
  "types.ts": `import { Point } from "./point.js";
export const isEq = (v: unknown): v is typeof Point.Eq => v === Point.Eq;
export type Only<T extends typeof Point.Eq> = T;
export function made<T = typeof Point.Eq>(v: unknown): T { return v as T; }
export interface Table { [name: string]: typeof Point.Eq }
export function bound(this: typeof Point.Eq): void {}
export namespace Lib { export type E = typeof Point.Eq; }
function pick(v: string): string;
function pick(v: object): number;
function pick(v: unknown): unknown { return typeof v === "string" ? v : 1; }
export const picked = pick(Point);
`,
  "uses-types.ts": `import { bound, isEq, type Lib, made, type Only, picked, type Table } from "./types.js";
export const guarded = (v: unknown) => isEq(v) && v./*!TS2339*/nope;
export type Wrong = Only</*!TS2344*/number>;
export const byDefault = made({})./*!TS2339*/nope;
export const table: Table = { /*!TS2322*/a: 1 };
bound.call(/*!TS2345*/1);
export const /*!TS2322*/e: Lib.E = 1;
export const text = picked./*!TS2339*/toUpperCase();
export const right: string = picked.toFixed();
`,
};

/** What has no value, or none of that name: each use of it is an error. */
const NO_VALUE = {
  "not-derived.ts": `import type { Eq } from "typesugar";
export namespace Shop {
  /** @derive(Eq) */
  export interface Item { n: number }
  export interface Plain { n: number }
}
export const errors = [Shop./*!TS2339*/Plain, Shop.Item./*!TS2339*/Ord, Shop./*!TS2339*/None];
export const none = Shop.Item.Eq./*!TS2339*/none;
declare namespace Declared {
  /** @derive(Eq) */
  export interface Item { n: number }
}
export const declared = [/*!TS2708*/Declared.Item.Eq, /*!TS2708*/Declared.Item];
export namespace Unused { import /*!TS6133*/Item = Shop.Item; export const n = 1; }
`,
  // The default export isn't exported by its name too.
  "money.ts": deriving(`/** @derive(Eq) */
export default interface Inline { x: number }
export const isZero = (a: Inline) => Inline.Eq.equals(a, { x: 0 });
`),
  "default-by-name.ts": `import { /*!TS2614*/Inline } from "./money.js";
export const isSame = Inline.Eq.equals({ x: 1 }, { x: 1 });
`,
  "type-of-namespace.ts": `import type { Shop } from "./not-derived.js";
export default /*!TS1361*/Shop.Item;
export const item: Shop.Item = { n: 1 };
`,
  "star.ts": `export type * from "./plain-derived.js";
`,
  "plain-derived.ts": `import type { Eq } from "typesugar";
import type { Destructure } from "@typesugar/std";
/** @derive(Eq) */
export interface Vec { v: number }
/** @derive(Destructure) */
export interface Point { x: number }
`,
  "by-type-star.ts": `import { Vec } from "./star.js";
import type { Vec as V } from "./plain-derived.js";
export const errors = [/*!TS1362*/Vec.Eq, /*!TS1361*/V.Eq];
export type Fine = [V, typeof V.Eq, typeof V];
`,
  // `import type` gives no value, whatever it is used for.
  "by-type-import.ts": `import type { Vec, Point } from "./plain-derived.js";
export const errors = [{ /*!TS1361*/Vec }, /*!TS1361*/Point(1), [/*!TS1361*/Vec]];
`,
  // Only the types come through the star.
  "module-by-type-star.ts": `import * as star from "./star.js";
export default star./*!TS2339*/Vec;
export const errors = [star./*!TS2339*/Vec.Eq, star./*!TS2339*/Point(1)];
export type Fine = typeof star.Vec.Eq;
`,
  // A library that TypeScript built: its derives made nothing.
  "outside.d.ts": `/** @derive(Eq) */
export interface Outside { n: number }
`,
  "uses-outside.ts": `import type { Eq } from "typesugar";
import { Outside } from "./outside.js";
export const errors: Eq<Outside>[] = [/*!TS2693*/Outside.Eq];
`,
  // An object, not a constructor.
  "no-constructor.ts": `import { Vec } from "./plain-derived.js";
export const errors = [/*!TS2349*/Vec(1), new /*!TS2351*/Vec()];
`,
  // A function that is no class, and one that the namespace doesn't export.
  "no-class.ts": `import type { Destructure } from "@typesugar/std";
import { Point } from "./plain-derived.js";
export namespace Shapes {
  /** @derive(Destructure) */
  type Hidden = { kind: "Circle"; r: number } | { kind: "Dot" };
  export const dot: Hidden = Dot();
}
export const errors = [/*!TS7009*/new Point(1), Shapes./*!TS2339*/Circle(1)];
`,
  // A namespace and a file that don't export the type, with its instance or constructor.
  "hidden.ts": `import type { Eq } from "typesugar";
import type { Destructure } from "@typesugar/std";
export namespace Own {
  /** @derive(Eq) */
  interface Hid { n: number }
  /** @derive(Destructure) */
  interface Dot { x: number }
  export const both: [Hid?, Dot?] = [];
}
/** @derive(Destructure) */
interface Point { x: number }
/** @derive(Destructure) */
type Shape = { kind: "Circle"; r: number } | { kind: "Flat" };
export const both: [Point?, Shape?] = [];
`,
  "not-exported.ts": `import { /*!TS2459*/Circle, Own, /*!TS2459*/Point } from "./hidden.js";
import * as all from "./hidden.js";
export const errors = [Own./*!TS2339*/Hid.Eq, Own./*!TS2339*/Dot(1), Own./*!TS2339*/Hid, Point(1), Circle(1)];
export const more = [all./*!TS2339*/Point(1), all./*!TS2339*/Circle(1), all.Own./*!TS2339*/Hid];
`,
  // The same library as a namespace, a class and a whole module.
  "library.d.ts": `import type { Eq } from "typesugar";
export namespace Lib {
  /** @derive(Eq) */
  export interface Item { n: number }
}
/** @derive(Eq) */
export declare class Box { n: number }
/** @derive(Eq) */
export interface Plain { n: number }
`,
  "uses-library.ts": `import { summon, type Eq } from "typesugar";
import { Box, Lib, Plain } from "./library.js";
import * as all from "./library.js";
import Item = Lib.Item;
export const errors = [/*!TS2708*/Lib.Item.Eq, /*!TS2693*/Item.Eq, Box./*!TS2339*/Eq, all./*!TS2339*/Plain.Eq, { /*!TS2693*/Plain }];
export const instances = [summon<Eq<Plain>>(), summon<Eq<Lib.Item>>(), summon<Eq<Box>>()];
export { Item, Plain };
`,
  // One that comes only as a type, under the name of the one that is a value.
  "both.ts": `export type * from "./plain-derived.js";
export { Pair } from "./pair.js";
`,
  "pair.ts": `import type { Eq } from "typesugar";
/** @derive(Eq) */
export class Pair { constructor(readonly a: number) {} }
`,
  "swapped-names.ts": `import { Pair as Vec, Vec as Pair } from "./both.js";
export const errors = [Vec.Eq, /*!TS1362*/Pair.Eq, new Vec(1)./*!TS2339*/Eq, new Vec(1)./*!TS2339*/b];
`,
};

/** What a file gives to those that don't import it. */
const GLOBAL = {
  "table.ts": `export interface Table { n: number }
`,
  "shares.ts": `import { Point } from "./point.js";
declare global { var shared: typeof Point; }
declare module "./table.js" { interface Table { p: typeof Point.Eq } }
`,
  "uses-shared.ts": `import type { Table } from "./table.js";
export const /*!TS2322*/a: number = shared.Eq;
export const /*!TS2322*/b: Table["p"] = 1;
`,
};

/**
 * The macros have no type for a derived value yet, so they leave these, and each would throw. A mark
 * with a note is of an error that says what to write (`ADVICE`).
 */
const LEFT = {
  "extension.ts": `import type { Show } from "typesugar";
/** @extension */
export function loud(s: string): string { return s + "!"; }
/** @derive(Show) */
export interface P { r: number }
P.Show.show({ r: 1 })./*!TS2339 extension loud*/loud();
`,
  "extension-of-made.ts": `import { made } from "./makes.js";
/** @extension */
export function twice(v: { r: number }): number { return v.r * 2; }
made(1)./*!TS2339 extension twice*/twice();
`,
  // As written, `Price` is the number.
  "extension-of-hidden.ts": `import type { Eq } from "typesugar";
const Price = 1;
/** @extension */
export function keys(v: object): string[] { return Object.keys(v); }
export namespace Shop {
  /** @derive(Eq) */
  export interface Price { n: number }
  export const all = Price./*!TS2339 extension keys*/keys();
}
export const one: number = Price;
`,
  "operator.ts": `import type { Destructure, Numeric } from "@typesugar/std";
import "@typesugar/std/syntax/numeric/ops";
/** @derive(Destructure) */
export interface V { r: number }
const one = {} as Numeric<V>;
/** @impl Numeric<V> */
export const numV: Numeric<V> = { ...one, add: (a: V, b: V): V => ({ r: a.r + b.r }) };
export const s: V = /*!TS2365 operator*/V(1) + V(2);
export const m: V = /*!TS2365 operator*/V(1) * V(2);
export const three: V = /*!TS2365 operator*/V(1) + V(2) + V(3);
export const wrapped: V = (/*!TS2365 operator*/V(1) + V(2)) + V(3);
export const five = /*!TS2362*/V(1) * 5;
`,
  // TypeScript itself lets any two objects be compared.
  "compared.ts": `import type { Destructure, Eq, Ord } from "@typesugar/std";
import "@typesugar/std/syntax/eq/ops";
import "@typesugar/std/syntax/ord/ops";
/** @derive(Eq, Ord, Destructure) */
export interface Version { n: number }
export const sorted = [3, 1, 2].map(Version).sort((a, b) => (/*!TS2365 operator*/a < b ? -1 : 1));
export const same = /*!TS2365 operator*/Version(1) === Version(1);
export const typed = (a: Version, b: Version) => a < b || a === b;
// @ts-ignore
export const ignored = Version(1) < Version(2);
export const own = Version(1) === Version(2); // @ts-no-typesugar operators
const beta: Version & { beta: true } = { n: 1, beta: true };
export const isBeta = /*!TS2365 operator*/Version(1) === beta;
export const madeBeta = (v: Version) => /*!TS2365 operator*/Object.assign(Version(1), { beta: true }) === v;
/** @derive(Eq, Destructure) */
export type Payment = { kind: "Cash"; amount: number } | { kind: "Free" };
// No instance is for the type of one variant.
export const paid = /*!TS2367*/Cash(1) === Free();
`,
  "unchecked.ts": `// @ts-nocheck
import type { Destructure, Ord } from "@typesugar/std";
import "@typesugar/std/syntax/ord/ops";
/** @derive(Ord, Destructure) */
export interface Unchecked { n: number }
export const less = Unchecked(1) < Unchecked(2);
`,
  // Also in a file with no derive of its own.
  "ignored-far.ts": `import { Version } from "./compared.js";
import "@typesugar/std/syntax/ord/ops";
// @ts-expect-error
export const less = Version(1) < Version(2);
`,
  "in-block.ts": `import type { Destructure, Eq, Ord } from "@typesugar/std";
import "@typesugar/std/syntax/eq/ops";
import "@typesugar/std/syntax/ord/ops";
export namespace Shop {
  /** @derive(Eq, Ord, Destructure) */
  export interface Item { price: number }
  export const same = /*!TS2365 operator*/Item(1) === Item(1);
}
export const sorted = [3, 1, 2].map(Shop.Item).sort((a, b) => (/*!TS2365 operator*/a < b ? -1 : 1));
export function isLess(): boolean {
  /** @derive(Ord, Destructure) */
  interface Local { n: number }
  return /*!TS2365 operator*/Local(1) < Local(2);
}
`,
  // The right operand doesn't fit, or two instances do: also an error, and one.
  "unfit.ts": `import type { Destructure, Eq, Ord, Semigroup } from "@typesugar/std";
${OPERATORS}/** @derive(Eq, Ord, Semigroup, Destructure) */
export interface W { n: number }
const all = [1, 2].map(W);
export const five = /*!TS2365*/all[0] + 5;
export const few = all.filter((v) => /*!TS2365*/v < 2);
export const same = /*!TS2367*/W(1) === 5;
export const sum = (w: W) => /*!TS2365 operator*/W(1) === w + w;
export const own = /*!TS2365*/all[0] + all[1]; // @ts-no-typesugar operators
/** @derive(Destructure) */
export interface Two { n: number }
/** @impl Ord<Two> */
export const up: Ord<Two> = { ...({} as Ord<Two>), compare: (a, b) => (a.n < b.n ? -1 : 1) };
/** @impl Ord<Two> */
export const down: Ord<Two> = { ...({} as Ord<Two>), compare: (a, b) => up.compare(b, a) };
export const less = /*!TS2365*/Two(1) < Two(2);
`,
  // As written, `B(2)` fits as an operand of any type, and as an argument of the first overload.
  "of-another.ts": `import type { Destructure, Eq, Ord, Semigroup } from "@typesugar/std";
import { implicit, summon } from "typesugar";
${OPERATORS}/** @derive(Eq, Ord, Semigroup, Destructure) */
export interface A { a: number }
/** @derive(Eq, Ord, Semigroup, Destructure) */
export interface B { b: number }
const a: A = { a: 1 };
const sum = a + A(2);
export const right = [sum + A(3), a < A(2), a === A(1), a.equals(A(1))];
export const plus = a + /*!TS2345*/B(2);
export const less = a < /*!TS2345*/B(2);
export const more = sum + /*!TS2345*/B(3);
export const either = (b: boolean) => a + (/*!TS2345*/b ? A(1) : B(2));
// @ts-expect-error
export const expected = a + B(2);
export const method = a.equals(/*!TS2345*/B(1));
function pick(x: A): A;
function pick(x: B): B;
function pick(x: A | B) { return x; }
export const same = [
  /*!TS2345 operator*/pick(B(1)) === pick(B(2)),
  /*!TS2345 operator*/pick(B(1)) < pick(B(2)),
  (/*!TS2345 operator*/pick(B(1))) !== pick(B(2)),
];
export const joined = /*!TS2345 operator*/pick(B(1)) + pick(B(2));
// @ts-expect-error
export const expectedSame = pick(B(1)) === pick(B(2));
const made = { a: A(1), b: B(1), picked: pick(B(1)) }, b: B = { b: 1 };
export const picked = [
  /*!TS2345 another type*/pick(B(1)).equals(b),
  /*!TS2345 another type*/made.picked.equals(made.b),
  a.equals(/*!TS2345*/b),
  a.equals((/*!TS2345*/made.b)),
];
const isSame = <T>(x: T, y: T, eq: Eq<T> = implicit()) => eq.equals(x, y);
export const given = /*!TS2345 another type*/isSame(pick(B(1)), pick(B(2)));
const ops = { isSame };
export const givenToMember = /*!TS2345 another type*/ops.isSame(pick(B(1)), pick(B(2)));
export const both = [/*!TS2345 another type*/pick(B(1)).equals(b), isSame(a, /*!TS2345*/1)];
export const count: number = /*!TS2322*/a + A(2);
// The first overload's type has no instance, which the macros say.
interface C { c: number }
function take(x: C): C;
function take(x: A): A;
function take(x: A | C) { return x; }
export const none = /*!TS2365 operator*//*!TS9999*/a < take(A(2));
// An argument in an operand is the inner call's.
const x = pick(B(1));
export const inner = summon<Semigroup<typeof x>>().combine(/*!TS2345 another type*/x, x) === /*!TS2345 operator*/x;
`,
  // Two types of one name.
  "of-another-file.ts": `import type { Destructure, Eq } from "@typesugar/std";
import "@typesugar/std/syntax/eq/ops";
import { A as Far } from "./of-another.js";
/** @derive(Eq, Destructure) */
export interface A { n: number }
function pick(x: Far): Far;
function pick(x: A): A;
function pick(x: Far | A) { return x; }
export const same = /*!TS2345 operator*/pick(A(1)) === pick(A(2));
export const right = pick(Far(1)) === pick(Far(2));
`,
  // The same in one file.
  "of-another-block.ts": `import type { Destructure, Eq, Semigroup } from "@typesugar/std";
import { extend } from "typesugar";
import "@typesugar/std/syntax/eq/ops";
import "@typesugar/std/syntax/semigroup/ops";
/** @derive(Eq, Semigroup, Destructure) */
export interface A { a: number }
type Outer = A;
export function inFunction() {
  /** @derive(Eq, Semigroup, Destructure) */
  interface A { b: number }
  function pick(x: Outer): Outer;
  function pick(x: A): A;
  function pick(x: Outer | A) { return x; }
  const a = pick(A(1)), b = pick(A(2));
  return [/*!TS2345 operator*/a === b, /*!TS2345 operator*/a + b, /*!TS2345 another type*/a.equals(b), extend(/*!TS2345 another type*/a).equals(b)];
}
`,
  // Without the type, the macros also don't know that a value can be missing, or that no instance is
  // for it. `missing.ts` in RIGHT is the same with annotations.
  "missing.ts": `import type { Destructure, Eq, Ord, Semigroup } from "@typesugar/std";
${OPERATORS}/** @derive(Eq, Ord, Semigroup, Destructure) */
export interface A { a: number }
const a: A = { a: 1 };
const all = [A(1)];
export const same = [a === /*!TS2345 operator*/all.find((x) => x.a > 5), a !== /*!TS2345 operator*/all.pop()];
export const either = (/*!TS2345 operator*/a.a ? a : null) === all.find((x) => x.a > 5);
function key(x: string): A;
function key(x: A): number;
function key(x: A | string) { return typeof x === "string" ? { a: 1 } : x.a; }
export const keys = [/*!TS2345 operator*/key(A(1)) === key(A(2)), /*!TS2345 operator*/key(A(1)) < key(A(2))];
export const sum: number = /*!TS2345 operator*/key(A(1)) + key(A(2));
`,
  // Only the right overload says so. The code has a test for `?.`, also where the macros see no need.
  "missing-by-overload.ts": `import type { Destructure, Eq } from "@typesugar/std";
import "@typesugar/std/syntax/eq";
import "@typesugar/std/syntax/eq/ops";
/** @derive(Eq, Destructure) */
export interface A { a: number }
function next(x: string): A;
function next(x: A): A | undefined;
function next(x: A | string) { return typeof x === "string" ? { a: 1 } : undefined; }
const a: A = { a: 1 }, maybe = [a].find((x) => x.a > 1);
export const same = [a === /*!TS2345 operator*/next(A(1)), /*!TS2345 operator*/next(A(1)) === a, a.equals(/*!TS2345*/next(A(1)))];
export const optional = [maybe?.equals(/*!TS2345*/next(A(1))), next(A(1))?.equals(a)];
`,
  // Of types whose fields are all optional, TypeScript has other errors.
  "all-optional.ts": `import type { Destructure, Eq } from "@typesugar/std";
import "@typesugar/std/syntax/eq";
import "@typesugar/std/syntax/eq/ops";
/** @derive(Eq, Destructure) */
export interface A { a?: number }
/** @derive(Eq, Destructure) */
export interface B { b?: number }
const b: B = { b: 1 }, a: A = { a: 1 };
function pick(x: A): A;
function pick(x: B): B;
function pick(x: A | B) { return x; }
export const same = [/*!TS2559 operator*/pick(B(1)) === pick(B(2)), /*!TS2559 another type*/pick(B(1)).equals(b), a.equals(/*!TS2559*/B(1))];
export const missing = a.equals(/*!TS2379*/{ a: undefined });
`,
  // TypeScript says of `*` only that it is for numbers.
  "typed-operand.ts": `import type { Destructure } from "@typesugar/std";
/** @typeclass */
export interface Scale<A> {
  /** @op * */
  times(a: A, by: 1 | 2): A;
}
/** @derive(Destructure) */
export interface V { n: number }
/** @impl Scale<V> */
export const scaleV: Scale<V> = { times: (a, by) => ({ n: a.n * by }) };
const v: V = V(1);
export const scaled: V[] = [v * 2, v * /*!TS2345*/3];
`,
  // With the derived code, the call is longer.
  "around-type.ts": `import type { Destructure, Eq } from "@typesugar/std";
import { implicit } from "typesugar";
/** @derive(Eq, Destructure) */
export interface A { a: number }
/** @derive(Eq, Destructure) */
export interface B { b: number }
function pick(x: A): A;
function pick(x: B): B;
function pick(x: A | B) { return x; }
const same = <T>(make: () => number, x: T, y: T, eq: Eq<T> = implicit()) => make() > 0 && eq.equals(x, y);
export const given = /*!TS2345 another type*/same(() => {
  /** @derive(Destructure) */
  interface Local { n: number }
  return Local(1).n;
}, pick(B(1)), pick(B(2)));
`,
  // TypeScript doesn't know these functions, nor for which type the macros called them.
  "given.ts": `import type { Destructure, Eq } from "@typesugar/std";
import "@typesugar/std/syntax/eq";
import { extend, implicit, summon } from "typesugar";
/** @derive(Eq, Destructure) */
export interface A { a: number }
/** @derive(Eq, Destructure) */
export interface B { b: number }
function pick(x: A): A;
function pick(x: B): B;
function pick(x: A | B) { return x; }
export const x = pick(B(1));
function turn(x: string): B;
function turn(x: B): A;
function turn(x: string | B) { return typeof x === "string" ? { b: 1 } : { a: 1 }; }
const y = pick(B(2)), a: A = { a: 1 }, b: B = { b: 1 };
const isSame = <T>(x: T, y: T, eq: Eq<T> = implicit()) => eq.equals(x, y);
const eqOfX = summon<Eq<typeof x>>();
const maybe = [x].find(() => true);
export const extended = [extend(/*!TS2345 another type*/x).equals(y), extend(/*!TS2345 another type*/pick(B(1))).notEquals(y)];
export const optional = [/*!TS2345 another type*/maybe?.equals(y), { maybe: /*!TS2345 another type*/maybe?.equals(y) }];
export const summoned = [summon<Eq<typeof x>>().equals(/*!TS2345 another type*/x, y), eqOfX.equals(/*!TS2345 another type*/x, y)];
export const elements = isSame([/*!TS2741 another type*/x], [y]);
export const tooFew = b./*!TS2554*/equals();
export const tooMany = b.equals(b, /*!TS2554*/b);
export const part = [b.equals({ /*!TS2322*/b: B(1) }), b.equals({ /*!TS2322*/b: "1" })];
export const other = [b.equals({ /*!TS2353*/c: 1 }), b.equals(/*!TS2345*/{}), b.equals(/*!TS2345*/[]), extend(b).equals(/*!TS2345*/a)];
export const turned = b.equals(/*!TS2345*/turn(B(1)));
`,
  // Both have `Sized`'s own methods: a derived instance has its own.
  "given-with-type.ts": `import type { Destructure } from "@typesugar/std";
import * as sugar from "typesugar";
import { extend, implicit, summon } from "typesugar";
/** @typeclass */
export interface Sized<T> { fits(x: T, y: T): boolean; more(x: T): T; readonly none: T }
/** @derive(Destructure) */
export interface A { a: number }
/** @derive(Destructure) */
export interface B { b: number }
/** @impl Sized<A> */
export const sizedA: Sized<A> = { fits: (x, y) => x.a > y.a, more: (x) => x, none: { a: 0 } };
/** @impl Sized<B> */
export const sizedB: Sized<B> = { fits: (x, y) => x.b > y.b, more: (x) => x, none: { b: 0 } };
/** @extension */
export function self<T extends object>(x: T): T { return x; }
function pick(x: A): A;
function pick(x: B): B;
function pick(x: A | B) { return x; }
const x = pick(B(1)), y = pick(B(2)), b: B = { b: 1 };
const fits = <T>(x: T, y: T, of: Sized<T> = implicit()) => of.fits(x, y);
const ofX = summon<Sized<typeof x>>(), held = { ofX }, { fits: fitsX } = ofX;
export const called = [
  summon<Sized<typeof x>>().fits(/*!TS2345 another type*/x, y), sugar.summon<Sized<typeof x>>().fits(/*!TS2345 another type*/x, y),
  ofX.fits(/*!TS2345 another type*/x, y), held["ofX"].fits(/*!TS2345 another type*/x, y), fitsX(/*!TS2345 another type*/x, y), extend(/*!TS2345 another type*/x).fits(y),
  ofX.fits(x./*!TS2345 another type*/self(), y),
];
export const given = [fits(/*!TS2345 another type*/x, y), fits(/*!TS2345 another type*/x || y, y), fits(x, y, /*!TS2345 another type*/ofX), fits(x, y, /*!TS2345 another type*/summon<Sized<typeof x>>())];
export const /*!TS2322 another type*/assigned: Sized<B> = summon<Sized<typeof x>>();
export const all: { of: Sized<B> } = { /*!TS2322 another type*/of: sugar.summon<Sized<typeof x>>() };
export const made = (/*!TS2322 another type*/of: Sized<B> = ofX): Sized<B> => of;
export const /*!TS2322 another type*/alone: Sized<B>["fits"] = fitsX;
export function get(): Sized<B> { /*!TS2322 another type*/return ofX; }
export const none = [ofX.none./*!TS2339 another type*/b, summon<Sized<typeof x>>().none./*!TS2339 another type*/b];
export const from = [ofX["none"]./*!TS2339 another type*/b, ofX.more(ofX.none)./*!TS2339 another type*/b];
export const right = [summon<Sized<B>>().fits(b, b), fits(b, b), fits(b, b, sizedB), extend(b).fits(b), sizedB.none.b];
export { ofX };
`,
  // The macros leave this one as it is.
  "given-far.ts": `import { ofX, type B, type Sized } from "./given-with-type.js";
export const /*!TS2322 another type*/assigned: Sized<B> = ofX;
`,
  // Errors at one place of three files.
  "place-one.ts": `import { W } from "./unfit.js";
import "@typesugar/std/syntax/eq/ops";
export const same = /*!TS2367*/W(1) === 5;
`,
  "place-two.ts": `import { W } from "./unfit.js";
import "@typesugar/std/syntax/eq/ops";
export const same = /*!TS2365 operator*/W(1) === W(5);
`,
  "place-three.ts": `import { x } from "./given.js";
import "@typesugar/std/syntax/eq/ops";
export const same = /*!TS2345 operator*/x === x;
`,
  "unary.ts": `import type { Destructure } from "@typesugar/std";
/** @typeclass */
export interface Neg<A> {
  /** @op - */
  neg(a: A): A;
}
/** @derive(Destructure) */
export interface Sum { n: number }
/** @impl Neg<Sum> */
export const negSum: Neg<Sum> = { neg: (a) => ({ n: -a.n }) };
export const less = [1].map(Sum).map((v) => /*!TS2736 operator*/-v);
export interface Debt { owed: number }
/** @impl Neg<Debt> */
export const negDebt: Neg<Debt> = { neg: (a) => ({ owed: -a.owed }) };
function pick(x: Debt): Debt;
function pick(x: Sum): Sum;
function pick(x: Debt | Sum) { return x; }
export const picked = -/*!TS2345 operator*/pick(Sum(1));
`,
  // These places have no name for the type.
  "far.ts": `import type { Destructure, Eq } from "@typesugar/std";
import "@typesugar/std/syntax/eq/ops";
function typed() {
  /** @derive(Eq) */
  interface Local { n: number }
  const one: Local = { n: 1 };
  return one;
}
export const same = typed() /*!TS9001*/=== typed();
function made() {
  /** @derive(Eq, Destructure) */
  interface Local { n: number }
  return Local(1);
}
export const sameMade = /*!TS2365*/made() === made();
function ofUnion() {
  /** @derive(Eq) */
  type Local = { kind: "a"; n: number } | { kind: "b" };
  return {} as Parameters<typeof Local.Eq.equals>[0];
}
export const sameOfUnion = /*!TS2365*/ofUnion() === ofUnion();
`,
  // An `Option` has no methods at run time.
  "opaque.ts": `import type { Destructure } from "@typesugar/std";
import { Some, type Option } from "@typesugar/fp";
/** @derive(Destructure) */
export interface Holder { held: Option<number> }
export const next = Holder(Some(1)).held./*!TS9228*/map((n: number) => n + 1);
export const typed = (h: Holder) => h.held.map((n) => n + 1);
`,
};

const STORE = `import type { Eq } from "typesugar";
/** @derive(Eq) */
export interface Point { x: number }
export const store = { kinds: [Point], n: 1 };
`;

/** What is made from a derived value, by way of a `.d.ts` of the project. */
const DECLARED = {
  "store.ts": STORE,
  "between.d.ts": `export { store } from "./store.js";
`,
  "uses-store.ts": `import { store } from "./between.js";
store.kinds[0].Eq./*!TS2339*/missing().n;
`,
};
const DECLARED_GLOBALLY = {
  "store.ts": STORE,
  "env.d.ts": `declare global { var store: typeof import("./store.js").store; }
export {};
`,
  "uses-store.ts": `store.kinds[0].Eq./*!TS2339*/missing().n;
`,
};

/** The import of a derived constructor, where nothing says that the source has none. */
const SILENCED = {
  "shape.ts": VARIANT["shape.ts"],
  "barrel.d.ts": `export { Circle } from "./shape.js";
`,
  "by-barrel.ts": `import { Circle } from "./barrel.js";
Circle(/*!TS2345*/"no")./*!TS2339*/nope;
`,
  "ignored.ts": `// @ts-ignore
import { Circle } from "./shape.js";
Circle(/*!TS2345*/"no")./*!TS2339*/nope;
`,
};

/** Gives a class and a namespace that lack a derived value as written, without an error of its own. */
const GIVES = `import type { Eq } from "typesugar";
/** @derive(Eq) */
export class Box { constructor(public size: number) {} }
export namespace Shop {
  /** @derive(Eq) */
  export class Item { constructor(public n: number) {} }
}
export const boxes = [Box] as const;
export const items = () => [Shop] as const;
export const hasEq = (all: readonly { Eq: Eq<Box> }[]): boolean => all.every((c) => !!c.Eq);
`;

/** Right programs, and what each prints. */
const RIGHT: Record<string, { text: string; prints: unknown }> = {
  // TypeScript wants the default export of such a function in a statement of its own.
  "default-function.ts": {
    text: deriving(`export default function Made(x: number): Made { return { x }; }
/** @derive(Eq) */
interface Made { x: number }
console.log(JSON.stringify([Made(1).x, Made.Eq.equals(Made(1), Made(2))]));
`),
    prints: [1, false],
  },
  "newtype.ts": {
    text: usingNewtype(`const a: Id = wrap<Id>(1);
const f = (n: number): Id => wrap<Id>(n);
const list: readonly Id[] = [wrap<Id>(1), f(2)];
const b: Id = newtypeCtor<Id>()(1);
console.log(JSON.stringify([unwrap(a), list, b]));
`),
    prints: [1, [1, 2], 1],
  },
  "assert.ts": {
    text: using(`import { assert } from "@typesugar/testing";
type Read = { ok: true; value: string } | { ok: false; at: number };
const read = (s: string): Read => (s ? { ok: true, value: s } : { ok: false, at: 0 });
const r = read("a");
assert(r.ok && r.value === "a");
const v: { n: number } | null = [{ n: 1 }].find((e) => e.n > 0) ?? null;
assert(v !== null && v.n === 1);
console.log(JSON.stringify([r.ok, v?.n]));
`),
    prints: [true, 1],
  },
  // The expansion has a `number` for `wrap<Id>(1)`.
  "match.ts": {
    text: `import { type Destructure, match } from "@typesugar/std";
import { type Newtype, wrap } from "@typesugar/type-system";
type Id = Newtype<number, "Id">;
/** @derive(Destructure) */
export interface V { id: Id }
const r = match({ kind: "a", n: 2 }).case({ kind: "a", n }).then(n).else(0);
const id: Id = process.argv.length > 9 ? V(wrap<Id>(2)).id : wrap<Id>(1);
console.log(JSON.stringify([r, id]));
`,
    prints: [2, 1],
  },
  // The expansion has an `Either<unknown, number>` for `sum`.
  "lost.ts": {
    text: `import type { Destructure } from "@typesugar/std";
import "@typesugar/std/syntax/do";
import "@typesugar/std/syntax/eq";
import "@typesugar/std/syntax/eq/ops";
import { type Either, Right } from "@typesugar/fp";
import { type Eq, summon } from "typesugar";
/** @impl */
export const eqEither: Eq<Either<string, number>> = {
  equals: (a: Either<string, number>, b: Either<string, number>) => sizeOf(a) === sizeOf(b),
  notEquals: (a: Either<string, number>, b: Either<string, number>) => sizeOf(a) !== sizeOf(b),
};
/** @derive(Eq, Destructure) */
export interface V { n: number }
/** @derive(Eq) */
export interface Pair { e: Either<string, number>; v: V }
function sizeOf(e: Either<string, number>, v?: V) {
  return (e as { right: number }).right + (v?.n ?? 0);
}
const parse = (n: number): Either<string, number> => Right(n);
const sum = seq: { a << parse(V(1).n) } yield: (a + 1);
const both = (p: Pair) => sizeOf(p.e, p.v);
const p = { e: sum, v: V(2) };
class Held { e = sum; constructor(readonly v: V) {} }
const pair: Pair = { e: parse(2), v: { n: 2 } };
/** @typeclass */
interface Keep<T> { keep<U>(it: U, by: T): U }
const keepV: Keep<V> = { keep: (it) => it };
const sizes = [sizeOf(sum), sizeOf(sum, V(1)), both(p), both(new Held(V(5))), sizeOf(keepV.keep(sum, V(1)))];
const typed = { e: pair.e, v: V(2) };
const ofTyped = summon<Eq<typeof typed>>();
function held(by: { s: string }): { e: Either<string, number>; by: { s: string } };
function held(by: V): { e: Either<string, number>; by: V };
function held<T>(by: T) { return { e: parse(2), by }; }
const same = [held(V(1)).e === sum, pair.e === sum, pair.e !== sum, pair.equals(p), pair.equals({ e: sum, v: V(3) }), ofTyped.equals({ e: sum, v: V(2) }, typed)];
console.log(JSON.stringify([sizes, same]));
`,
    prints: [
      [2, 3, 4, 7, 2],
      [true, true, false, true, false, true],
    ],
  },
  // The same, in a call that is an argument, beside another.
  "lost-given.ts": {
    text: `import type { Destructure } from "@typesugar/std";
import "@typesugar/std/syntax/do";
import { type Either, Right } from "@typesugar/fp";
/** @derive(Destructure) */
export interface V { n: number }
const parse = (n: number): Either<string, number> => Right(n);
const next = (n: number) => seq: { a << parse(n) } yield: (a + 1);
const add = (n: number, e: Either<string, number>) => n + (e as { right: number }).right;
const n = V(1).n;
// An argument of an argument is the inner call's.
const widen = (e: Either<string, number>): Either<unknown, number> => e;
const run: any = (e: { right: number }) => e.right;
console.log(JSON.stringify([add(n, next(n)), run(widen(next(n)))]));
`,
    prints: [3, 2],
  },
  // The expansion has the same assignment, which is right for an `@opaque` type.
  "instance.ts": {
    text: using(`import type { Option } from "@typesugar/fp";
interface First<A> { first(list: A[]): Option<A> }
const firstOf = <A>(list: A[]): A | null => list[0] ?? null;
/** @impl First<number> */
const firstNumber: First<number> = {
  first(list) {
    const first: Option<number> = firstOf(list);
    return first;
  },
};
console.log(JSON.stringify(firstNumber.first([1, 2])));
`),
    prints: 1,
  },
  "class-of-another.ts": {
    text: `import { boxes, hasEq, items } from "./gives.js";
const [Box] = boxes;
console.log(JSON.stringify([
  boxes[0].Eq.equals(new Box(1), new Box(1)),
  items()[0].Item.Eq.equals({ n: 1 }, { n: 2 }),
  hasEq(boxes),
]));
`,
    prints: [true, false, true],
  },
  "own-class.ts": {
    text: deriving(`/** @derive(Eq) */
class P {
  constructor(public x: number) {}
  static isSame(a: P, b: P): boolean { return this.Eq.equals(a, b); }
}
console.log(JSON.stringify([P.isSame(new P(1), new P(1)), P.isSame(new P(1), new P(2))]));
`),
    prints: [true, false],
  },
  // The static members of a subclass must fit those of its base.
  "subclass.ts": {
    text: `import type { Eq } from "typesugar";
import { Animal } from "./animal.js";
/** @derive(Eq) */
class Dog extends Animal { constructor(x: number, public y: number) { super(x); } }
/** @derive(Eq) */
class Cat extends Animal {}
const all: (typeof Animal)[] = [Animal, Cat];
console.log(JSON.stringify([Dog.Eq.equals(new Dog(1, 2), new Dog(1, 3)), all.length]));
`,
    prints: [false, 2],
  },
  "private-field.ts": {
    text: deriving(`/** @derive(Eq) */
export class P { constructor(private x: number) {} get() { return this.x; } }
console.log(JSON.stringify([P.Eq.equals(new P(1), new P(1)), P.Eq.equals(new P(1), new P(2))]));
`),
    prints: [true, false],
  },
  "hidden.ts": {
    text: deriving(`const Item = 5;
namespace Shop {
  /** @derive(Eq) */
  export interface Item { n: number }
  export const same = Item;
}
namespace Shop {
  export const other = Item;
}
console.log(JSON.stringify([Item, Shop.same === Shop.Item, Shop.other === Shop.Item]));
`),
    prints: [5, true, true],
  },
  // An operator finds the instance of a type in a block, and names it as its place can.
  "operator-in-block.ts": {
    text: `import type { Eq, Ord, Semigroup } from "@typesugar/std";
${OPERATORS}export const above = () => a < b;
export namespace Shop {
  /** @derive(Eq, Ord, Semigroup) */
  export interface Item { price: number }
  export const isSame = (Shop: Item, other: Item) => Shop === other;
}
export namespace Till {
  /** @derive(Eq) */
  interface Coin { cents: number }
  const one: Coin = { cents: 5 }, other: Coin = { cents: 5 };
  export const same = one === other;
}
/** @derive(Eq) */
interface Item { name: string }
const a: Shop.Item = { price: 1 }, b: Shop.Item = { price: 2 }, c: Item = { name: "c" }, d: Item = { name: "c" };
function inFunction(): boolean[] {
  /** @derive(Eq) */
  type Pay = { kind: "card"; no: number } | { kind: "cash" };
  const card: Pay = { kind: "card", no: 1 }, cash: Pay = { kind: "cash" };
  return [card === cash, card !== cash];
}
function withPayBelow(): boolean {
  const same = (one: Pay, other: Pay) => one === other;
  /** @derive(Eq) */
  interface Pay { cents: number }
  return same({ cents: 5 }, { cents: 5 });
}
const inOwn = [Shop.isSame(a, { ...a }), Till.same];
console.log(JSON.stringify([a === b, above(), a + b, c === d, inFunction(), withPayBelow(), inOwn]));
`,
    prints: [false, true, { price: 3 }, true, [false, true], true, [true, true]],
  },
  "unary.ts": {
    text: `/** @typeclass */
export interface Neg<A> {
  /** @op - */
  neg(a: A): A;
}
interface Sum { n: number }
/** @impl Neg<Sum> */
const negSum: Neg<Sum> = {
  neg: (a) => {
    const n = -a.n;
    return { n };
  },
};
const less = (negSum: number, sum: Sum) => [negSum, -sum];
console.log(JSON.stringify(less(1, { n: 2 })));
`,
    prints: [1, { n: -2 }],
  },
  // No typeclass has an instance for `C`, and a `number` has JavaScript's own.
  "own-operators.ts": {
    text: `import type { Destructure, Eq } from "@typesugar/std";
import "@typesugar/std/syntax/eq/ops";
/** @impl Eq<number> */
export const parity: Eq<number> = { equals: (a, b) => a % 2 === b % 2, notEquals: (a, b) => a % 2 !== b % 2 };
/** @derive(Destructure) */
export interface C { n: number }
const c = C(1);
console.log(JSON.stringify([c === c, c === C(1), c.n === 1, 3 === c.n]));
`,
    prints: [true, false, true, false],
  },
  // As the advice on `V(1) + V(2)` says.
  "operator-annotated.ts": {
    text: LEFT["operator.ts"].replace(
      /^export const s[^]*$/m,
      "const a: V = V(1), b: V = V(2);\nconsole.log(JSON.stringify(a + b));"
    ),
    prints: { r: 3 },
  },
  // TypeScript has `Circle` for `shape` after such an assignment, and the macros have `Shape`.
  "narrowed.ts": {
    text: `import type { Destructure, Eq } from "@typesugar/std";
import { summon } from "typesugar";
import "@typesugar/std/syntax/eq/ops";
/** @derive(Eq, Destructure) */
export interface Circle { kind: "circle"; r: number }
/** @derive(Eq, Destructure) */
export interface Square { kind: "square"; w: number }
/** @derive(Eq) */
export type Shape = Circle | Square;
const shape: Shape = Circle("circle", 1), same: Shape = Circle("circle", 1);
let other: Shape;
other = Square("square", 1);
const isSame = (a: Shape, b: Shape) => a === b;
const isShape = (a: Shape) => [shape === a, a === shape, shape !== a];
class Last {
  constructor(private last: Shape, private now: Shape = last) {}
  isRepeated(): boolean { this.now = Circle("circle", 1); return this.now === this.last; }
}
const ofShape: Eq<typeof shape> = summon<Eq<typeof shape>>();
const all = [shape === same, shape !== same, other === other, isSame(shape, other)];
all.push(...isShape(same), ...isShape(other), new Last(shape).isRepeated(), new Last(other).isRepeated());
console.log(JSON.stringify([...all, ofShape.equals(shape, same)]));
`,
    prints: [true, false, true, false, true, true, false, false, false, true, true, false, true],
  },
  "missing.ts": {
    text:
      LEFT["missing.ts"]
        .replaceAll("A(1)", "a")
        .replaceAll("A(2)", "b")
        .replace("const all", "const b: A = { a: 2 };\nconst all")
        .replace(/^export const either.*$/m, "") +
      "console.log(JSON.stringify([same, keys, sum]));\n",
    prints: [[false, false], [false, true], 3],
  },
  "made.ts": {
    text: `import { made, Track } from "./makes.js";
console.log(JSON.stringify([made(1), new Track().points.length]));
`,
    prints: [{ r: 1 }, 1],
  },
};

/** As `errorsIn` gives those of the output. */
const placeOf = (file: string, { code, line, column }: ErrorPlace) =>
  `${file}(${line},${column}) TS${code}`;

const marked = (files: Record<string, string>): string[] =>
  Object.entries(files)
    .flatMap(([file, text]) => marksIn(text).map((mark) => placeOf(file, mark)))
    .sort();

/** What an error says of a call or an operator without a type. The note of its mark is what is in brackets. */
const ADVICE = [
  /couldn't call the right instance's method for this (operator): .* a type annotation, or .*\.$/m,
  /didn't call the (extension) '(\w+)' here: .* Call it as a function, or .* a type annotation\.$/m,
  /took the instance of (another type) here: .* a type annotation, or .*\.$/m,
];

/** The place of each error with such advice, and its note. */
const advised = (output: string): string[] =>
  [...output.matchAll(/^.*?([\w-]+\.ts\(\d+,\d+\)): error (TS\d+).*((?:\n {2}.*)*)/gm)]
    .flatMap(([, place, code, more]) =>
      ADVICE.flatMap((advice) => {
        const said = advice.exec(more);
        return said ? [`${place} ${code} ${said.slice(1).join(" ")}`] : [];
      })
    )
    .sort();

describe.skipIf(!hasBuild)("a file that uses a derived value", { timeout: CLI_TIMEOUT }, () => {
  const project = cliProjects();

  async function expectMarked(name: string, files: Record<string, string>, options: object = {}) {
    const texts = { "point.ts": POINT, ...files };
    const { cli } = project(name, texts, { options: { declaration: true, ...options } });
    const [check, build] = [await cli("check"), await cli("build")];
    expect(errorsIn(check.output), check.output).toEqual(marked(texts));
    expect(errorsIn(build.output), build.output).toEqual(marked(texts));
    return check.output;
  }

  it.each(
    Object.entries({
      DECLARATIONS,
      TAKEN_OUT,
      PLACES,
      DIRECTIVES,
      DIRECTIVE,
      IMPORTS,
      CLASHES,
      NOT_MERGED,
      HIDDEN,
      SYNTAX,
      VARIANT,
      MADE,
      DECLARED,
      DECLARED_GLOBALLY,
      SILENCED,
      SILENT,
      TYPES,
      GLOBAL,
    })
  )("has the errors that it has with the value written by hand: %s", (name, files) =>
    expectMarked(name, files)
  );

  it("has an error where the macros left a call or an operator for want of a type", async () => {
    const files = { "makes.ts": MADE["makes.ts"], ...LEFT };
    const output = await expectMarked("left", files, { exactOptionalPropertyTypes: true });
    const noted = Object.entries(files).flatMap(([file, text]) =>
      marksIn(text).flatMap((mark) => (mark.note ? [`${placeOf(file, mark)} ${mark.note}`] : []))
    );
    expect(advised(output)).toEqual(noted.sort());
    expect(output).toContain(`Operator '+' cannot be applied to types 'W' and 'number'.`);
    expect(output).toContain(`Operator '-' cannot be applied to type 'Sum'.`);
    expect(output).toContain(`Operator '===' cannot be applied to types 'W' and 'W'.`);
    expect(output).toContain(
      `Operator '===' cannot be applied to types 'Version' and 'Version & { beta: true; }'.`
    );
  });

  it("is told why a value can't have the name of a type that derives", async () => {
    // An error that is there without the derive.
    const plain = deriving(`/** @derive(Eq) */
export type Twice = { n: 1 };
export type Twice = { n: 2 };
`);
    const { cli } = project("clash", { ...CLASHES, "point.ts": POINT, "plain.ts": plain });
    const { output } = await cli("check");
    const told = [...output.matchAll(/([\w-]+\.ts)\(.*error .*\n {2}= help: (.*)$/gm)];
    const { "values.ts": _, ...clashing } = CLASHES;
    const files = told.map(([, file]) => file);
    expect(new Set(files), output).toEqual(new Set(Object.keys(clashing)));
    // In both blocks of the namespace.
    expect(files.filter((file) => file === "own-blocks.ts")).toHaveLength(2);
    const why = (name: string) =>
      `\`@derive(Eq)\` makes a \`namespace ${name}\` for what it derives, and TypeScript can't ` +
      `merge it with the other declaration.`;
    expect(new Set(told.map(([, , text]) => text))).toEqual(new Set([why("C"), why("P")]));
  });

  it("with `isolatedDeclarations`, has the errors of what is written, and none of the value's", () =>
    expectMarked(
      "isolated",
      {
        "variable.ts": using(`const n = [1];
export const /*!TS9010*/a = n.length;
`),
        "function.ts": using(`export function /*!TS9007*/f() { return [1].length; }
`),
      },
      { isolatedDeclarations: true }
    ));

  it("has an error where a derive makes no value, or none that gets there", () =>
    expectMarked("no-value", NO_VALUE, { noUnusedLocals: true }));

  it("with `noUnusedLocals`, has none for an import that only a macro's code reads", () =>
    expectMarked(
      "unused",
      {
        "mine.ts": `import type { Show } from "typesugar";
export interface Mine { n: number }
/** @impl Show<Mine> */
export const showMine: Show<Mine> = { show: (m) => String(m.n) };
export const other = 1;
`,
        "calls.ts": using(`import { type Show, summon } from "typesugar";
import { type Mine, /*!TS6133*/other, showMine } from "./mine.js";
const m: Mine = { n: 1 };
console.log(summon<Show<Mine>>().show(m));
`),
        // `Eq` is the number there, for a value.
        "nearer.ts": `import type { Eq } from "typesugar";
export function same(Eq: number): boolean {
  /** @derive(Eq) */
  interface A { x: number }
  return A.Eq.equals({ x: Eq }, { x: 1 });
}
`,
        // Only the expansion doesn't use `N`, so the directive has no error.
        "read.ts": using(`import { type Eq, summon } from "typesugar";
/*!TS2578*/// @ts-expect-error
type N = number;
export const same = summon<Eq<N>>().equals(1, 2);
`),
      },
      { noUnusedLocals: true }
    ));

  it("has none in JavaScript that TypeScript doesn't check", () =>
    expectMarked(
      "javascript",
      {
        "version.ts": `import type { Destructure, Eq } from "@typesugar/std";
/** @derive(Eq, Destructure) */
export interface Version { n: number }
`,
        "same.js": `import { Version } from "./version.js";
${OPERATORS}export const same = Version(1) === Version(1);
`,
        "checked.js": `// @ts-check
import { Version } from "./version.js";
${OPERATORS}export const same = /*!TS2365*/Version(1) === Version(1);
`,
      },
      { allowJs: true }
    ));

  it("has all errors of a place, of what TypeScript can't read too", async () => {
    const files = { "main.js": `${USE}interface /*!TS6196*//*!TS8006*/Z {}\n` };
    await expectMarked("script", files, { allowJs: true, checkJs: true, noUnusedLocals: true });
  });

  it("has the errors of its declarations, with `composite` too", () =>
    expectMarked("composite", DECLARATIONS, { declaration: undefined, composite: true }));

  it("gives the end of an error and what it is related to as they are in the source", async () => {
    const text = deriving(`/** @derive(Eq) */
export interface P { x: number }
export interface Q { y: number }
export const q: Q = { y: "a" };
export const eq = P.Eq.equal;
export function f(): number {
  return 1;
  /** @derive(Eq) */
  class L { x = 1 }
  f();
}
`);
    const options = { options: { allowUnreachableCode: false } };
    const { cli } = project("json", { "main.ts": text }, options);
    const { diagnostics } = JSON.parse((await cli("check", "--json")).stdout);
    type Place = { start: { offset: number }; end: { offset: number } };
    type Said = Place & { code: string; severity: string; related: Place[] };
    const from = ({ start, end }: Place) => text.slice(start.offset, end.offset);
    const said = (diagnostics as Said[])
      .filter((d) => d.severity === "error")
      .map((d) => [d.code, from(d), ...d.related.map(from)]);
    expect(said).toEqual([
      ["TS2322", "y", "y"],
      ["TS2551", "equal", "P"],
      ["TS7027", "class L { x = 1 }\n  f();"],
    ]);
  });

  // Its static members must fit those of its base: `Sub.Eq` takes two of `Sub`, and `Base.Eq` of `Base`.
  it("can have a class that derives all that its base does, in its declarations too", async () => {
    const all = "Eq, Ord, Show, Hash, Clone, Debug, Json, Default, TypeGuard, Semigroup, Monoid";
    const text = `import type { ${all} } from "typesugar";
/** @derive(${all}) */
export class Base { constructor(public x: number) {} }
/** @derive(${all}) */
export class Sub extends Base { constructor(x: number, public s: string) { super(x); } }
/** @derive(Eq, Clone) */
export class Node { constructor(public x: number, public next?: Node) {} }
/** @derive(Eq, Clone) */
export class Leaf extends Node { constructor(x: number, public last?: Leaf) { super(x); } }
const [a, b] = [new Sub(1, "a"), new Sub(1, "b")];
const same = Sub.Eq.equals(a, b), first = [b, a].sort(Sub.Ord.compare)[0];
console.log(JSON.stringify([same, first, Sub.Monoid.combine(a, b), Sub.Clone.clone(a) instanceof Sub]));
`;
    const options = { declaration: true, skipLibCheck: false };
    const { cli, dir, run } = project("classes", { "main.ts": text }, { options });
    for (const command of [["check"], ["check", "--strict"], ["build"]]) {
      const { output } = await cli(...command);
      expect(errorsIn(output), output).toEqual([]);
    }
    expect(run("main.js")).toEqual([false, { x: 1, s: "a" }, { x: 2, s: "ab" }, true]);
    const declarations = path.join(dir, "out", "main.d.ts");
    const read = ts.createProgram([declarations], {
      module: ts.ModuleKind.NodeNext,
      target: ts.ScriptTarget.ES2022,
      strict: true,
      types: [],
    });
    const wrong = ts.getPreEmitDiagnostics(read).filter((d) => d.file?.fileName === declarations);
    expect(wrong.map((d) => ts.flattenDiagnosticMessageText(d.messageText, " "))).toEqual([]);
  });

  it("is right, and runs", async () => {
    const texts: Record<string, string> = {
      "point.ts": POINT,
      "makes.ts": MADE["makes.ts"],
      "gives.ts": GIVES,
      "animal.ts": deriving(`/** @derive(Eq) */
export class Animal { constructor(public x: number) {} }
`),
    };
    for (const [file, { text }] of Object.entries(RIGHT)) texts[file] = text;
    const { cli, run } = project("right", texts);
    const build = await cli("build");
    expect(build.failed, build.output).toBe(false);
    for (const [file, { prints }] of Object.entries(RIGHT)) {
      expect(run(file.replace(/ts$/, "js")), file).toEqual(prints);
    }
  });
});
