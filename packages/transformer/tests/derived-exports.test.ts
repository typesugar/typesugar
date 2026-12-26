/**
 * A type that a derive makes a value, where TypeScript has only a type in the
 * source: as the default export of a file, and in a namespace.
 *
 * TypeScript leaves an `export default` of a type out of the JavaScript, and a
 * namespace that holds only types. Outside its namespace, the instance of
 * `Shop.Item` is `Shop.Item.Eq` and not `Item.Eq`.
 *
 * Spawns the BUILT CLI (`pnpm --filter @typesugar/transformer build`), and runs
 * what it built.
 */

import { describe, it, expect, afterAll } from "vitest";
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import * as ts from "typescript";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(pkgRoot, "..", "..");
const cliPath = path.join(pkgRoot, "dist", "cli.js");

const DEFAULTS: Record<string, string> = {
  // The export is above what it exports.
  "early.ts": `import type { Eq } from "typesugar";
export default Early;
/** @derive(Eq) */
interface Early { x: number }
`,
  "inline.ts": `import type { Eq, Show } from "typesugar";
/** @derive(Eq, Show) */
export default interface Inline { x: number }
export const zero: Inline = { x: 0 };
export const isZero = (a: Inline) => Inline.Eq.equals(a, zero);
`,
  "pair.ts": `import type { Eq } from "typesugar";
/** @derive(Eq) */
export default class Pair {
  constructor(readonly a: number) {}
  next() { return new Pair(this.a + 1); }
}
export const one = new Pair(1);
export const isOne = (p: Pair) => Pair.Eq.equals(p, one);
`,
  "shape.ts": `import type { Eq } from "typesugar";
/** @derive(Eq) */
type Shape = { kind: "a"; n: number } | { kind: "b"; s: string };
export default Shape;
`,
  "money.ts": `import type { Eq } from "typesugar";
export default interface Money { cents: number }
/** @impl Eq<Money> */
export const eqMoney: Eq<Money> = {
  equals: (a, b) => a.cents % 100 === b.cents % 100,
  notEquals: (a, b) => a.cents % 100 !== b.cents % 100,
};
`,
  "apart.ts": `import type { Eq } from "typesugar";
/** @derive(Eq) */
interface Vec { v: number }
export { Vec, Vec as Vector };
`,
  "again.ts": `import Early from "./early.js";
export default Early;
`,
  "again2.ts": `export { default, default as Named } from "./inline.js";
`,
  // A file that has only the types, and gets to the companions by itself.
  "far.ts": `import { summon, type Eq } from "typesugar";
import type Inline from "./inline.js";
export interface Holder { inline: Inline }
export const same = (a: Holder["inline"][], b: Holder["inline"][]) => summon<Eq<Holder["inline"][]>>().equals(a, b);
`,
  "main.ts": `import { summon, type Eq } from "typesugar";
import Early from "./early.js";
import Pair, { one, isOne } from "./pair.js";
import Inline, { zero, isZero } from "./inline.js";
import Shape from "./shape.js";
import type Money from "./money.js";
import Again from "./again.js";
import Again2, { Named } from "./again2.js";
import { Vec, Vector } from "./apart.js";
import { same } from "./far.js";
import * as inline from "./inline.js";
const e: Early = { x: 1 };
const s: Shape = { kind: "a", n: 1 };
const v: Vec = { v: 1 };
console.log(JSON.stringify({
  early: [Early.Eq.equals(e, { x: 1 }), summon<Eq<Early>>().equals(e, { x: 2 }), Again.Eq.equals(e, { x: 2 })],
  pair: [Pair.Eq.equals(one, new Pair(1)), summon<Eq<Pair>>().equals(one, one.next()), isOne(one.next())],
  inline: [Inline.Show.show(zero), summon<Eq<Inline>>().equals(zero, { x: 0 }), isZero({ x: 1 })],
  again: [Again2.Eq.equals(zero, { x: 1 }), Named.Eq.equals(zero, { x: 0 })],
  shape: [Shape.Eq.equals(s, s), summon<Eq<Shape>>().equals(s, { kind: "b", s: "" })],
  money: [summon<Eq<Money>>().equals({ cents: 1 }, { cents: 101 })],
  apart: [Vec.Eq.equals(v, v), Vector.Eq.equals(v, { v: 2 })],
  far: [same([zero], [{ x: 0 }]), same([zero], [{ x: 1 }])],
  exports: Object.keys(inline).filter((k) => !k.startsWith("__") && k !== "module.exports").sort(),
}));
`,
};
const DEFAULTS_SAY = {
  early: [true, false, false],
  pair: [true, false, false],
  inline: ["Inline(x = 0)", true, false],
  again: [false, true],
  shape: [true, false],
  money: [true],
  apart: [true, false],
  far: [true, false],
  exports: ["default", "isZero", "zero"],
};

const NAMESPACES: Record<string, string> = {
  "shop.ts": `import { summon, type Eq, type Clone } from "typesugar";
/** @derive(Eq) */
export interface First { deep: Shop.Back.Deep; all: Set<Shop.Back.Deep> }
/** It holds only types. */
export namespace Shop {
  /** @derive(Eq, Clone) */
  export interface Item { n: number }
  /** @derive(Eq) */
  interface Price { mine: number }
  /** @derive(Eq) */
  export interface Mine { price: Price }
  namespace Own {
    /** @derive(Eq) */
    export interface Price { own: number }
  }
  /** @derive(Eq) */
  export interface Owns { own: Own.Price }
}
/** @derive(Eq) */
export interface Price { p: number }
export namespace Shop.Back {
  /** @derive(Eq) */
  export interface Deep { d: number }
  /** @derive(Eq) */
  export class Box { constructor(readonly b: number) {} }
  /** @derive(Eq) */
  export interface Beside { deep: Deep; item: Item; box: Shop.Back.Box }
  export const same = (a: Deep, b: Deep) => summon<Eq<Deep>>().equals(a, b) && Deep.Eq.equals(a, b);
}
/** Another block of it, which reads the first one's types by their own names. */
export namespace Shop {
  /** @derive(Eq) */
  export interface Sale { item: Item; Shop?: number; price?: Price; deep?: Set<Back.Deep> }
  export const eqItem = (Shop: number) => Item.Eq.equals({ n: 1 }, { n: Shop });
  export const eqShadowed = (Item: number) => summon<Eq<Item>>().equals({ n: 1 }, { n: Item });
  // Another \`Own\` than that of the first block, which doesn't export it.
  namespace Own {
    /** @derive(Eq) */
    export interface Use { price: Price }
  }
  /** @derive(Eq) */
  export interface Uses { use: Own.Use }
}
/** Namespaces with nothing but another one in them. */
export namespace Nest {
  export namespace In {
    /** @derive(Eq) */
    export interface Leaf { l: number }
  }
}
export namespace Dot.Ted {
  /** @derive(Eq) */
  export interface Leaf { l: number }
}
namespace Hidden {
  /** @derive(Eq) */
  export interface Item { h: number }
}
/** @derive(Eq, Clone) */
export interface Cart { item: Shop.Item; more: Shop.Item[] }
/** Two types \`Item\`, each with its own instance. */
export namespace Other {
  /** @derive(Eq) */
  export interface Item { n: number; note?: string }
  /** @derive(Eq) */
  export interface Both { mine: Set<Item>; shops: Set<Shop.Item>; hidden: Set<Hidden.Item> }
}
export const both = (mine: number, shop: number, hidden: number): Other.Both => ({
  mine: new Set([{ n: mine }]),
  shops: new Set([{ n: shop }]),
  hidden: new Set([{ h: hidden }]),
});
`,
  "deal.ts": `import { Shop } from "./shop.js";
export default Shop.Item;
`,
  "far.ts": `import { summon, type Eq } from "typesugar";
import type { Shop } from "./shop.js";
/** @derive(Eq) */
export interface Basket { item: Shop.Item; deep: Set<Shop.Back.Deep> }
export const same = (a: Shop.Item, b: Shop.Item) => summon<Eq<Shop.Item[]>>().equals([a], [b]);
`,
  // `Shop` is imported only for the alias.
  "alias.ts": `import { Shop } from "./shop.js";
import Item = Shop.Item;
export const isOne = (item: Item) => Item.Eq.equals(item, { n: 1 });
`,
  "main.ts": `import { summon, type Eq } from "typesugar";
import { isOne } from "./alias.js";
import { Basket, same } from "./far.js";
import { First, Shop, Cart, Dot, Nest, Other, both } from "./shop.js";
import * as all from "./shop.js";
import Deal from "./deal.js";
import Item = Shop.Item;
const cart = (n: number): Cart => ({ item: { n }, more: [{ n }] });
const first = (d: number): First => ({ deep: { d }, all: new Set([{ d }]) });
const beside = (d: number): Shop.Back.Beside => ({ deep: { d }, item: { n: d }, box: new Shop.Back.Box(d) });
const eq: typeof Shop.Item.Eq = Shop.Item.Eq;
const basket = (n: number, d: number): Basket => ({ item: { n }, deep: new Set([{ d }]) });
const sale = (n: number, d = 1): Shop.Sale => ({ item: { n }, price: { p: n }, deep: new Set([{ d }]) });
console.log(JSON.stringify({
  cart: [Cart.Eq.equals(cart(1), cart(1)), Cart.Eq.equals(cart(1), cart(2)), Cart.Clone.clone(cart(1))],
  first: [First.Eq.equals(first(1), first(1)), First.Eq.equals(first(1), first(2))],
  beside: [Shop.Back.Beside.Eq.equals(beside(1), beside(1)), Shop.Back.Beside.Eq.equals(beside(1), beside(2))],
  both: [
    Other.Both.Eq.equals(both(1, 1, 1), both(1, 1, 1)),
    Other.Both.Eq.equals(both(1, 1, 1), both(2, 1, 1)),
    Other.Both.Eq.equals(both(1, 1, 1), both(1, 2, 1)),
    Other.Both.Eq.equals(both(1, 1, 1), both(1, 1, 2)),
  ],
  far: [Basket.Eq.equals(basket(1, 1), basket(1, 1)), Basket.Eq.equals(basket(1, 1), basket(1, 2)), same({ n: 1 }, { n: 1 })],
  sale: [Shop.Sale.Eq.equals(sale(1), sale(1)), Shop.Sale.Eq.equals(sale(1), sale(2)), Shop.Sale.Eq.equals(sale(1), sale(1, 2))],
  shadowed: [Shop.eqItem(1), Shop.eqShadowed(1), Shop.eqShadowed(2)],
  own: [Shop.Owns.Eq.equals({ own: { own: 1 } }, { own: { own: 1 } }), Shop.Uses.Eq.equals({ use: { price: { p: 1 } } }, { use: { price: { p: 2 } } })],
  nested: [Nest.In.Leaf.Eq.equals({ l: 1 }, { l: 2 }), Dot.Ted.Leaf.Eq.equals({ l: 1 }, { l: 1 })],
  alias: [isOne({ n: 1 }), isOne({ n: 2 })],
  names: [eq.equals({ n: 1 }, { n: 1 }), Item.Eq.equals({ n: 1 }, { n: 2 }), all.Shop.Back.Deep.Eq.equals({ d: 1 }, { d: 1 })],
  same: [Shop.Back.same({ d: 1 }, { d: 1 }), Deal.Eq.equals({ n: 1 }, { n: 1 }), summon<Eq<Deal>>().equals({ n: 1 }, { n: 2 })],
}));
`,
};
const NAMESPACES_SAY = {
  cart: [true, false, { item: { n: 1 }, more: [{ n: 1 }] }],
  first: [true, false],
  beside: [true, false],
  both: [true, false, false, false],
  far: [true, false, true],
  sale: [true, false, false],
  shadowed: [true, true, false],
  own: [true, false],
  nested: [false, true],
  alias: [true, false],
  names: [true, false, true],
  same: [true, true, false],
};

