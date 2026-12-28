/**
 * An `@impl` tag has to name the type beside it (PEP-073 Wave 0, TS9012). On
 * 0.5.0 a tag that names another type was accepted, and `summon<Eq<A>>()`
 * returned the `Eq<B>` under it.
 */
import { describe, it, expect } from "vitest";
import * as std from "@typesugar/std";
import {
  ALWAYS_EQUAL,
  mainOf,
  run,
  transformAll,
  transformErrors,
} from "./external-types-harness.js";

const HEAD = `import { derived, summon } from "typesugar";
import type { Eq, Monoid, Ord, Semigroup } from "@typesugar/std";
import * as geo from "./geo";
import type { Point as Pt, POther } from "./geo";
interface P { a: string }
interface Q { b: string }
interface R { c: string }
interface Box<T, U = string> { t: T; u: U }
type Maybe<T> = T | null;
type Same<T> = T extends unknown ? T : never;
type QEq = Eq<Q>;
enum Color { Red, Blue }
enum One { Only }
/** @typeclass */
interface Functor<F> { readonly map: (fa: unknown, f: unknown) => F | undefined }
interface TypeFunction { readonly __kind__: unknown; readonly _: unknown }
class Real<T> { value!: T }
class Row<T extends object> { row!: T }
interface RealF extends TypeFunction { readonly _: Real<this["__kind__"]> }
interface RowF extends TypeFunction { readonly _: this["__kind__"][] }
interface MaybeF extends TypeFunction { readonly _: Maybe<this["__kind__"]> }
interface Either<E, A> { left?: E; right?: A }
interface EitherF<E> extends TypeFunction { readonly _: Either<E, this["__kind__"]> }
interface OtherF extends TypeFunction { readonly _: Box<this["__kind__"]> }
interface RealTag { readonly _tag: "Real" }
interface FunctorOfReal { readonly map: Functor<RealF>["map"] }
interface OrdOfP extends Ord<P> { readonly name: string }
interface Keyed<K, V> extends Ord<V> { readonly key: K }
interface Listed<T> extends Eq<T[]> { readonly list: T }
interface Both extends Eq<P>, Eq<Q> { readonly name: string }
`;
/** Its `P` is another type than main.ts's. */
const GEO = `import type { Eq } from "@typesugar/std";
export interface Point { x: number }
export interface Other { y: number }
interface P { z: number }
export type POther = Eq<P>;
`;

const diagnose = (source: string) =>
  transformAll({ "geo.ts": GEO, "main.ts": HEAD + source }).diagnostics["main.ts"] ?? [];

