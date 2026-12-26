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
}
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
  export interface Sale { item: Item; Shop?: number }
  export const eqItem = (Shop: number) => Item.Eq.equals({ n: 1 }, { n: Shop });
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
  "main.ts": `import { summon, type Eq } from "typesugar";
import { Basket, same } from "./far.js";
import { First, Shop, Cart, Other, both } from "./shop.js";
import * as all from "./shop.js";
import Deal from "./deal.js";
import Item = Shop.Item;
const cart = (n: number): Cart => ({ item: { n }, more: [{ n }] });
const first = (d: number): First => ({ deep: { d }, all: new Set([{ d }]) });
const beside = (d: number): Shop.Back.Beside => ({ deep: { d }, item: { n: d }, box: new Shop.Back.Box(d) });
const eq: typeof Shop.Item.Eq = Shop.Item.Eq;
const basket = (n: number, d: number): Basket => ({ item: { n }, deep: new Set([{ d }]) });
const sale = (n: number): Shop.Sale => ({ item: { n } });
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
  sale: [Shop.Sale.Eq.equals(sale(1), sale(1)), Shop.Sale.Eq.equals(sale(1), sale(2)), Shop.eqItem(1)],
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
  sale: [true, false, true],
  names: [true, false, true],
  same: [true, true, false],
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
    fs.writeFileSync(path.join(dir, "src", name), text);
  }
  return dir;
}

function cli(dir: string, ...args: string[]): string {
  const r = spawnSync(process.execPath, [cliPath, ...args], { cwd: dir, encoding: "utf-8" });
  return r.stdout + r.stderr;
}

function run(dir: string): unknown {
  const r = spawnSync(process.execPath, [path.join(dir, "out", "main.js")], { encoding: "utf-8" });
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

  it("a companion of another block of the namespace, as a value", { timeout: 60_000 }, () => {
    const files = {
      "main.ts": `import type { Eq } from "typesugar";
namespace Shop {
  /** @derive(Eq) */
  export interface Item { n: number }
}
namespace Shop {
  // @ts-expect-error TypeScript has only the interface.
  export const companions = { Item };
}
console.log(JSON.stringify([Shop.companions.Item.Eq === Shop.Item.Eq]));
`,
    };
    const dir = makeProject(files, {});
    expect(cli(dir, "check")).toBe("");
    expect(cli(dir, "build")).toBe("");
    expect(run(dir)).toEqual([true]);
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
`,
      // The default export isn't exported by its name too.
      "money.ts": DEFAULTS["inline.ts"],
      "wrong2.ts": `import { Inline } from "./money.js";
export const isSame = Inline.Eq.equals({ x: 1 }, { x: 1 });
`,
    };
    const dir = makeProject(files, {});
    const said = [...cli(dir, "check").matchAll(/^\S*\/(\w+\.ts\(\d+,\d+\): error TS\d+)/gm)];
    expect(said.map((m) => m[1]).sort()).toEqual([
      "wrong.ts(7,24): error TS2708",
      "wrong.ts(7,36): error TS2708",
      "wrong.ts(7,51): error TS2708",
      "wrong2.ts(1,10): error TS2614",
    ]);
    for (const name of ["wrong.ts", "wrong2.ts"]) fs.rmSync(path.join(dir, "src", name));
    expect(cli(dir, "build")).toBe("");
    expect(run(dir)).toEqual([6, [], []]);
  });
});