/** Exports of such types, and aliases of them. */
const ALIASES: Record<string, string> = {
  "shop.ts": `import type { Eq } from "typesugar";
// It holds only types.
export namespace Shop {
  /** @derive(Eq) */
  export interface Item { n: number }
}
`,
  // An alias that is exported, one of an alias, and one in a namespace.
  "alias.ts": `import { Shop } from "./shop.js";
export import Item = Shop.Item;
export import Again = Shop;
import Hidden = Shop.Item;
export { Hidden as Seen };
export namespace Use {
  import Mine = Shop.Item;
  import OnlyType = Shop.Item;
  export import Pub = Shop.Item;
  export const isOne = (a: OnlyType) => Mine.Eq.equals(a, { n: 1 });
}
`,
  "member.ts": `import { Shop } from "./shop.js";
export default Shop.Item;
`,
  // The namespace is further down.
  "early.ts": `import type { Eq } from "typesugar";
export default Later.Item;
export import Same = Later.Item;
export import Sale = Whole.Sale;
import Whole = Later;
export namespace Later {
  /** @derive(Eq) */
  export interface Item { n: number }
}
export namespace Later {
  /** @derive(Eq) */
  export interface Sale { n: number }
}
`,
  "deep.ts": `import type { Eq } from "typesugar";
export default Deep;
import Deep = Shop.Item;
namespace Shop {
  /** @derive(Eq) */
  export interface Item { n: number }
}
`,
  // What is between the alias and the next block uses it.
  "between.ts": `import type { Eq } from "typesugar";
namespace Shop { export type Id = string; }
namespace Shop {
  /** @derive(Eq) */
  export interface Item { id: Id }
}
import Item = Shop.Item;
namespace Use {
  import Mine = Shop.Item;
  export const isSame = Mine.Eq.equals({ id: "a" }, { id: "a" });
}
export const between = [Item.Eq.equals({ id: "a" }, { id: "b" }), Use.isSame];
namespace Shop { export const next = 1; }
between.push(Shop.next === 1);
// Where a \`const enum\` makes an object, the alias reads that one.
namespace Enums { export const enum Kind { A = 1 } }
import Early = Enums;
between.push(Early.Kind.A === 1);
namespace Enums {
  /** @derive(Eq) */
  export interface Item { kind: Kind }
}
between.push(Early.Item.Eq.equals({ kind: 1 }, { kind: 1 }));
`,
  // A block of only types, of a `const enum` or of an alias makes no object, so the alias is
  // read from the next one; a third one adds to the same object.
  "first.ts": `import type { Eq } from "typesugar";
namespace Types { export interface Id { id: number } export type Name = string; }
import A = Types;
namespace Types {
  /** @derive(Eq) */
  export interface Item { id: Id["id"] }
}
namespace Enums { export const enum Kind { A = 1 } }
import B = Enums;
namespace Enums {
  /** @derive(Eq) */
  export interface Item { id: Kind }
}
namespace Aliases { import Mine = Types.Item; export type Own = Mine; }
import C = Aliases;
namespace Aliases {
  /** @derive(Eq) */
  export interface Item { id: Own["id"] }
}
import Leaf = Dot.Ted.Leaf;
namespace Dot.Ted {
  /** @derive(Eq) */
  export interface Leaf { l: number }
}
namespace Use {
  import Mine = Types;
  export const isSame = Mine.Item.Eq.equals({ id: 1 }, { id: 1 });
}
const one = { id: 1 };
export const first = [A.Item.Eq.equals(one, one), B.Item.Eq.equals(one, one), C.Item.Eq.equals(one, one)];
first.push(Use.isSame, Leaf.Eq.equals({ l: 1 }, { l: 2 }));
namespace Types {
  /** @derive(Eq) */
  export interface Later { l: number }
}
first.push(A.Later.Eq.equals({ l: 1 }, { l: 1 }));
// The first one's \`Item\` is another.
import Mine = Private.Item;
namespace Private {
  namespace Item { export const zero = 0; }
  export const zero = Item.zero;
}
namespace Private {
  /** @derive(Eq) */
  export interface Item { n: number }
}
first.push(Mine.Eq.equals({ n: Private.zero }, { n: 0 }));
`,
  // Only an alias in a namespace reads the import.
  "inside.ts": `import { Shop } from "./shop.js";
import * as all from "./shop.js";
namespace Use {
  import Item = Shop.Item;
  export import Pub = all.Shop.Item;
  export const isSame = Item.Eq.equals({ n: 1 }, { n: 1 });
}
// Only an alias reads the alias, here and further in.
namespace Chain {
  import One = Shop;
  import Two = One;
  export import Item = Two.Item;
  export namespace Low { export import Item = One.Item; }
}
namespace Outer {
  import Only = Shop;
  export namespace Low { export import Item = Only.Item; }
}
export const inside = [Use.isSame, Use.Pub.Eq.equals({ n: 1 }, { n: 2 }), Chain.Item.Eq.equals({ n: 1 }, { n: 1 }), Chain.Low.Item.Eq.equals({ n: 1 }, { n: 2 })];
inside.push(Outer.Low.Item.Eq.equals({ n: 1 }, { n: 1 }));
`,
  // A constructor, which is a function and no namespace.
  "point.ts": `import type { Destructure } from "@typesugar/std";
export default Shapes.Point;
export import Again = Shapes.Point;
export namespace Shapes { export function count() { return 2; } }
export namespace Shapes {
  /** @derive(Destructure) */
  export interface Point { x: number; y: number }
}
`,
  // Of a union: \`Shapes.Shape\` itself has no value.
  "union.ts": `import type { Destructure } from "@typesugar/std";
namespace Shapes {
  /** @derive(Destructure) */
  export type Shape = { kind: "Circle"; r: number } | { kind: "Dot" };
  export const dot = () => Circle(0);
}
namespace Use {
  import Mine = Shapes;
  export const round = Mine.Circle(1);
}
export default Shapes;
export const kinds = [Shapes.dot().kind, Use.round.kind];
`,
  "only-union.ts": `import type { Destructure } from "@typesugar/std";
namespace Only {
  /** @derive(Destructure) */
  export type Shape = { kind: "Square"; n: number } | { kind: "Line" };
}
export default Only;
`,
  // The import is used in a shorthand only.
  "shorthand.ts": `import { Shop } from "./shop.js";
export const all = { Shop };
`,
  // An \`export type *\` beside the way that a value comes.
  "star.ts": `export type * from "./shop.js";
export * from "./star-of-star.js";
`,
  "star-of-star.ts": `export * from "./shop.js";
`,
  "overloads.ts": `import type { Eq } from "typesugar";
export default function twice(a: number): number;
export default function twice(a: string): string;
export default function twice(a: any): any { return a + a; }
namespace twice {
  /** @derive(Eq) */
  export interface Item { n: number }
}
export const isSame = twice.Item.Eq.equals({ n: twice(1) }, { n: 2 });
`,
  "const-enum.ts": `import type { Eq } from "typesugar";
export namespace Kinds {
  export const enum Kind { A = 1 }
  /** @derive(Eq) */
  export interface Item { kind: Kind }
}
export const isKind = Kinds.Item.Eq.equals({ kind: Kinds.Kind.A }, { kind: 1 });
`,
  "merged.ts": `import type { Eq } from "typesugar";
export default interface Merged { a: number }
/** @derive(Eq) */
export default interface Merged { b: number }
`,
  // A value and a namespace of types are one name, which is the default export.
  "beside.ts": `import type { Eq } from "typesugar";
export default function beside() { return beside.Item.Eq.equals({ n: 1 }, { n: 1 }); }
namespace beside {
  /** @derive(Eq) */
  export interface Item { n: number }
}
`,
  "beside-class.ts": `import type { Eq } from "typesugar";
/** @derive(Eq) */
export default class Beside { a: boolean = Beside.Item.Eq.equals({ n: 1 }, { n: 2 }); }
export default interface Beside { b?: number }
namespace Beside {
  /** @derive(Eq) */
  export interface Item { n: number }
}
`,
  "named.ts": `import type { Eq } from "typesugar";
/** @derive(Eq) */
interface Named { n: number }
export { Named as "a name" };
`,
  // TypeScript sees only a \`const enum\` in it.
  "whole.ts": `import { Kinds } from "./const-enum.js";
export const hasItem = "Item" in Kinds;
`,
  "main.ts": `import { Item, Again, Seen, Use } from "./alias.js";
import Default, { Same, Sale } from "./early.js";
import Deep from "./deep.js";
import { between } from "./between.js";
import { inside } from "./inside.js";
import { first } from "./first.js";
import twice, { isSame } from "./overloads.js";
import { hasItem } from "./whole.js";
import Member from "./member.js";
import { isKind } from "./const-enum.js";
import Merged from "./merged.js";
import beside from "./beside.js";
import Beside from "./beside-class.js";
import { "a name" as Named } from "./named.js";
import Point, { Again as SamePoint, Shapes } from "./point.js";
import Union, { kinds } from "./union.js";
import * as unions from "./union.js";
import Only from "./only-union.js";
import { all } from "./shorthand.js";
import * as star from "./star.js";
const [a, b] = [{ n: 1 }, { n: 2 }];
console.log(JSON.stringify({
  alias: [Item.Eq.equals(a, a), Again.Item.Eq.equals(a, b), Seen.Eq.equals(a, a), Use.Pub.Eq.equals(a, b), Use.isOne(a), Use.isOne(b)],
  early: [Default.Eq.equals(a, a), Same.Eq.equals(a, b), Sale.Eq.equals(a, a)],
  deep: Deep.Eq.equals(a, b),
  between,
  inside,
  first,
  overloads: [twice("a"), isSame],
  member: Member.Eq.equals(a, a),
  isKind,
  hasItem,
  merged: [Merged.Eq.equals({ a: 1, b: 1 }, { a: 1, b: 1 }), Merged.Eq.equals({ a: 1, b: 1 }, { a: 2, b: 1 })],
  beside: [beside(), new Beside().a, Beside.Eq.equals(new Beside(), new Beside())],
  named: Named.Eq.equals(a, b),
  points: [Point(1, 2).y, SamePoint(1, 3).y, Shapes.Point(1, 4).y, Shapes.count()],
  union: [Union.Circle(1).kind, unions.default.Circle(2).kind, ...kinds, Only.Square(1).kind],
  shorthand: all.Shop.Item.Eq.equals(a, a),
  star: star.Shop.Item.Eq.equals(a, a),
}));
`,
};
const ALIASES_SAY = {
  alias: [true, false, true, false, true, false],
  early: [true, false, true],
  deep: false,
  between: [false, true, true, true, true],
  inside: [true, false, true, false, true],
  first: [true, true, true, true, false, true, true],
  overloads: ["aa", true],
  member: true,
  isKind: true,
  hasItem: true,
  merged: [true, false],
  beside: [true, false, true],
  named: false,
  points: [2, 3, 4, 2],
  union: ["Circle", "Circle", "Circle", "Circle", "Square"],
  shorthand: true,
  star: true,
};

