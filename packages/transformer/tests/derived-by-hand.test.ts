/**
 * `check` and `build` say of a file that uses a derived value what TypeScript says of one where
 * someone wrote the value by hand (src/strict-check.ts, `checkSource`): also of the code in it that
 * has nothing to do with the value, and of what the macros take out.
 *
 * `/*!TS2345*\/` stands right before the place of an error that both must give, and they may give no
 * other. Spawns the BUILT CLI (`pnpm --filter @typesugar/transformer build`).
 */

import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import * as path from "node:path";
import { CLI_TIMEOUT, cliProjects, found, hasBuild } from "./cli-project.js";

const POINT = `import type { Eq } from "typesugar";
/** @derive(Eq) */
export interface Point { x: number }
`;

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

/** What a derive made reads `Codec` from an import that is made too, or from the file's own. */
const IMPORTS = {
  "meta.ts": using(`import type { Meta } from "@typesugar/sql";
/** @derive(Meta) */
export interface User { id: number }
export const /*!TS2322*/a: string = UserMeta;
`),
  "own-import.ts": using(`import type { Codec, Meta } from "@typesugar/sql";
/** @derive(Meta) */
export interface User { id: number }
export const right: Codec<User> = UserMeta;
export const /*!TS2322*/a: string = UserMeta;
`),
};

/** A type and a value of its own, which the derived one can't be added to. */
const CLASHES = {
  "own-value.ts": deriving(`/** @derive(Eq) */
export interface /*!TS2300*/P { x: number }
export const /*!TS2300*/P = 1;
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

/** The macros have no type for a derived value yet, so they leave these, and each would throw. */
const LEFT = {
  "extension.ts": `import type { Show } from "typesugar";
/** @extension */
export function loud(s: string): string { return s + "!"; }
/** @derive(Show) */
export interface P { r: number }
P.Show.show({ r: 1 })./*!TS2339*/loud();
`,
  "extension-of-made.ts": `import { made } from "./makes.js";
/** @extension */
export function twice(v: { r: number }): number { return v.r * 2; }
made(1)./*!TS2339*/twice();
`,
  "operator.ts": `import type { Destructure, Numeric } from "@typesugar/std";
import "@typesugar/std/syntax/numeric/ops";
/** @derive(Destructure) */
export interface V { r: number }
const one = {} as Numeric<V>;
/** @impl Numeric<V> */
export const numV: Numeric<V> = { ...one, add: (a: V, b: V): V => ({ r: a.r + b.r }) };
export const s: V = /*!TS2365*/V(1) + V(2);
`,
};

/** Right programs, and what each prints. */
const RIGHT: Record<string, { text: string; prints: unknown }> = {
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
  "made.ts": {
    text: `import { made, Track } from "./makes.js";
console.log(JSON.stringify([made(1), new Track().points.length]));
`,
    prints: [{ r: 1 }, 1],
  },
};

/** The errors that `files` have marks for, as `found` gives those of the output. */
function marked(files: Record<string, string>): string[] {
  return Object.entries(files)
    .flatMap(([file, text]) =>
      [...text.matchAll(/\/\*!(TS\d+)\*\//g)].map(({ index, 0: mark, 1: code }) => {
        let end = index + mark.length;
        // Several at one place.
        while (text.startsWith("/*!TS", end)) end = text.indexOf("*/", end) + 2;
        const before = text.slice(0, end).split("\n");
        return `${file}(${before.length},${before[before.length - 1].length + 1}) ${code}`;
      })
    )
    .sort();
}

const errorsIn = (output: string) => found(output.replace(/^.*: warning .*$/gm, ""));

describe.skipIf(!hasBuild)("a file that uses a derived value", { timeout: CLI_TIMEOUT }, () => {
  const project = cliProjects();

  async function expectMarked(name: string, files: Record<string, string>, options: object = {}) {
    const texts = { "point.ts": POINT, ...files };
    const { cli } = project(name, texts, { options: { declaration: true, ...options } });
    const [check, build] = [await cli("check"), await cli("build")];
    expect(errorsIn(check.output), check.output).toEqual(marked(texts));
    expect(errorsIn(build.output), build.output).toEqual(marked(texts));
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
      HIDDEN,
      SYNTAX,
      VARIANT,
      MADE,
    })
  )("has the errors that it has with the value written by hand: %s", (name, files) =>
    expectMarked(name, files)
  );

  it("has an error where the macros left a call or an operator for want of a type", () =>
    expectMarked("left", { "makes.ts": MADE["makes.ts"], ...LEFT }));

  it("is told why a value can't have the name of a type that derives", async () => {
    const plain = `${USE}export type Twice = 1;\nexport type Twice = 2;\n`;
    const { cli } = project("clash", { ...CLASHES, "point.ts": POINT, "plain.ts": plain });
    const { output } = await cli("check");
    const told = output.match(/^.*so no other value can have that name\.$/gm);
    const why =
      "`@derive(Eq)` makes a value `P` beside the type, so no other value can have that name.";
    expect(told?.map((line) => line.slice(line.indexOf("`")))).toEqual([why, why]);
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
      },
      { noUnusedLocals: true }
    ));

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

  it("is right, and runs", async () => {
    const texts: Record<string, string> = { "point.ts": POINT, "makes.ts": MADE["makes.ts"] };
    for (const [file, { text }] of Object.entries(RIGHT)) texts[file] = text;
    const { cli, dir } = project("right", texts);
    const build = await cli("build");
    expect(build.failed, build.output).toBe(false);
    for (const [file, { prints }] of Object.entries(RIGHT)) {
      const out = path.join(dir, "out", file.replace(/ts$/, "js"));
      const printed = execFileSync(process.execPath, [out], { encoding: "utf-8" });
      expect(JSON.parse(printed), file).toEqual(prints);
    }
  });
});