describe("a long tag and the type beside it", () => {
  it.each([
    ["Eq<P>", "Eq<P>"],
    ["Eq<boolean | string>", "Eq<string | boolean>"],
    ["Eq<[a: string, b?: number]>", "Eq<[string, number?]>"],
    ["Eq<readonly [string, ...number[]]>", "Eq<readonly [string, ...number[]]>"],
    ["Eq<Maybe<string> | Color>", "Eq<Color | string | null>"],
    ["Eq<Color>", "Eq<Color>"],
    ["Eq<One>", "Eq<One>"],
    ["Eq<One | null>", "Eq<One | null>"],
    ["Eq<Color.Red>", "Eq<Color.Red>"],
    ["Eq<{ a: string; b?: number | boolean }>", "Eq<{ a: string; b?: boolean | number }>"],
    ["Eq<(a: string) => void>", "Eq<(a: string) => void>"],
    ["Eq<Same<P>[]>", "Eq<P[]>"],
    ["Eq<Array<number>>", "Eq<number[]>"],
    ["Eq<ReadonlyArray<number>>", "Eq<readonly number[]>"],
    ["Eq<Set<string>>", "Eq<Set<string>>"],
    ["Eq<Map<string, P[]>>", "Eq<Map<string, P[]>>"],
    ["Eq<Box<number>>", "Eq<Box<number, string>>"],
    ["Eq<Q>", "QEq"],
    ["Eq<geo.Point>", "Eq<geo.Point>"],
    // Another text for the same type: a renamed import.
    ["Eq<geo.Point>", "Eq<Pt>"],
    ["Eq<Pt>", "Eq<geo.Point>"],
    ['Eq<import("./geo").Point>', "Eq<geo.Point>"],
    ['import("@typesugar/std").Eq<P>', "Eq<P>"],
    ['Eq<"a" | 1 | true>', 'Eq<1 | true | "a">'],
    ['Eq<string | "a">', "Eq<string>"],
    ["Eq<`a`>", 'Eq<"a">'],
    ["Eq<0x10 | 1_000>", "Eq<16 | 1000>"],
    ["Eq<-1 | 0x10n | -2n>", "Eq<-1 | 16n | -2n>"],
    // The type extends the typeclass of the tag, so it is an instance of that too.
    ["Semigroup<number>", "Monoid<number>"],
    ["Eq<P>", "Ord<P>"],
    ["Eq<P>", "OrdOfP"],
    ["Ord<P>", "OrdOfP"],
    ["Eq<P>", "Keyed<Q, P>"],
    ["Eq<P>", "Both"],
    ["Eq<Q>", "Both"],
    // What it extends isn't read further, so the tag decides.
    ["Eq<P[]>", "Listed<P>"],
    ["Functor<Real>", "Functor<RealF>"],
    ["Functor<RealF>", "Functor<RealF>"],
    ["Functor<Array>", "Functor<RowF>"],
    ["Functor<Maybe>", "Functor<MaybeF>"],
    ["Functor<Either<string>>", "Functor<EitherF<string>>"],
    // An argument that the tag leaves out, and that has no default, is any type.
    ["Functor<Real>", "Functor<Real<unknown>>"],
    ["Functor<Real>", "Functor<Real<any>>"],
    ["Functor<Row>", "Functor<Row<object>>"],
    // `any` says nothing, so the tag decides.
    ["Functor<Real>", "Functor<any>"],
    ["Eq<Box<P>>", "Eq<Box<any, any>>"],
    // TypeScript reports the missing type.
    ["Eq<Undeclared>", "Eq<Undeclared>"],
    // Nothing to compare: the tag decides.
    ["Functor<Real>", "FunctorOfReal"],
  ])("agree: @impl %s beside %s", (tag, type) => {
    const found = diagnose(`/** @impl ${tag} */\nexport declare const instance: ${type};`);
    expect(found.filter((m) => m.includes("TS9012"))).toEqual([]);
  });

  it.each([
    ["Eq<P>", "Eq<Q>"],
    ["Eq<P>", "QEq"],
    ["Ord<P>", "Eq<P>"],
    ["Semigroup<string>", "Monoid<number>"],
    ["Eq<Q>", "Ord<P>"],
    ["Eq<Q>", "OrdOfP"],
    ["Eq<Q>", "Keyed<Q, P>"],
    ["Eq<R>", "Both"],
    ['Eq<"a  b">', 'Eq<"a b">'],
    ["Eq<`b`>", 'Eq<"a">'],
    ["Eq<1>", "Eq<-1>"],
    ["Eq<1>", "Eq<1n>"],
    ["Eq<false>", "Eq<true>"],
    ["Eq<Partial<R>>", "Eq<R>"],
    ["Eq<() => string>", "Eq<R>"],
    ["Eq<boolean | number>", "Eq<P | boolean>"],
    ["Eq<[string, number]>", "Eq<[P, number?]>"],
    ["Eq<Set<string>>", "Eq<Set<number>>"],
    ["Eq<number[]>", "Eq<readonly number[]>"],
    ["Eq<One>", "Eq<Color>"],
    ["Eq<Color>", "Eq<One>"],
    ["Eq<geo.Other>", "Eq<geo.Point>"],
    // The same text, `Eq<P>`, for two types of one name.
    ["Eq<P>", "POther"],
    ["Eq<Mistyped>", "Eq<P>"],
    ["Functor<Real>", "Functor<OtherF>"],
    ["Functor<Real>", "Functor<Real<string>>"],
    ["Functor<Real>", "Functor<unknown>"],
    ["Eq<Real>", "Eq<Real<string>>"],
    ["Eq<Box<number>>", "Eq<Box<number, unknown>>"],
    // Only a text, "Real", links the two.
    ["Functor<Real>", "Functor<RealTag>"],
  ])("differ: @impl %s beside %s", (tag, type) => {
    const found = diagnose(`/** @impl ${tag} */\nexport declare const instance: ${type};`);
    expect(found).toEqual([
      `error: [TS9012] This @impl tag can't work: it says ${tag}, but the type of instance is ` +
        `${type}\n  = help: Write /** @impl */, which reads the type beside it, or correct the type`,
    ]);
  });

  it("compares with the value where there is no annotation", () => {
    const value = (type: string) => `{ equals: () => true, notEquals: () => false } as ${type}`;
    expect(diagnose(`/** @impl Eq<P> */\nexport const eqP = ${value("Eq<P>")};`)).toEqual([]);
    expect(diagnose(`/** @impl Eq<P> */\nexport const eqP = ${value("Eq<Q>")};`)).toEqual([
      "error: [TS9012] This @impl tag can't work: it says Eq<P>, but the type of eqP is Eq<Q>\n" +
        "  = help: Write /** @impl Eq<Q> */",
    ]);
    expect(diagnose(`/** @impl Eq<P> */\nexport const eqP = derived<Eq<Q>>();`)).toEqual([
      "error: [TS9012] This @impl tag can't work: it says Eq<P>, but the type of eqP is Eq<Q>\n" +
        "  = help: Write /** @impl Eq<Q> */",
    ]);
  });
});