/** What TypeScript has only a type for, or another value (it stays so), and what depends on it. */
const PLAIN: Record<string, string> = {
  "types.ts": `import type { Eq } from "typesugar";
/** @derive(Eq) */
export interface Vec { v: number }
export interface Point { x: number }
export namespace Types { export interface Item { n: number } }
`,
  "type-import.ts": `import type { Vec } from "./types.js";
export default Vec;
`,
  "type-specifier.ts": `import { type Vec } from "./types.js";
export default Vec;
`,
  "type-star.ts": `export type * from "./types.js";
`,
  "star-default.ts": `import { Vec } from "./type-star.js";
export default Vec;
`,
  "star-again.ts": `export { Vec } from "./type-star.js";
`,
  "point.ts": `import { Point } from "./types.js";
export default Point;
`,
  "again.ts": `import { Point } from "./types.js";
export { Point };
`,
  "alias.ts": `import { Types } from "./types.js";
import Item = Types.Item;
export default Item;
`,
  // Its error, which is TypeScript's own, is all that is wrong with it.
  "type-alias.ts": `import type { Mixed } from "./kinds.js";
// @ts-expect-error TS1380
import Item = Mixed.Item;
export default Item;
`,
  "own-alias.ts": `namespace Own { export interface Item { n: number } }
import Item = Own.Item;
export default Item;
`,
  // Used only as a type. As a value, the alias would read `Below` before it is there.
  "above.ts": `import type { Eq } from "typesugar";
namespace Above { export import Item = Below.Item; }
namespace Below {
  /** @derive(Eq) */
  export interface Item { n: number }
}
const above: Above.Item = { n: 1 };
export const isSame = Below.Item.Eq.equals(above, { n: 1 });
`,
  // TypeScript reads this alias where it is.
  "own-early.ts": `import Early = Own;
namespace Own { export const one = 1; }
export const early = typeof Early;
`,
  // Nothing of it is there, nor of what a derive would make in it.
  "declared.ts": `import type { Eq } from "typesugar";
export declare namespace Declared {
  /** @derive(Eq) */
  export interface Item { n: number }
}
export import Item = Declared.Item;
export default Declared;
export { Declared as Again };
namespace Use { export import Item = Declared.Item; export const one: Item = { n: 1 }; }
export const { one } = Use;
`,
  // An alias of a plain type, exported by the file and by a namespace.
  "plain-alias.ts": `namespace Own { export interface Item { n: number } }
export import Item = Own.Item;
namespace Use { export import Item = Own.Item; export const two: Item = { n: 2 }; }
export const { two } = Use;
`,
  // The first block is no code, so the alias goes below the second one.
  "declared-first.ts": `import type { Eq } from "typesugar";
declare namespace Part {
  /** @derive(Eq) */
  export interface Item { n: number }
}
import Whole = Part;
namespace Part {
  /** @derive(Eq) */
  export interface Own { n: number }
}
export const second = Whole.Own.Eq.equals({ n: 1 }, { n: 1 });
`,
  // TypeScript writes the values of a `const enum` in place, and nothing of the enum.
  "kinds.ts": `import type { Eq } from "typesugar";
export const enum Kind { A = 1 }
export namespace Kinds { export const enum Kind { B = 2 } }
export namespace Mixed {
  export const enum Kind { C = 3 }
  /** @derive(Eq) */
  export interface Item { n: number }
}
`,
  "kind.ts": `import { Kind, Kinds } from "./kinds.js";
import K = Kinds.Kind;
export const kinds = [Kind.A, K.B];
`,
  // The parameter has the name of the import, which is only a type.
  "shadow.ts": `import { Point } from "./types.js";
export const read = (Point: any): number => Point.at.x;
export const seven: Point = { x: 7 };
`,
  // Here the namespace has a value that TypeScript doesn't know.
  "mixed.ts": `import { Mixed } from "./kinds.js";
import M = Mixed;
export const mixed = [Mixed.Kind.C, Mixed.Item.Eq.equals({ n: 1 }, { n: 1 }), M.Item.Eq.equals({ n: 1 }, { n: 2 })];
`,
  // A constructor that a derive makes, exported above it.
  "made.ts": `import type { Destructure } from "@typesugar/std";
export default Made;
/** @derive(Destructure) */
interface Made { x: number }
`,
  // Values with the names of what a derive declares in another block.
  // Nothing here reads a companion, so `check` reads it as written, and `Sale` is the function.
  "outer.ts": `import type { Eq } from "typesugar";
import { one as Price } from "./values.js";
const Item = 5;
function Sale(n: number) { return n + 1; }
export namespace Shop {
  /** @derive(Eq) */
  export interface Item { n: number }
  /** @derive(Eq) */
  export interface Price { n: number }
  /** @derive(Eq) */
  export interface Sale { n: number }
}
export namespace Shop {
  export const values = [Item, Price, Sale(3), { Item }.Item];
}
`,
  "values.ts": `export const one = 1;
`,
  "main.ts": `import * as typeImport from "./type-import.js";
import * as typeSpecifier from "./type-specifier.js";
import * as starDefault from "./star-default.js";
import * as starAgain from "./star-again.js";
import * as point from "./point.js";
import * as again from "./again.js";
import * as alias from "./alias.js";
import * as typeAlias from "./type-alias.js";
import * as ownAlias from "./own-alias.js";
import * as declared from "./declared.js";
import * as plainAlias from "./plain-alias.js";
import { Shop } from "./outer.js";
import { isSame } from "./above.js";
import { kinds } from "./kind.js";
import { mixed } from "./mixed.js";
import { read, seven } from "./shadow.js";
import { early } from "./own-early.js";
import { second } from "./declared-first.js";
import * as made from "./made.js";
const exported = [typeImport, typeSpecifier, starDefault, starAgain, point, again, alias, typeAlias, ownAlias, declared, plainAlias].flatMap(Object.keys);
console.log(JSON.stringify({ exported: exported.filter((k) => k !== "__esModule" && k !== "module.exports"), outer: [...Shop.values, Shop.Item.Eq.equals({ n: 1 }, { n: 1 })], isSame, kinds, mixed, shadow: read({ at: seven }), early, second, made: typeof Reflect.get(made, "default") }));
`,
};
const PLAIN_SAY = {
  exported: ["one", "two"],
  outer: [5, 1, 4, 5, true],
  isSame: true,
  kinds: [1, 2],
  mixed: [3, true, false],
  shadow: 7,
  early: "undefined",
  second: true,
  made: "function",
};

