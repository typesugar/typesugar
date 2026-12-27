/**
 * An `@impl` tag has to name the type beside it (PEP-073 Wave 0, TS9012). On
 * 0.5.0 a tag that names another type was accepted, and `summon<Eq<A>>()`
 * returned the `Eq<B>` under it.
 */
import { describe, it, expect } from "vitest";
import * as std from "@typesugar/std";
import { run, transformAll, transformErrors } from "./external-types-harness.js";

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
    ).toEqual([expect.stringContaining("it says Eq<Two>, but the type of eqOther is Eq<One>")]);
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
  const members = "{ equals: () => true, notEquals: () => false }";
  expect(
    diagnose(`/** @impl Eq<Set<string>> */
export const eqTags: Eq<Set<string>> = ${members};
/** @impl */
export const eqWords: Eq<string[]> = ${members};
/** @impl Eq<geo.Point> */
export const eqPoint: Eq<geo.Point> = ${members};
/** @impl Eq<Color> */
export const eqColor: Eq<Color> = ${members};`)
  ).toEqual([]);
});