describe("a tag that names no instance", () => {
  it("is an error where nothing beside it says the type", () => {
    expect(diagnose(`/** @impl */\nexport const eqP = { equals: () => true };`)).toEqual([
      "error: [TS9012] This @impl tag can't work: it names no instance, and has no type beside " +
        "it to read\n  = help: Write the type beside it, as in `const eqMoney: Eq<Money> = ...`, " +
        "or name the instance in the tag: /** @impl Eq<Money> */",
    ]);
  });

  it.each(["P", "Eq", "QEq"])("is an error where it says only %s", (tag) => {
    expect(diagnose(`/** @impl ${tag} */\nexport declare const eqP: Eq<P>;`)).toEqual([
      `error: [TS9012] This @impl tag can't work: it says ${tag}, and not a typeclass ` +
        "applied to a type\n  = help: Write /** @impl */, which reads the type beside it, or name " +
        "both, as in /** @impl Eq<Money> */",
    ]);
  });

  it("can have a note after it", () => {
    const t = transformAll({
      "geo.ts": GEO,
      "main.ts": `${HEAD}/** @impl the order of the list */
const eqP: Eq<P> = { equals: () => true, notEquals: () => false };
export const same = summon<Eq<P>>().equals({ a: "x" }, { a: "y" });`,
    });
    expect(transformErrors(t)).toEqual({});
    expect((run(t.code, "main.ts", { "@typesugar/std": std }) as any).same).toBe(true);
  });
});