/**
 * Small programs, each in a folder of its own, that say something of one rule: what is above what, what comes
 * through which export, and which of two things with one name is meant. `main.ts` exports what it `said`.
 */
const SMALL: Record<string, { files: Record<string, string>; said: unknown }> = {
  "an alias in a namespace below what it reads": {
    files: {
      "main.ts": `import type { Eq } from "typesugar";
namespace Other {
  /** @derive(Eq) */
  export interface Own { n: number }
}
export namespace Shop { export import Own = Other.Own; }
export const said = Shop.Own.Eq.equals({ n: 1 }, { n: 1 });
`,
    },
    said: true,
  },
  // In its own file the type is further down than the alias is here.
  "an alias of a type in a longer file": {
    files: {
      "far.ts": `import type { Eq } from "typesugar";
/** ${"A long comment. ".repeat(30)} */
export namespace Far {
  /** @derive(Eq) */
  export interface Own { n: number }
}
`,
      "main.ts": `import { Far } from "./far.js";
namespace Shop { export import Own = Far.Own; }
export const said = Shop.Own.Eq.equals({ n: 1 }, { n: 2 });
`,
    },
    said: false,
  },
  "an alias between two blocks of a namespace": {
    files: {
      "main.ts": `import type { Eq } from "typesugar";
namespace Shop {
  /** @derive(Eq) */
  export interface Item { n: number }
}
namespace Use { export import Item = Shop.Item; }
namespace Shop { export interface Item { m?: number } }
export const said = Use.Item.Eq.equals({ n: 1 }, { n: 1 });
`,
    },
    said: true,
  },
  // `import Whole = Part` stays below the block that is code.
  "an alias above a declared block and one with code": {
    files: {
      "main.ts": `import type { Eq } from "typesugar";
import Whole = Part;
declare namespace Part { export const enum Kind { A = 1 } }
namespace Part {
  /** @derive(Eq) */
  export interface Own { n: number }
}
export const said = Whole.Own.Eq.equals({ n: 1 }, { n: 1 });
`,
    },
    said: true,
  },
  "an alias of a constructor that has no name in the source": {
    files: {
      "shapes.ts": `import type { Destructure } from "@typesugar/std";
export namespace Shop {
  /** @derive(Destructure) */
  export type Shape = { kind: "Circle"; r: number } | { kind: "Dot" };
}
`,
      "again.ts": `import { Shop } from "./shapes.js";
export import Circle = Shop.Circle;
export namespace Use { export import Dot = Shop.Dot; }
`,
      "main.ts": `import { Shop } from "./shapes.js";
import { Circle as Round, Use } from "./again.js";
import Circle = Shop.Circle;
export const said = [[Circle].length, typeof Circle, Round(1).kind, Use.Dot().kind];
`,
    },
    said: [1, "function", "Circle", "Dot"],
  },
  "through `export *` twice": {
    files: {
      "shapes.ts": `import type { Eq } from "typesugar";
import type { Destructure } from "@typesugar/std";
/** @derive(Destructure) */
export type Shape = { kind: "Circle"; r: number } | { kind: "Dot" };
/** @derive(Eq) */
export interface Vec { n: number }
`,
      "star.ts": `export * from "./shapes.js";
`,
      "star2.ts": `export * from "./star.js";
`,
      "again.ts": `import { Vec } from "./star.js";
import { Vec as Second } from "./star2.js";
export { Vec };
export default Second;
`,
      "main.ts": `import * as all from "./star.js";
import * as far from "./star2.js";
import { Circle } from "./star2.js";
import Second, { Vec } from "./again.js";
export { Second, Vec as Third };
export const said = [all.Circle(1).kind, far.Dot().kind, Circle(1).kind, Vec.Eq === Second.Eq];
`,
    },
    said: ["Circle", "Dot", "Circle", true],
  },
  // `Vec` comes only as a type, and has the name of a value here.
  "names that change places on import": {
    files: {
      "types.ts": `import type { Eq } from "typesugar";
/** @derive(Eq) */
export interface Vec { n: number }
/** @derive(Eq) */
export interface Own { n: number }
`,
      "star.ts": `export type * from "./types.js";
export { Own } from "./types.js";
`,
      "main.ts": `import { type Vec as Own, Own as Vec } from "./star.js";
export type { Own as First };
export { Vec as Second };
export default Vec;
export const said = Vec.Eq.equals({ n: 1 }, { n: 1 });
`,
    },
    said: true,
  },
  "an instance in a namespace of a namespace, by an alias and as a type": {
    files: {
      "shop.ts": `import type { Eq } from "typesugar";
export namespace Shop.Wing.In {
  /** @derive(Eq) */
  export interface Deep { n: number }
  /** @derive(Eq) */
  export class Box { n = 1; }
}
`,
      "main.ts": `import { Shop } from "./shop.js";
import * as all from "./shop.js";
import Wing = Shop.Wing;
export type Types = [typeof Wing.In.Deep.Eq, typeof Wing.In.Box.Eq, typeof all.Shop.Wing.In.Deep.Eq, typeof Wing.In.Deep];
import Deep = Wing.In.Deep.Eq;
import Box = Wing.In.Box.Eq;
export const said = [Deep.equals({ n: 1 }, { n: 1 }), Box.equals(new Wing.In.Box(), { n: 2 })];
`,
    },
    said: [true, false],
  },
  "one of two namespaces or classes": {
    files: {
      "main.ts": `import type { Eq } from "typesugar";
namespace A {
  export const k = 1;
  /** @derive(Eq) */
  export interface Item { n: number }
}
namespace B {
  export const k = 2;
  /** @derive(Eq) */
  export interface Item { n: number }
}
/** @derive(Eq) */
class C { n = 1; }
/** @derive(Eq) */
class D { n = 1; }
const itemOf = (first: boolean) => (first ? A : B).Item.Eq;
const { Item } = Math.random() > 2 ? A : B;
const more = (A as typeof A & { more?: 1 }).Item.Eq;
const ofClass = (first: boolean) => (first ? C : D).Eq;
export const said = [itemOf(true) === A.Item.Eq, Item === B.Item, more === A.Item.Eq, ofClass(false) === D.Eq];
`,
    },
    said: [true, true, true, true],
  },
  // Its derive makes nothing, so the instance is made at the call.
  "an instance for what is only declared": {
    files: {
      "main.ts": `import { summon, type Eq } from "typesugar";
export declare namespace Far {
  /** @derive(Eq) */
  export interface Item { n: number }
}
/** @derive(Eq) */
export declare class Box { n: number }
export const said = [summon<Eq<Far.Item>>().equals({ n: 1 }, { n: 1 }), summon<Eq<Box>>().equals({ n: 1 }, { n: 2 })];
`,
    },
    said: [true, false],
  },
  // The derive is on the union, the types are declared apart.
  "constructors of types that a union names": {
    files: {
      "shapes.ts": `import type { Destructure } from "@typesugar/std";
export interface Circle { kind: "Circle"; r: number }
export interface Dot { kind: "Dot" }
/** @derive(Destructure) */
export type Shape = Circle | Dot;
export const here = Circle(4).r + [Dot].length;
export namespace Shop {
  export interface Round { kind: "Round"; r: number }
  export interface Flat { kind: "Flat" }
  /** @derive(Destructure) */
  export type Form = Round | Flat;
  export const one = 1;
}
`,
      "again.ts": `import * as all from "./shapes.js";
import { Circle } from "./shapes.js";
export { Circle };
export default all.Dot;
`,
      "main.ts": `import * as all from "./shapes.js";
import { Circle, Dot, here, Shop } from "./shapes.js";
import dot, { Circle as Again } from "./again.js";
const { Round } = Shop;
export const said = [here, all.Circle(1).r, Circle(2).r, Dot().kind, dot().kind, Again(3).r, Round(5).r, Shop.Flat().kind];
`,
    },
    said: [5, 1, 2, "Dot", "Dot", 3, 5, "Flat"],
  },
};