describe("a tag that names a typeclass which the constant's own extends", () => {
  const results = (source: string): unknown => {
    const t = transformAll({ "geo.ts": GEO, "main.ts": HEAD + source });
    expect(transformErrors(t)).toEqual({});
    return (run(t.code, "main.ts", { "@typesugar/std": std }) as any).results;
  };

  it("makes it an instance of that one, for summon and for a field", () => {
    expect(
      results(`/** @impl Semigroup<number> */
const product: Monoid<number> = { empty: () => 1, combine: (a, b) => a * b };
/** @derive(Semigroup) */ interface Area { size: number }
export const results = [
  summon<Semigroup<number>>().combine(3, 2), summon<Semigroup<Area>>().combine({ size: 3 }, { size: 2 }),
];`)
    ).toEqual([6, { size: 6 }]);
  });

  it("and not of its own: that is another tag", () => {
    const found = diagnose(`interface Coin { cents: number; at: unknown }
/** @impl Eq<Coin> */ export declare const byCents: Ord<Coin>;
export const eq = summon<Eq<Coin>>();
export const ord = summon<Ord<Coin>>();`);
    expect(found.map((d) => d.split("\n")[0])).toEqual([
      "error: [TS9001] No instance found for `Ord<Coin>`",
    ]);
  });
});

describe("a tag that says what is beside it, where the checker has another type", () => {
  it("for a type declared in a generic function", () => {
    expect(
      diagnose(`export function f<T>(value: T) {
  interface One { x: number }
  class Two { value = value; }
  /** @impl Eq<One> */ const eqOne: Eq<One> = null!;
  /** @impl Eq<Two[]> */ const eqTwos: Eq<Array<Two>> = null!;
  /** @impl Eq<Two> */ const eqOther: Eq<One> = null!;
  return [eqOne, eqTwos, eqOther];
}`)
    ).toEqual([
      expect.stringContaining("'eqOne' is declared in a function or block, where no call finds it"),
      expect.stringContaining("'eqTwos' is declared in a function or block"),
      expect.stringContaining("it says Eq<Two>, but the type of eqOther is Eq<One>"),
    ]);
  });

  it("for null and undefined without strictNullChecks", () => {
    const code = `${HEAD}/** @impl Eq<P | undefined> */ export declare const a: Eq<P | undefined>;
/** @impl Eq<undefined | P> */ export declare const b: Eq<P | undefined>;
/** @impl Eq<Maybe<P>[]> */ export declare const c: Eq<Array<P | null>>;
/** @impl Eq<Q | null> */ export declare const wrong: Eq<P | null>;`;
    const files = { "geo.ts": GEO, "main.ts": code };
    expect(
      transformErrors(transformAll(files, undefined, { strictNullChecks: false }))["main.ts"]
    ).toEqual([expect.stringContaining("the type of wrong is Eq<P | null>")]);
  });
});

it("a tag for a type that this file doesn't declare gives no warning", () => {
  expect(
    diagnose(`/** @impl Eq<Set<string>> */
export const eqTags: Eq<Set<string>> = ${ALWAYS_EQUAL};
/** @impl */
export const eqWords: Eq<string[]> = ${ALWAYS_EQUAL};
/** @impl Eq<geo.Point> */
export const eqPoint: Eq<geo.Point> = ${ALWAYS_EQUAL};
/** @impl Eq<Color> */
export const eqColor: Eq<Color> = ${ALWAYS_EQUAL};`)
  ).toEqual([]);
});

describe("a tagged function", () => {
  const EQ = `import { summon } from "typesugar";
import type { Eq } from "@typesugar/std";
`;
  it.each([
    ["Eq<Pair<A, A | null>>", "A | null"],
    ["Eq<Pair<A, { v: A }>>", "{ v: A }"],
    ["Eq<Pair<A, readonly ((a: A) => void)[]>>", "(a: A) => void"],
  ])("that nothing could ask for is refused: %s", (made, part) => {
    const { said } = mainOf({
      "main.ts": `${EQ}interface Pair<A, B> { a: A; b: B }
/** @impl */ export function eqPair<A>(E: Eq<A>): ${made} { return ${ALWAYS_EQUAL}; }
`,
    });
    expect(said).toContain(
      `[TS9012] This @impl tag can't work: ${part} has no name to find the instance by`
    );
  });

  it("can give such a part a name", () => {
    const { code, said } = mainOf({
      "main.ts": `${EQ}interface Pair<A, B> { a: A; b: B }
type Maybe<A> = A | null;
/** @impl */ function eqPair<A>(E: Eq<A>): Eq<Pair<A, Maybe<A>>> { return ${ALWAYS_EQUAL}; }
export const eq = summon<Eq<Pair<string, Maybe<string>>>>();
`,
    });
    expect(said).toBe("");
    expect(code).toMatch(/eq = .*\beqPair\(eqString\)/);
  });

  // The function's own tag says that `Same` is a typeclass, as a constant's does.
  it("can be of a typeclass without a @typeclass tag, and take no other such", () => {
    const { code, said } = mainOf({
      "main.ts": `import { summon } from "typesugar";
interface Same<A> { same(a: A, b: A): boolean }
interface Near<A> { near(a: A, b: A): boolean }
/** @impl */ const sameNumber: Same<number> = null!;
/** @impl */ function sameSet<A>(S: Same<A>): Same<Set<A>> { return null!; }
/** @impl */ function sameList<A>(N: Near<A>): Same<A[]> { return null!; }
export const same = summon<Same<Set<number>>>();
`,
    });
    expect(code).toMatch(/same = .*\bsameSet\(sameNumber\)/);
    expect(said).toContain(
      "[TS9012] This @impl tag can't work: the parameter N takes Near<A>, and Near has no @typeclass tag"
    );
  });
});