/** A `const enum` is a number where it is read: nothing is imported for what a derive makes beside it. */
const ENUM_BESIDE = {
  "shop.ts": `import type { Eq } from "typesugar";
export const enum Size { Big = 2 }
export namespace Shop {
  export const enum Color { Red = 1 }
  /** @derive(Eq) */
  export interface Item { n: number }
}
`,
  "main.ts": `import * as all from "./shop.js";
import { Shop } from "./shop.js";
export const said = Shop.Color.Red + all.Size.Big;
`,
};

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function makeProject(
  files: Record<string, string>,
  { type = "module", ...compilerOptions }: Record<string, unknown>
): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-derived-exports-"));
  dirs.push(dir);
  fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"), "dir");
  const typesugar = { requiredGuard: "off" };
  const pkg = { name: "app", private: true, type, typesugar };
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkg));
  const options = {
    target: "ES2022",
    module: "NodeNext",
    strict: true,
    skipLibCheck: true,
    declaration: true,
    noUnusedLocals: true,
    types: [],
    outDir: "out",
    rootDir: "src",
    ...compilerOptions,
  };
  const config = { compilerOptions: options, include: ["src"] };
  fs.writeFileSync(path.join(dir, "tsconfig.json"), JSON.stringify(config));
  fs.mkdirSync(path.join(dir, "src"));
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(dir, "src", name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return dir;
}

function cli(dir: string, ...args: string[]): string {
  const r = spawnSync(process.execPath, [cliPath, ...args], { cwd: dir, encoding: "utf-8" });
  return r.stdout + r.stderr;
}

function run(dir: string, file = "main.js"): unknown {
  const r = spawnSync(process.execPath, [path.join(dir, "out", file)], { encoding: "utf-8" });
  expect(r.stderr).toBe("");
  return JSON.parse(r.stdout);
}