describe("a long tag on a constant without an annotation", () => {
  const FILE = (tag: string, value: string) => `import { implicit, summon } from "typesugar";
import type { Eq } from "@typesugar/std";
/** @impl ${tag} */
export const mine = ${value};
const ask = <A>(a: A, E: Eq<A> = implicit()) => E;
`;
  const typed = (type: string) =>
    `{ equals: (a: ${type}, b: ${type}) => a === b, notEquals: (a: ${type}, b: ${type}) => a !== b }`;

  it.each([
    ["string[]", typed("string[]")],
    ["Set<string>", typed("Set<string>")],
    ["Map<string, number>", typed("Map<string, number>")],
    ["Partial<{ x: number }>", typed("Partial<{ x: number }>")],
    // The members say nothing of the type, or something wider.
    ["Set<string>", ALWAYS_EQUAL],
    ["number[]", typed("unknown")],
    ["number[]", typed("any")],
    ["number[]", typed("readonly number[]")],
  ])("is an instance for the type that it names: %s", (type, value) => {
    const { code, said } = mainOf({
      "main.ts": `${FILE(`Eq<${type}>`, value)}export const summoned = summon<Eq<${type}>>();
export const asked = (a: ${type}) => ask(a);
/** @derive(Eq) */ export interface Post { field: ${type} }
`,
    });
    expect(said).not.toMatch(/error/);
    expect(code).toContain("summoned = mine");
    expect(code).toContain("ask(a, mine)");
    expect(code).toContain("mine.equals(a.field, b.field)");
  });

  it("isn't one if its members take another type than the tag names", () => {
    const { code, said } = mainOf({
      "main.ts": `${FILE("Eq<Map<string, number>>", typed("number"))}export const asked = (a: Map<string, number>) => ask(a);
`,
    });
    expect(said).not.toMatch(/error/);
    expect(code).toMatch(/ask\(a, .*eqMap/);
  });

  it.each([
    ["with the types", typed("string[]")],
    ["without them", ALWAYS_EQUAL],
  ])("isn't one for another type: %s in its members", (_, value) => {
    const { code } = mainOf({
      "main.ts": `${FILE("Eq<string[]>", value)}export const other = summon<Eq<number[]>>();
`,
    });
    expect(code).toMatch(/other = .*eqNumber/);
  });

  it("competes with those that have one, for each type of the typeclass", () => {
    const { code, said } = mainOf({
      "main.ts": `import { summon } from "typesugar";
interface Animal { name: string }
interface Dog extends Animal { bark: string }
/** @typeclass */ interface Merge<A, B> { m(a: A, b: B): string }
/** @impl Merge<Dog, Animal> */ export const dogAnimal: Merge<Dog, Animal> = { m: () => "" };
/** @impl Merge<Dog, Dog> */ export const dogDog = { m: (a: Dog, b: Dog) => a.bark + b.bark };
export const merge = summon<Merge<Dog, Dog>>();
`,
    });
    expect(said).not.toMatch(/error/);
    expect(code).toContain("merge = dogDog");
  });

  // Only the tag has the types here.
  it.each(["Conv<number>", "Conv<number, number>"])("serves a narrower type too: %s", (tag) => {
    const { code, said } = mainOf({
      "main.ts": `import { summon } from "typesugar";
enum Color { Red, Blue }
/** @typeclass */ interface Conv<A, B = number> { to(a: A): B; from(b: B): A }
/** @impl ${tag} */
export const forNumber = { to: (a: number): number => a, from: (b: number): number => b };
export const conv = summon<Conv<Color.Red, number>>();
`,
    });
    expect(said).not.toMatch(/error/);
    expect(code).toContain("conv = forNumber");
  });

  it("is found under the name that another module exports it by", () => {
    const { code, said } = mainOf({
      "deep.ts": `import type { Eq } from "@typesugar/std";
/** @impl Eq<Set<string>> */
export const inner = ${typed("Set<string>")};
`,
      "lib.ts": `export { inner as outer } from "./deep";\n`,
      "main.ts": `import { summon } from "typesugar";
import type { Eq } from "@typesugar/std";
import { outer as mine } from "./lib";
export const set = summon<Eq<Set<string>>>();
export const kept = mine;
`,
    });
    expect(said).not.toMatch(/error/);
    expect(code).toContain("set = mine");
  });

  it("serves an operator too", () => {
    const { code, said } = mainOf({
      "main.ts": `import type { Eq } from "@typesugar/std";
import "@typesugar/std/syntax/eq/ops";
interface Box<T> { v: T }
/** @impl Eq<Box<string>> */
export const mine = ${typed("Box<string>")};
export const same = (a: Box<string>, b: Box<string>) => a === b;
`,
    });
    expect(said).not.toMatch(/error/);
    expect(code).toContain("mine.equals(a, b)");
  });

  it("may leave out a type that has a default: it is that one", () => {
    const { said } = mainOf({
      "main.ts": `import { summon } from "typesugar";
/** @typeclass */ export interface Codec<A, Out = string> { enc(a: A): Out }
interface Box<T> { v: T }
/** @impl Codec<Box<string>> */ export const short: Codec<Box<string>> = null!;
/** @impl Codec<Box<string>, string> */ export const full: Codec<Box<string>, string> = null!;
export const codec = summon<Codec<Box<string>, string>>();
`,
    });
    expect(said).toContain("[TS9052]");
  });
});

describe("an annotation that isn't a plain name", () => {
  it.each([
    ["an import type", 'import("@typesugar/std").Eq<Item>', ""],
    [
      "an alias whose typeclass the file doesn't import",
      "ItemEq",
      'import type { ItemEq } from "./item-eq.js";',
    ],
  ])("is read: %s", (_, annotation, more) => {
    const { code, said } = mainOf({
      "item.ts": `export type { Eq as EqOf } from "@typesugar/std";
export interface Item { id: number }`,
      "item-eq.ts": `import type { Eq } from "@typesugar/std";
import type { Item } from "./item.js";
export type ItemEq = Eq<Item>;`,
      "main.ts": `import { summon } from "typesugar";
import type { EqOf, Item } from "./item.js";
${more}
/** @impl */ export const eqItem: ${annotation} = ${ALWAYS_EQUAL};
export const eq = summon<EqOf<Item>>();
`,
    });
    expect(said).toBe("");
    expect(code).toContain("eq = eqItem;");
  });
});