/** TypeScript's own errors for `text`, a file beside the built declarations. */
function errorsOfUser(dir: string, text: string): string[] {
  const file = path.join(dir, "out", "user.mts");
  fs.writeFileSync(file, text);
  const program = ts.createProgram([file], {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    types: [],
  });
  return ts
    .getPreEmitDiagnostics(program)
    .map((d) => `TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
}

const VARIANTS: Record<string, Record<string, unknown>> = {
  "ES modules": {},
  CommonJS: { type: "commonjs" },
  isolatedModules: { isolatedModules: true },
  verbatimModuleSyntax: { verbatimModuleSyntax: true },
};

describe.skipIf(!fs.existsSync(cliPath)).each(Object.entries(VARIANTS))("%s", (_, options) => {
  it("a type that a derive makes a value is the default export", { timeout: 60_000 }, () => {
    const dir = makeProject(DEFAULTS, options);
    expect(cli(dir, "check")).toBe("");
    expect(cli(dir, "check", "--strict")).toBe("");
    expect(cli(dir, "build")).toBe("");
    expect(run(dir)).toEqual(DEFAULTS_SAY);
    const isModule = options.type !== "commonjs";
    const user = `import Pair from "./pair.js"; import Inline from "./inline.js"; import Early from "./early.js";
      const one: Pair = new Pair(1);
      export const all: boolean[] = [Pair.Eq.equals(one, one), Inline.Eq.equals({ x: 1 }, { x: 1 }), Early.Eq.equals({ x: 1 }, { x: 1 })];`;
    if (isModule) expect(errorsOfUser(dir, user)).toEqual([]);
  });

  it("a type in a namespace has its instance there", { timeout: 60_000 }, () => {
    const dir = makeProject(NAMESPACES, options);
    expect(cli(dir, "check")).toBe("");
    expect(cli(dir, "check", "--strict")).toBe("");
    expect(cli(dir, "build")).toBe("");
    expect(run(dir)).toEqual(NAMESPACES_SAY);
    const user = `import { Shop, Cart } from "./shop.js";
      const cart: Cart = { item: { n: 1 }, more: [] };
      export const all: boolean[] = [Shop.Item.Eq.equals(cart.item, { n: 1 }), Shop.Back.Deep.Eq.equals({ d: 1 }, { d: 1 }), Cart.Eq.equals(cart, cart)];`;
    expect(errorsOfUser(dir, user)).toEqual([]);

    // The same types, from the declarations.
    const { "far.ts": far } = NAMESPACES;
    const files = {
      "far.ts": far.replace("./shop.js", "../lib/shop.js"),
      "main.ts": `import { Basket, same } from "./far.js";
const basket = (n: number, d: number): Basket => ({ item: { n }, deep: new Set([{ d }]) });
console.log(JSON.stringify([Basket.Eq.equals(basket(1, 1), basket(1, 1)), Basket.Eq.equals(basket(1, 1), basket(1, 2)), same({ n: 1 }, { n: 1 })]));
`,
    };
    const consumer = makeProject(files, options);
    fs.cpSync(path.join(dir, "out"), path.join(consumer, "lib"), { recursive: true });
    expect(cli(consumer, "check")).toBe("");
    expect(cli(consumer, "build")).toBe("");
    expect(run(consumer)).toEqual(NAMESPACES_SAY.far);
  });

  it("each rule in a small program of its own", { timeout: 60_000 }, () => {
    const programs = [...Object.values(SMALL).map((p) => p.files), ENUM_BESIDE];
    const files: Record<string, string> = {};
    programs.forEach((program, i) => {
      for (const [name, text] of Object.entries(program)) files[`p${i}/${name}`] = text;
    });
    const all = programs.map((_, i) => `p${i}`);
    files["main.ts"] = `${all.map((p) => `import * as ${p} from "./${p}/main.js";\n`).join("")}
console.log(JSON.stringify([${all.map((p) => `${p}.said`).join()}]));
`;
    const dir = makeProject(files, options);
    expect(cli(dir, "check")).toBe("");
    expect(cli(dir, "check", "--strict")).toBe("");
    expect(cli(dir, "build")).toBe("");
    const said = run(dir) as unknown[];
    const names = [...Object.keys(SMALL), "a `const enum`"];
    const expected = [...Object.values(SMALL).map((p) => p.said), 3];
    expect(names.map((name, i) => [name, said[i]])).toEqual(names.map((n, i) => [n, expected[i]]));
    const js = fs.readFileSync(path.join(dir, "out", all.at(-1)!, "main.js"), "utf-8");
    const isKept = "isolatedModules" in options || "verbatimModuleSyntax" in options;
    expect(js.includes("./shop.js")).toBe(isKept);
  });

  it("aliases and other exports of such types", { timeout: 60_000 }, () => {
    // `isolatedModules` wants a value of `export import`, also of one above its namespace.
    const dir = makeProject({ ...ALIASES, "above.ts": PLAIN["above.ts"] }, options);
    expect(cli(dir, "check")).toBe("");
    expect(cli(dir, "check", "--strict")).toBe("");
    expect(cli(dir, "build")).toBe("");
    expect(run(dir)).toEqual(ALIASES_SAY);
    const built = (name: string) => fs.readFileSync(path.join(dir, "out", name), "utf-8");
    expect(built("shop.js").match(/It holds only types/g)).toHaveLength(1);
    // TypeScript keeps every alias under this option.
    if (!options.verbatimModuleSyntax) expect(built("alias.js")).not.toContain("OnlyType");
    // They go down in the order they have.
    expect(built("early.js")).toMatch(/default (= )?Later\.Item;\n.*Same = Later\.Item;\n/);
    // The text that the other hosts compile.
    expect(JSON.parse(cli(dir, "run", "src/main.ts"))).toEqual(ALIASES_SAY);
  });
});

describe.skipIf(!fs.existsSync(cliPath))("what is exported", () => {
  it("`export =` of a derived type, imported with `require`", { timeout: 60_000 }, () => {
    const files = {
      "whole.ts": `import type { Eq } from "typesugar";
/** @derive(Eq) */
interface Whole { x: number }
export = Whole;
`,
      "main.ts": `import Whole = require("./whole.js");
import type Same = require("./whole.js");
const w: Same = { x: 1 };
console.log(JSON.stringify([Whole.Eq.equals(w, { x: 1 }), Whole.Eq.equals(w, { x: 2 })]));
`,
    };
    const dir = makeProject(files, { type: "commonjs" });
    expect(cli(dir, "check")).toBe("");
    expect(cli(dir, "check", "--strict")).toBe("");
    expect(cli(dir, "build")).toBe("");
    expect(run(dir)).toEqual([true, false]);
  });

  it("a function that is the default export beside the type", { timeout: 60_000 }, () => {
    const files = {
      "both.ts": `import type { Eq } from "typesugar";
/** @derive(Eq) */
export default interface Both { x: number }
export default function make(x: number) { return { x }; }
`,
      // The type is the last one.
      "last.ts": `import type { Eq } from "typesugar";
export default function make(x: number) { return { x }; }
/** @derive(Eq) */
export default interface Last { x: number }
`,
      "main.ts": `import Both from "./both.js";
import Last from "./last.js";
const [b, l]: [Both, Last] = [Both(1), Last(2)];
console.log(JSON.stringify([b, l]));
`,
    };
    const dir = makeProject(files, {});
    expect(cli(dir, "check")).toBe("");
    expect(cli(dir, "build")).toBe("");
    expect(run(dir)).toEqual([{ x: 1 }, { x: 2 }]);
  });

  it(
    "a companion of another block of the namespace or of another file, as a value",
    { timeout: 60_000 },
    () => {
      const files = {
        "far.ts": `import type { Eq } from "typesugar";
/** @derive(Eq) */
export interface Far { n: number }
`,
        "main.ts": `import type { Eq } from "typesugar";
import { Far } from "./far.js";
namespace Shop {
  /** @derive(Eq) */
  export interface Item { n: number }
}
namespace Shop.Back {
  /** @derive(Eq) */
  export interface Deep { d: number }
}
namespace Shop {
  export const companions = { Item, Back };
  export const isSame = Back.Deep.Eq.equals({ d: 1 }, { d: 1 });
}
const { companions: all } = Shop;
const far = { Far };
const eq = Shop.Item;
const eqs = [...Object.keys(Far), ...Object.keys(eq)];
console.log(JSON.stringify([all.Item.Eq === eq.Eq, all.Back.Deep.Eq === Shop.Back.Deep.Eq, Shop.isSame, far.Far.Eq.equals({ n: 1 }, { n: 2 }), eqs]));
`,
      };
      const dir = makeProject(files, {});
      expect(cli(dir, "check")).toBe("");
      expect(cli(dir, "check", "--strict")).toBe("");
      expect(cli(dir, "build")).toBe("");
      expect(run(dir)).toEqual([true, true, true, false, ["Eq", "Eq"]]);
    }
  );

  it.each(["module", "commonjs"])(
    "%s: what TypeScript has a type for stays one",
    (type) => {
      const dir = makeProject(PLAIN, { type });
      expect(cli(dir, "check")).toBe("");
      expect(cli(dir, "build")).toBe("");
      expect(run(dir)).toEqual(PLAIN_SAY);
    },
    60_000
  );

  it.each<[string, Record<string, unknown>]>([
    ["no option", {}],
    ["preserveConstEnums", { preserveConstEnums: true }],
    ["isolatedModules", { isolatedModules: true }],
    ["CommonJS", { type: "commonjs" }],
  ])(
    "the import of a `const enum` is TypeScript's own, with %s",
    (_, options) => {
      const files = {
        "kinds.ts": `export const enum Kind { A = 1 }
export const one = 1;
`,
        "named.ts": `import { Kind } from "./kinds.js";
export const named = Kind.A;
`,
        "beside.ts": `import { Kind, one } from "./kinds.js";
export const beside = Kind.A + one;
`,
        "whole.ts": `import * as kinds from "./kinds.js";
export const whole = kinds.Kind.A;
`,
        "main.ts": `import { named } from "./named.js";
import { beside } from "./beside.js";
import { whole } from "./whole.js";
console.log(JSON.stringify([named, beside, whole]));
`,
      };
      const dir = makeProject(files, options);
      expect(cli(dir, "build")).toBe("");
      expect(run(dir)).toEqual([1, 2, 1]);
      const { config } = ts.readConfigFile(path.join(dir, "tsconfig.json"), ts.sys.readFile);
      const parsed = ts.parseJsonConfigFileContent(config, ts.sys, dir);
      const js = (name: string) => fs.readFileSync(path.join(dir, "out", name), "utf-8");
      const own: Record<string, string> = {};
      ts.createProgram(parsed.fileNames, parsed.options).emit(undefined, (file, text) => {
        own[path.basename(file)] = text;
      });
      for (const name of ["named.js", "beside.js", "whole.js"]) expect(js(name)).toBe(own[name]);
      // The import stays where there is an enum at run time.
      expect(js("named.js").includes("./kinds.js")).toBe("isolatedModules" in options);
      expect(js("beside.js")).toContain("./kinds.js");
    },
    60_000
  );

  it("an alias of a `const enum`'s object stays above what reads that", { timeout: 60_000 }, () => {
    const files = {
      "main.ts": `import type { Eq } from "typesugar";
export namespace Kinds { export const enum Kind { A = 1 } }
import Early = Kinds;
const early = Object.keys(Early);
export namespace Kinds {
  /** @derive(Eq) */
  export interface Item { kind: Kind }
}
console.log(JSON.stringify([early, Object.keys(Early)]));
`,
    };
    const dir = makeProject(files, { preserveConstEnums: true });
    expect(cli(dir, "check")).toBe("");
    expect(cli(dir, "build")).toBe("");
    expect(run(dir)).toEqual([["Kind"], ["Kind", "Item"]]);
  });

  it("a type that no derive makes a value stays a type", { timeout: 60_000 }, () => {
    const files = {
      "plain.ts": `export default interface Plain { x: number }
export namespace Types { export interface Item { n: number } }
`,
      "apart.ts": `interface Apart { x: number }
export default Apart;
`,
      "main.ts": `import Plain, { Types } from "./plain.js";
import Apart from "./apart.js";
import * as plain from "./plain.js";
import * as apart from "./apart.js";
const [p, a, t]: [Plain, Apart, Types.Item] = [{ x: 1 }, { x: 2 }, { n: 3 }];
console.log(JSON.stringify([p.x + a.x + t.n, Object.keys(plain), Object.keys(apart)]));
`,
      "wrong.ts": `import type { Eq } from "typesugar";
export namespace Shop {
  /** @derive(Eq) */
  export interface Item { n: number }
  export interface Plain { n: number }
}
export const errors = [Shop.Plain, Shop.Item.Ord, Shop.None];
export const none = Shop.Item.Eq.none;
declare namespace Declared {
  /** @derive(Eq) */
  export interface Item { n: number }
}
export const declared = [Declared.Item.Eq, Declared.Item];
export namespace Unused { import Item = Shop.Item; export const n = 1; }
`,
      // The default export isn't exported by its name too.
      "money.ts": DEFAULTS["inline.ts"],
      "wrong2.ts": `import { Inline } from "./money.js";
export const isSame = Inline.Eq.equals({ x: 1 }, { x: 1 });
`,
      "wrong3.ts": `import type { Shop } from "./wrong.js";
export default Shop.Item;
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
      "wrong4.ts": `import { Vec } from "./star.js";
import type { Vec as V } from "./plain-derived.js";
export const errors = [Vec.Eq, V.Eq];
export type Fine = [V, typeof V.Eq, typeof V];
`,
      // `import type` gives no value, whatever it is used for.
      "wrong5.ts": `import type { Vec, Point } from "./plain-derived.js";
export const errors = [{ Vec }, Point(1), [Vec]];
`,
      // Only the types come through the star.
      "wrong6.ts": `import * as star from "./star.js";
export default star.Vec;
export const errors = [star.Vec.Eq, star.Point(1)];
export type Fine = typeof star.Vec.Eq;
`,
      // A library that TypeScript built: its derives made nothing.
      "outside.d.ts": `/** @derive(Eq) */
export interface Outside { n: number }
`,
      "wrong8.ts": `import type { Eq } from "typesugar";
import { Outside } from "./outside.js";
export const errors: Eq<Outside>[] = [Outside.Eq];
`,
      // An object, not a constructor.
      "wrong7.ts": `import { Vec } from "./plain-derived.js";
export const errors = [Vec(1), new Vec()];
`,
      // A function that is no class, and one that the namespace doesn't export.
      "wrong9.ts": `import type { Destructure } from "@typesugar/std";
import { Point } from "./plain-derived.js";
export namespace Shapes {
  /** @derive(Destructure) */
  type Hidden = { kind: "Circle"; r: number } | { kind: "Dot" };
  export const dot: Hidden = Dot();
}
export const errors = [new Point(1), Shapes.Circle(1)];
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
      "wrong10.ts": `import { Circle, Own, Point } from "./hidden.js";
import * as all from "./hidden.js";
export const errors = [Own.Hid.Eq, Own.Dot(1), Own.Hid, Point(1), Circle(1)];
export const more = [all.Point(1), all.Circle(1), all.Own.Hid];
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
      "wrong11.ts": `import { summon, type Eq } from "typesugar";
import { Box, Lib, Plain } from "./library.js";
import * as all from "./library.js";
import Item = Lib.Item;
export const errors = [Lib.Item.Eq, Item.Eq, Box.Eq, all.Plain.Eq, { Plain }];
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
      "wrong12.ts": `import { Pair as Vec, Vec as Pair } from "./both.js";
export const errors = [Vec.Eq, Pair.Eq, new Vec(1).Eq, new Vec(1).b];
`,
    };
    const dir = makeProject(files, {});
    const said = [...cli(dir, "check").matchAll(/^\S*\/(\w+\.ts\(\d+,\d+\): error TS\d+)/gm)];
    expect(said.map((m) => m[1]).sort()).toEqual([
      "wrong.ts(13,26): error TS2708",
      "wrong.ts(13,44): error TS2708",
      "wrong.ts(14,34): error TS6133",
      "wrong.ts(7,29): error TS2339",
      "wrong.ts(7,46): error TS2339",
      "wrong.ts(7,56): error TS2339",
      "wrong.ts(8,34): error TS2339",
      // Sorted by name: 10 to 12 come before 2.
      "wrong10.ts(1,10): error TS2459",
      "wrong10.ts(1,23): error TS2459",
      "wrong10.ts(3,28): error TS2339",
      "wrong10.ts(3,40): error TS2339",
      "wrong10.ts(3,52): error TS2339",
      "wrong10.ts(4,26): error TS2339",
      "wrong10.ts(4,40): error TS2339",
      "wrong10.ts(4,59): error TS2339",
      "wrong11.ts(5,24): error TS2708",
      "wrong11.ts(5,37): error TS2693",
      "wrong11.ts(5,50): error TS2339",
      "wrong11.ts(5,58): error TS2339",
      "wrong11.ts(5,70): error TS2693",
      "wrong12.ts(2,32): error TS1362",
      "wrong12.ts(2,52): error TS2339",
      "wrong12.ts(2,67): error TS2339",
      "wrong2.ts(1,10): error TS2614",
      "wrong3.ts(2,16): error TS1361",
      "wrong4.ts(3,24): error TS1362",
      "wrong4.ts(3,32): error TS1361",
      "wrong5.ts(2,26): error TS1361",
      "wrong5.ts(2,33): error TS1361",
      "wrong5.ts(2,44): error TS1361",
      "wrong6.ts(2,21): error TS2339",
      "wrong6.ts(3,29): error TS2339",
      "wrong6.ts(3,42): error TS2339",
      "wrong7.ts(2,24): error TS2349",
      "wrong7.ts(2,36): error TS2351",
      "wrong8.ts(3,39): error TS2693",
      "wrong9.ts(8,24): error TS7009",
      "wrong9.ts(8,45): error TS2339",
    ]);
    for (const file of Object.keys(files)) {
      if (file.startsWith("wrong")) fs.rmSync(path.join(dir, "src", file));
    }
    expect(cli(dir, "build")).toBe("");
    expect(run(dir)).toEqual([6, [], []]);
  });

  // Everywhere the same program with the companions written out, on the same lines, is the measure.
  const derivedLib = `import type { Eq } from "typesugar";
import type { Destructure } from "@typesugar/std";
/** @derive(Eq) */
export interface Vec { v: number }
/** @derive(Destructure) */
export interface Point { x: number }
/** @derive(Eq) */
export class Both { constructor(readonly b: number) {} static origin = 1; }
export namespace Both { export type Eq = "a type of that name"; }
/** @derive(Destructure) */
export type Shape = { kind: "Circle"; r: number } | { kind: "Dot" };
export namespace Shop {
  /** @derive(Eq) */
  export interface Item { n: number }
  /** @derive(Destructure) */
  export type Form = { kind: "Round"; r: number } | { kind: "Flat" };
  export const item = 1;
}
export namespace Shop {
  export const round = Round(1);
}
`;
  const eq = (type: string) =>
    `export namespace ${type} { export const Eq = { equals: (a: ${type}, b: ${type}) => a === b, notEquals: (a: ${type}, b: ${type}) => a !== b }; }`;
  const makers = (type: string, round: string, flat: string) =>
    `export function ${round}(r: number): Extract<${type}, { kind: "${round}" }> { return { kind: "${round}", r }; } export function ${flat}(): Extract<${type}, { kind: "${flat}" }> { return { kind: "${flat}" }; }`;
  const written: Record<string, string> = {
    Vec: eq("Vec"),
    Point: "export function Point(x: number): Point { return { x }; }",
    Both: eq("Both"),
    Shape: makers("Shape", "Circle", "Dot"),
    Way: makers("Way", "Up", "Down"),
    Item: eq("Item"),
    Form: makers("Form", "Round", "Flat"),
    Late: eq("Late"),
    Side: `export function Left(n: number): Left { return { kind: "Left", n }; } export function Right(): Right { return { kind: "Right" }; }`,
  };
  // Constructors with the names of the types that they make, which come only through an `export *`.
  const sides = `import type { Destructure } from "@typesugar/std";
export interface Left { kind: "Left"; n: number }
export interface Right { kind: "Right" }
/** @derive(Destructure) */
export type Side = Left | Right;
`;
  // Constructors with names of their own, and nothing else.
  const ways = `import type { Destructure } from "@typesugar/std";
/** @derive(Destructure) */
export type Way = { kind: "Up"; r: number } | { kind: "Down" };
`;
  // An alias above what it reads.
  const above = `import type { Eq } from "typesugar";
export namespace Above {
  import Late = Below.Late;
  export const isSame = (a: Late) => Late.Eq.equals(a, a);
}
export namespace Below {
  /** @derive(Eq) */
  export interface Late { n: number }
}
`;
  const byHand = (source: string) =>
    source.replace(
      /\/\*\* @derive\(\w+\) \*\/(\n *export \w+ (\w+).*)/g,
      (_, type: string, name: string) => `${type} ${written[name]}`
    );
  const uses = {
    right: [
      `({}) instanceof Point;`,
      `Vec["Eq"].equals({ v: 1 }, { v: 1 });`,
      `(Vec)!.Eq.equals({ v: 1 }, { v: 1 });`,
      `const { Eq, ...rest } = Vec; Eq.equals({ v: 1 }, { v: 1 }); rest;`,
      // Beside a value of the source, some with a name like it ("Did you mean 'item'?").
      `Shop.Item.Eq.equals({ n: 1 }, { n: Shop.item });`,
      `Shop["Item"].Eq; Shop["Round"](1);`,
      `const { Item, item } = Shop; Item.Eq; item;`,
      `const { ["Item"]: computed, round: { kind } } = Shop; computed.Eq; kind;`,
      `const { Item: { ["Eq"]: items } } = Shop; items;`,
      `const { Eq: own, origin } = Both; own; origin; Both["Eq"];`,
      `let same: unknown; ({ Item: { Eq: same } } = Shop); same;`,
      `async () => { const { Vec, Shop: s } = await import("./lib.js"); Vec.Eq; s.Item.Eq; };`,
      `type Of = [typeof Vec.Eq, (typeof Shop)["Item"]["Eq"], typeof Shop.Item.Eq]; ({}) as Of;`,
      `let make: unknown; ({ make = Point } = {} as { make?: unknown }); make;`,
      `new Set([Circle(1).kind, Dot().kind]);`,
    ],
    wrong: [
      `({}) instanceof Vec;`,
      `({}) instanceof (Shop.Item);`,
      `Vec.Ord;`,
      `Vec["Ord"];`,
      `(Vec).Ord;`,
      `Vec.Eq.none;`,
      `Vec.Eq.equals({ v: 1 });`,
      `Vec.Eq.equals({ n: 1 }, { v: 1 });`,
      `const { Ord } = Vec; Ord;`,
      `const { ["Ord"]: ord } = Vec; ord;`,
      `const { Item: { Ord: inner } } = Shop; inner;`,
      `let Ord: unknown; ({ Ord } = Vec); Ord;`,
      `(({ Ord } = Vec) => Ord)();`,
      `const [first] = Vec; first;`,
      `let one; [one] = Vec;`,
      `Vec\`x\`;`,
      `[...Vec];`,
      `for (const v of Shop.Item) v;`,
      `(function* () { yield* Vec; })();`,
      `new Shop.Round(1);`,
      `Shop.Item++;`,
      `delete Shop.Item;`,
      `delete Vec.Eq;`,
      `Shop.Item.Eq = Vec.Eq;`,
      `Vec = 1;`,
      `[Vec] = [1];`,
      `for ({ a: Vec } of [{ a: 1 }]);`,
      `class Extended extends (Vec) {} Extended;`,
      `@Vec class Decorated {} new Decorated();`,
      `Vec * 2;`,
      `Vec + 1;`,
      `({ [Vec]: 1 });`,
      `({} as Record<string, number>)[Vec];`,
      `Vec in { a: 1 };`,
      `enum E { A = Vec } E;`,
      `const n: number = Vec; n;`,
      `Point("one"); Shop.Round("one");`,
      `Point(1).y;`,
      `Circle("one");`,
      `Circle(1).none;`,
      `const circle = Circle(1); circle.none;`,
      `const make = Circle; make("one");`,
      `const { Round } = Shop; Round("one");`,
      `const { ["none"]: none } = Circle; none;`,
      `Both.Ord;`,
      `Shop.Itm.Eq;`,
      `type Of = (typeof Vec)["Ord"]; ({}) as Of;`,
      `(c: Dot) => c;`,
    ],
  };
  // What stands only at the top of a file, and names that come through an `export *`.
  const aliases = {
    "all.ts": `export * from "./lib.js";
`,
    "right-top.ts": `import { Circle, Shop, Vec } from "./all.js";
import * as all from "./all.js";
import V = Vec;
import Items = Shop.Item.Eq;
import Round = Shop.Round;
export import Flat = Shop.Flat;
const v: V = { v: 1 };
console.log(
  JSON.stringify([
    V.Eq.equals(v, v),
    Items.equals({ n: 1 }, { n: 1 }),
    Round(1).kind,
    Circle(1).kind,
    all.Circle(1).kind,
    all.Shop.Item.Eq.equals({ n: 1 }, { n: 1 }),
  ])
);
`,
    "all-sides.ts": `export * from "./sides.js";
`,
    "all-ways.ts": `export * from "./ways.js";
`,
    "right-sides.ts": `import * as all from "./all-sides.js";
import * as ways from "./all-ways.js";
const { Left } = all;
console.log(JSON.stringify([Left(1), all.Right(), ways.Up(2)]));
`,
    "wrong-sides.ts": `import * as all from "./all-sides.js";
import * as ways from "./all-ways.js";
const { Left, Lft } = all;
export const errors = [Left("one"), Lft, all.Left("one"), all.Rght()];
export const more = [ways.Up("two"), ways.Upp];
`,
    "wrong-top.ts": `import { Circle, Shop, Square } from "./all.js";
import None = Shop.Item.Ord;
import Rond = Shop.Rond;
export const errors = [None, Rond, Circle("one"), Square];
export type Wrong = [Shop.Item.Eq, Shop.Round];
`,
  };
  // Each in a block of its own, in a file that imports the types and in the file that has them.
  const imports = `import { Both, Circle, Dot, Point, Shop, Vec } from "./lib.js";\n`;
  const inBlocks = (list: string[]) => list.map((use) => `{ ${use} }\n`).join("");
  const saidOf = (as: (source: string) => string, ...args: string[]) => {
    const lib = as(derivedLib);
    const files = {
      "lib.ts": lib,
      "sides.ts": as(sides),
      "ways.ts": as(ways),
      "right-above.ts": as(above),
      "wrong.ts": imports + inBlocks(uses.wrong),
      "right.ts": imports + inBlocks(uses.right),
      "beside-wrong.ts": lib + inBlocks(uses.wrong),
      "beside-right.ts": lib + inBlocks(uses.right),
      ...aliases,
    };
    const dir = makeProject(files, { experimentalDecorators: true, noUnusedLocals: false });
    const said = cli(dir, ...args).matchAll(/^\S*\/([\w-]+\.ts)\((\d+,\d+)\): error (TS\d+)/gm);
    return [...said].map((m) => `${m[1]}(${m[2]}) ${m[3]}`).sort();
  };

  it.each([["check"], ["check", "--strict"]])(
    "`%s %s` says of a use what TypeScript says of it with the companion written by hand",
    { timeout: 60_000 },
    (...args) => {
      const expected = saidOf(byHand, "check");
      const lineOf = (said: string) => Number(/\((\d+)/.exec(said)![1]);
      const linesIn = (file: string) =>
        new Set(expected.filter((s) => s.startsWith(`${file}.ts`)).map(lineOf));
      expect(linesIn("wrong")).toEqual(new Set(uses.wrong.map((_, i) => i + 2)));
      expect(linesIn("beside-wrong").size).toBe(uses.wrong.length);
      expect(linesIn("wrong-top").size).toBe(5);
      expect(linesIn("wrong-sides").size).toBe(3);
      const right = ["right", "beside-right", "right-top", "right-sides", "right-above"];
      for (const file of [...right, "lib", "sides", "ways"]) {
        expect(linesIn(file).size).toBe(0);
      }
      expect(saidOf((source) => source, ...args.filter(Boolean))).toEqual(expected);
    }
  );

  it("each right use runs", { timeout: 60_000 }, () => {
    const files = {
      "lib.ts": derivedLib,
      "beside.ts": derivedLib + inBlocks(uses.right),
      "main.ts": `import type { Eq } from "typesugar";
import "./beside.js";
import { Point, Shop, Vec } from "./lib.js";
export namespace Use {
  // TypeScript says nothing of an alias above what it reads.
  import F = Form;
  export const same = (a: F.State, b: F.State) => F.State.Eq.equals(a, b);
}
export function Form() {}
export namespace Form {
  /** @derive(Eq) */
  export interface State { n: number }
}
const v = { v: 1 }, item = { n: 1 };
const { Eq: vecs, ...rest } = Vec;
const { Item, item: one } = Shop;
const { Item: { ["Eq"]: items } } = Shop;
console.log(
  JSON.stringify([
    ({}) instanceof Point,
    vecs.equals(v, v),
    Object.keys(rest).length,
    Item.Eq.equals(item, item),
    one,
    items.equals(item, item),
    Vec["Eq"].equals(v, v),
    (Vec)!.Eq.equals(v, v),
    Shop.round.kind,
    Use.same(item, item),
  ])
);
`,
      // `Point` is used only as a default.
      "default.ts": `import { Point } from "./lib.js";
let make: unknown;
({ make = Point } = {} as { make?: unknown });
console.log(JSON.stringify(typeof make));
`,
      "all.ts": aliases["all.ts"],
      "top.ts": aliases["right-top.ts"],
      "sides.ts": sides,
      "all-sides.ts": aliases["all-sides.ts"],
      "ways.ts": ways,
      "all-ways.ts": aliases["all-ways.ts"],
      "right-sides.ts": aliases["right-sides.ts"],
    };
    const dir = makeProject(files, { noUnusedLocals: false });
    expect(cli(dir, "build")).toBe("");
    expect(run(dir)).toEqual([false, true, 0, true, 1, true, true, true, "Round", true]);
    expect(run(dir, "default.js")).toEqual("function");
    expect(run(dir, "top.js")).toEqual([true, true, "Round", "Circle", "Circle", true]);
    const made = [{ kind: "Left", n: 1 }, { kind: "Right" }, { kind: "Up", r: 2 }];
    expect(run(dir, "right-sides.js")).toEqual(made);
  });

  it("a derive in a `declare namespace` makes nothing", { timeout: 60_000 }, () => {
    const files = {
      "main.ts": `import type { Eq } from "typesugar";
import type { Destructure } from "@typesugar/std";
declare namespace Shop {
  /** @derive(Eq) */
  export interface Item { n: number }
  /** @derive(Destructure) */
  export type Shape = { kind: "Circle"; r: number } | { kind: "Dot" };
}
namespace Shop {
  export const circle = () => Circle(1);
  export const item: Item = { n: 1 };
}
export const all = [Shop.circle, Shop.item, Shop.Item];
`,
    };
    const dir = makeProject(files, { noUnusedLocals: false });
    for (const args of [["check"], ["check", "--strict"]]) {
      const said = cli(dir, ...args).matchAll(/main\.ts\((\d+),\d+\): error (TS\d+)/g);
      expect([...said].map((m) => `${m[1]} ${m[2]}`)).toEqual(["10 TS2552", "13 TS2551"]);
    }
  });

  it("a namespace of types that no derive makes values stays one", () => {
    const files = {
      "plain.ts": `export namespace Types { export interface Item { n: number } }
`,
      "main.ts": `import { Types } from "./plain.js";
export const item: Types.Item = { n: 1 };
`,
    };
    const dir = makeProject(files, { verbatimModuleSyntax: true });
    expect(cli(dir, "check")).toContain("main.ts(1,10): error TS1484");
  }, 60_000);

  it("an instance that has no name at the call isn't taken for another one", () => {
    const text = `import { summon, type Eq } from "typesugar";
export namespace Shop {
  /** @derive(Eq) */
  interface Price { mine: number }
  export interface Mine { price: Price }
}
/** @derive(Eq) */
export interface Price { p: number }
export const eq = summon<Eq<Shop.Mine["price"]>>();
`;
    const dir = makeProject({ "main.ts": text }, { noUnusedLocals: false });
    const said = cli(dir, "check");
    expect(said).toContain("main.ts(9,19): error TS9001");
    expect(said).toContain('No instance found for `Eq<Shop.Mine["price"]>`');

    // From the declarations, where TypeScript writes what a namespace doesn't export.
    fs.writeFileSync(path.join(dir, "src", "main.ts"), text.replace(/export const eq .*/, ""));
    expect(cli(dir, "build")).toBe("");
    const user = `import { summon, type Eq } from "typesugar";
import type { Shop } from "../lib/main.js";
export const eq = summon<Eq<Shop.Mine["price"]>>();
`;
    const consumer = makeProject({ "user.ts": user }, {});
    fs.cpSync(path.join(dir, "out"), path.join(consumer, "lib"), { recursive: true });
    expect(cli(consumer, "check")).toContain("user.ts(3,19): error TS9001");
  }, 60_000);

  it("TypeScript's error for a namespace of your own beside a default export stays", () => {
    const text = `export default class Own { x = 0 }
namespace Own { export const zero = 0; }
export const zero = Own.zero;
`;
    const dir = makeProject({ "own.ts": text }, {});
    for (const args of [["check"], ["check", "--strict"]]) {
      expect(cli(dir, ...args)).toContain("error TS2652");
    }
  }, 60_000);
});
